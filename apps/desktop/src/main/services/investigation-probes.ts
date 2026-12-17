import { containerFacts } from '../domain/container-facts'
import type { ProbeKind, TopologyFields } from '../../shared/incidents'
import { listDockerContainers, listTopologyContainers } from '../connectors/docker.connector'
import { connectSshClient } from '../connectors/ssh.connector'
import { readConnections, type StoredConnection } from '../models/connection.repository'
import { LONG_QUERY_SECONDS, splitLogLines } from './diagnosis.model'
import { collectIncidentSignals } from './diagnosis.service'
import { getDockerLogs } from './docker.service'
import { runQuery } from './query.service'
import { readInspectionInfo } from './redis.service'
import { readConnectionLogTail, resolveSshTarget } from './ssh.service'

type ContainerSelector = Pick<TopologyFields, 'project' | 'service'>

interface Sample {
  values: Record<string, number>
  /** 仅供调度器交给下一次容器日志采集，不进入报告。 */
  containerId?: string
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
