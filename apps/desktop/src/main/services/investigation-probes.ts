import { containerFacts } from '../domain/container-facts'
import type { InvestigationHostCheck, InvestigationLogAnalysis, ProbeKind, TopologyFields } from '../../shared/incidents'
import { listDockerContainers, listTopologyContainers, readDockerContainerLogs } from '../connectors/docker.connector'
import { connectSshClient, readSshMetrics } from '../connectors/ssh.connector'
import { readConnections, type StoredConnection } from '../models/connection.repository'
import { extractMetricsSignals, LONG_QUERY_SECONDS, splitLogLines } from './diagnosis.model'
import { collectIncidentSignals, diagnoseCollectedHost } from './diagnosis.service'
import { DIAGNOSIS_STEP_IDS } from './diagnosis-templates'
import { getDockerLogs } from './docker.service'
import { analyzeFaultLogs, hostCheckEvidence } from './fault-analysis'
import { runQuery } from './query.service'
import { readInspectionInfo } from './redis.service'
import { readConnectionLogTail, resolveSshTarget } from './ssh.service'

type ContainerSelector = Pick<TopologyFields, 'project' | 'service'>

interface Sample {
  values: Record<string, number>
  /** 仅供调度器交给下一次容器日志采集，不进入报告。 */
  containerId?: string
  /** 仅容器日志：压缩后的两窗口统计与固定规则解释 */
  logAnalysis?: InvestigationLogAnalysis
  /** 仅系统日志触发的固定主机排查：压缩步骤与发现 */
  hostCheck?: InvestigationHostCheck
}

const countSql = {
  mysql: {
    activity: `SELECT COUNT(*) AS observed FROM information_schema.PROCESSLIST
      WHERE COMMAND IN ('Query', 'Execute') AND TIME >= ${LONG_QUERY_SECONDS} AND ID <> CONNECTION_ID()`,
    locks: "SELECT COUNT(*) AS observed FROM information_schema.INNODB_TRX WHERE trx_state = 'LOCK WAIT'"
  },
  postgres: {
    activity: `SELECT COUNT(*) AS observed FROM pg_stat_activity
      WHERE state = 'active' AND pid <> pg_backend_pid()
      AND query_start <= CURRENT_TIMESTAMP - INTERVAL '${LONG_QUERY_SECONDS} seconds'`,
    locks: "SELECT COUNT(*) AS observed FROM pg_stat_activity WHERE wait_event_type = 'Lock'"
  }
}

function count(raw: unknown): number {
  const value = typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : raw
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error('缺少有效的计数')
  return value
}

function summarizeLog(input: string[]): Sample {
  const lines = input.filter(line => line.trim()).slice(-200)
  if (!lines.length) throw new Error('无可读日志')
  const errors = lines.filter(line => /\b(?:error|critical|panic|fatal|oom|oomkilled)\b|out of memory|killed process|错误|异常/i.test(line)).length
  const timeouts = lines.filter(line => /time(?:d\s+|\s*)out|deadline exceeded|超时/i.test(line)).length
  return { values: { lines: lines.length, errors, timeouts } }
}

const isId = (id?: string): id is string => !!id && /^[a-f0-9]{64}$/.test(id)

async function containers(connectionId: string, selector?: ContainerSelector): Promise<Sample> {
  if (selector && (!selector.project || selector.service === '')) throw new Error('容器范围无效')
  // 限一次 docker ps，避免按项目数追加 compose 查询。
  const { target } = await resolveSshTarget(connectionId)
  const client = await connectSshClient(target)
  try {
    const rows = await (selector ? listTopologyContainers(client) : listDockerContainers(client))
    const all = selector ? rows.filter(c => c.project === selector.project &&
      (selector.service === undefined || c.service === selector.service)) : rows
    const bad = all.filter(c => containerFacts(c).abnormal)
    const candidates = bad.filter(c => isId(c.id))
    const chosen = candidates.find(c => c.state === 'running' || c.state === 'restarting') ?? candidates[0]
    const inactive = selector && !bad.length ? all.filter(c => c.state !== 'running' || c.health === 'starting').length : 0
    return { values: { total: all.length, unhealthy: bad.length, ...(inactive && {inactive}) }, ...(chosen && { containerId: chosen.id }) }
  } finally {
    client.end()
  }
}

async function database(kind: 'activity' | 'locks', target: StoredConnection): Promise<Sample> {
  if (target.type !== 'mysql' && target.type !== 'postgres') throw new Error('目标类型不支持数据库取证')
  const result = await runQuery({ connectionId: target.id, sql: countSql[target.type][kind] })
  const index = result.columns.findIndex(name => name.toLowerCase() === 'observed')
  if (result.rows.length !== 1 || index < 0) throw new Error('缺少聚合结果')
  return { values: { [kind === 'activity' ? 'longQueries' : 'lockWaits']: count(result.rows[0][index]) } }
}

async function sample(kind: ProbeKind, connectionId: string, containerId?: string, selector?: ContainerSelector): Promise<Sample> {
  switch (kind) {
    case 'host':
    case 'capacity':
    case 'activity':
    case 'locks': {
      const target = (await readConnections()).find(c => c.id === connectionId)
      if (!target) throw new Error('未找到连接')
      if (kind === 'activity' || kind === 'locks') return database(kind, target)
      if (kind === 'host' ? target.type !== 'ssh' : target.type !== 'mysql' && target.type !== 'postgres') {
        throw new Error('不支持该检查')
      }
      const signals = await collectIncidentSignals(target)
      const keys = kind === 'host' ? ['memoryPercent', 'diskPercent', 'loadPerCpu'] : ['connectionPercent']
      const values: Record<string, number> = {}
      for (const key of keys) {
        if (Number.isFinite(signals[key]) && signals[key] >= 0) values[key] = signals[key]
      }
      if (!Object.keys(values).length) throw new Error('缺少监控指标')
      return { values }
    }
    case 'systemLog':
      return summarizeLog((await readConnectionLogTail(connectionId, 'system')).lines)
    case 'docker':
      return containers(connectionId, selector)
    case 'containerLog': {
      if (!isId(containerId)) throw new Error('缺少容器编号')
      const logs = await getDockerLogs({ connectionId, containerId, tail: 200 })
      return summarizeLog(splitLogLines(logs.text).lines)
    }
    case 'redisMemory':
    case 'redisClients': {
      const raw = await readInspectionInfo(connectionId, kind === 'redisMemory' ? 'memory' : 'clients')
      const fields = new Map<string, string>()
      for (const line of raw.split(/\r?\n/)) {
        const match = /^(used_memory|maxmemory|connected_clients|blocked_clients):(.*)$/.exec(line)
        if (match) fields.set(match[1], match[2])
      }
      if (kind === 'redisClients') {
        return { values: { clients: count(fields.get('connected_clients')), blocked: count(fields.get('blocked_clients')) } }
      }
      const usedBytes = count(fields.get('used_memory'))
      if (!fields.has('maxmemory')) return { values: { usedBytes } }
      return { values: { usedBytes, maxBytes: count(fields.get('maxmemory')) } }
    }
    default:
      throw new Error('未支持的步骤')
  }
}

/** 连接器异常有可能携带地址、SQL 或远端输出，禁止透传。 */
export async function probe(kind: ProbeKind, connectionId: string, containerId?: string, selector?: ContainerSelector): Promise<Sample> {
  try {
    return await sample(kind, connectionId, containerId, selector)
  } catch {
    throw new Error('未取得有效数据，请检查连接、权限和采集条件')
  }
}

type SessionRead = (kind: ProbeKind, connectionId: string, containerId?: string, selector?: ContainerSelector) => Promise<Sample>

export interface ProbeSession {
  read: SessionRead
  close: () => void
}

const SSH_PROBES = new Set<ProbeKind>(['host', 'systemLog', 'docker', 'containerLog'])

function delegate(kind: ProbeKind, connectionId: string, containerId?: string, selector?: ContainerSelector) {
  return selector ? probe(kind, connectionId, containerId, selector)
    : containerId !== undefined ? probe(kind, connectionId, containerId) : probe(kind, connectionId)
}

/**
 * 同一次取证内只解析一次 SSH 目标、打开一次连接并读取一次主机指标。
 * 主机、系统日志、Docker 状态与异常容器日志共享该会话；数据库与 Redis 依赖仍走独立探针。
 */
export function createProbeSession(connectionId: string): ProbeSession {
  let resolved: ReturnType<typeof resolveSshTarget> | undefined
  let connecting: ReturnType<typeof connectSshClient> | undefined
  let client: Awaited<ReturnType<typeof connectSshClient>> | undefined
  let metrics: ReturnType<typeof readSshMetrics> | undefined
  let closed = false

  const target = () => (resolved ??= resolveSshTarget(connectionId))
  const connect = () => (connecting ??= (async () => {
    const { target: sshTarget } = await target()
    const opened = await connectSshClient(sshTarget)
    if (closed) {
      try { opened.end() } catch { /* 连接已关闭 */ }
      throw new Error('取证已结束')
    }
    client = opened
    return opened
  })())
  const readMetrics = () => (metrics ??= (async () => readSshMetrics(await connect()))())

  async function sshSample(kind: ProbeKind, containerId?: string, selector?: ContainerSelector): Promise<Sample> {
    switch (kind) {
      case 'host': {
        const source = extractMetricsSignals(await readMetrics())
        const values: Record<string, number> = {}
        for (const key of ['memoryPercent', 'diskPercent', 'loadPerCpu']) {
          if (Number.isFinite(source[key]) && source[key] >= 0) values[key] = source[key]
        }
        if (!Object.keys(values).length) throw new Error('缺少监控指标')
        return { values }
      }
      case 'systemLog': {
        const { connection } = await target()
        const sample = await readMetrics().catch(() => null)
        const report = await diagnoseCollectedHost(connection, await connect(), sample)
        const hostCheck = hostCheckEvidence(report).hostCheck
        const step = report.steps.find(item => item.id === DIAGNOSIS_STEP_IDS.systemLog)
        const lines = step?.evidence?.kind === 'log' ? step.evidence.lines : []
        return { values: lines.length ? summarizeLog(lines).values : {}, ...(hostCheck ? { hostCheck } : {}) }
      }
      case 'docker': {
        if (selector && (!selector.project || selector.service === '')) throw new Error('容器范围无效')
        const rows = await (selector ? listTopologyContainers(await connect()) : listDockerContainers(await connect()))
        const all = selector ? rows.filter(item => item.project === selector.project &&
          (selector.service === undefined || item.service === selector.service)) : rows
        const bad = all.filter(item => containerFacts(item).abnormal)
        const candidates = bad.filter(item => isId(item.id))
        const chosen = candidates.find(item => item.state === 'running' || item.state === 'restarting') ?? candidates[0]
        const inactive = selector && !bad.length ? all.filter(item => item.state !== 'running' || item.health === 'starting').length : 0
        return { values: { total: all.length, unhealthy: bad.length, ...(inactive && { inactive }) }, ...(chosen && { containerId: chosen.id }) }
      }
      case 'containerLog': {
        if (!isId(containerId)) throw new Error('缺少容器编号')
        const logs = await readDockerContainerLogs(await connect(), containerId, 200)
        const end = Date.now()
        const logAnalysis = analyzeFaultLogs(logs.text, logs.truncated, end)
        return {
          values: summarizeLog(splitLogLines(logs.text).lines).values,
          ...(logAnalysis ? { logAnalysis } : {})
        }
      }
      default:
        throw new Error('未支持的步骤')
    }
  }

  return {
    read(kind, id, containerId, selector) {
      if (id !== connectionId || !SSH_PROBES.has(kind)) return delegate(kind, id, containerId, selector)
      return sshSample(kind, containerId, selector).catch(() => {
        throw new Error('未取得有效数据，请检查连接、权限和采集条件')
      })
    },
    close() {
      closed = true
      const current = client
      client = undefined
      try { current?.end() } catch { /* 关闭失败不影响已返回结果 */ }
    }
  }
}
