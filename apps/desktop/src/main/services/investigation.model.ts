import type { InvestigationInput, InvestigationReport, InvestigationStep, ProbeKind } from '../../shared/incidents'
import { HIGH_RULES, LONG_QUERY_SECONDS } from './diagnosis.model'

export interface Sample {
  values: Record<string, number>
  containerId?: string
  logAnalysis?: InvestigationStep['logAnalysis']
  hostCheck?: InvestigationReport['hostCheck']
}

const labels: Record<ProbeKind, string> = {
  host: '主机资源', systemLog: '系统日志', docker: '容器状态', containerLog: '异常容器日志',
  capacity: '数据库容量', activity: '长查询', locks: '锁等待', redisMemory: 'Redis 内存', redisClients: 'Redis 客户端'
}
const checks = {
  memoryPercent: ['内存压力可能拖慢请求', '核对进程常驻内存、缓存和交换区变化。'],
  diskPercent: ['磁盘空间可能限制写入', '检查告警挂载点的剩余空间和增长速度。'],
  loadPerCpu: ['计算或 I/O 排队可能增加延迟', '对比 CPU 使用率、运行队列和 I/O 等待。'],
  connectionPercent: ['数据库连接可能趋于饱和', '核对连接池排队与空闲连接回收情况。']
} as const

function describe(step: InvestigationStep, v: Record<string, number>, report: InvestigationReport, topology: boolean) {
  function signal(basis: string, cause: string, verify: string) {
    step.status = 'signal'
    report.hypotheses.push(basis + '，' + cause + '。')
    report.next.push(verify)
  }
  function valid(...keys: string[]) {
    return keys.every(k => Number.isFinite(v[k]) && v[k] >= 0)
  }
  switch (step.kind) {
    case 'host':
    case 'capacity': {
      const values: string[] = []
      const missing: string[] = []
      for (const key of Object.keys(checks) as (keyof typeof checks)[]) {
        if ((step.kind === 'capacity') !== (key === 'connectionPercent')) continue
        const rule = HIGH_RULES.find(r => r.key === key)!
        if (!valid(key)) {
          missing.push(rule.label)
          continue
        }
        const fact = rule.label + ' ' + v[key] + rule.unit
        values.push(fact)
        if (v[key] >= rule.warning) signal(fact, checks[key][0], checks[key][1])
      }
      if (values.length && missing.length) report.gaps.push(missing.join('、') + '未采集。')
      return values.join(' · ')
    }
    case 'docker':
      if (!valid('total','unhealthy') || v.unhealthy > v.total) return ''
      if (topology && !v.total) {
        step.status = 'missing'
        report.gaps.push('未匹配到拓扑指定的容器，请核对部署位置和 Compose 标签。')
        return '没有容器符合所选拓扑的标签，未读取其他容器的日志'
      }
      if (topology && v.inactive && !v.unhealthy) {
        step.status = 'missing'
        report.gaps.push('部分容器未运行或仍在启动，请确认是否为计划内停机或已完成的任务。')
        return '匹配 ' + v.total + ' 个容器，其中 ' + v.inactive + ' 个尚不能确认运行状态'
      }
      if (v.unhealthy) signal((topology ? '所选拓扑内发现 ' : '发现 ') + v.unhealthy + ' 个状态异常的容器', '服务实例可能不可用',
        '先确认异常容器属于受影响服务，再核对退出原因与健康检查。')
      if (!v.total) report.gaps.push('未发现容器，请确认服务的部署位置。')
      return (topology ? '所选拓扑匹配 ' : '共 ') + v.total + ' 个容器，异常 ' + v.unhealthy + ' 个'
    case 'containerLog':
    case 'systemLog':
      if (!valid('lines','errors','timeouts') || !v.lines) return ''
      if (v.timeouts || v.errors) signal(labels[step.kind] + '尾部命中异常关键词', '可能存在运行错误或依赖超时',
        '对照告警时间和请求编号复核日志，关键词可能来自历史记录。')
      return '最近 ' + v.lines + ' 行，错误关键词 ' + v.errors + ' 行，超时关键词 ' + v.timeouts + ' 行'
    case 'activity':
      if (!valid('longQueries')) return ''
      if (v.longQueries) signal('可见长查询 ' + v.longQueries + ' 个', '查询耗时可能拖累请求',
        '核对慢查询时间段及执行计划，确认与受影响请求是否相关。')
      return '当前账户可见，持续至少 ' + LONG_QUERY_SECONDS + ' 秒的活动查询 ' + v.longQueries + ' 个'
    case 'locks':
      if (!valid('lockWaits')) return ''
      if (v.lockWaits) signal('可见锁等待 ' + v.lockWaits + ' 个', '事务阻塞可能导致排队',
        '核对阻塞事务、持锁时间和受影响的业务请求。')
      return '当前账户可见，锁等待 ' + v.lockWaits + ' 个'
    case 'redisClients':
      if (!valid('clients','blocked')) return ''
      if (v.blocked) signal('Redis 阻塞客户端 ' + v.blocked + ' 个', '可能有等待中的请求',
        '确认阻塞是否来自预期的队列操作，并比对请求延迟。')
      return 'Redis 已连接 ' + v.clients + ' 个客户端，阻塞 ' + v.blocked + ' 个'
    case 'redisMemory': {
      if (!valid('usedBytes')) return ''
      const used = 'Redis 已用 ' + (v.usedBytes / 1048576).toFixed(1) + ' MiB'
      if (!valid('maxBytes') || !v.maxBytes) {
        report.gaps.push('Redis 未设置或未取得内存上限，无法判断余量。')
        return used
      }
      const ratio = v.usedBytes / v.maxBytes
      const fact = used + '，占上限 ' + (100 * ratio).toFixed(1) + '%'
      if (ratio >= 0.9) signal(fact, '缓存可能面临内存压力', '核对淘汰策略、淘汰计数与缓存命中率。')
      return fact
    }
  }
}

type Read = (kind: ProbeKind, id: string, containerId?: string) => Promise<Sample>
const TIMEOUT = Symbol('timeout')
async function boundedRead(read: () => Promise<Sample>, remaining: number) {
  if (remaining <= 0) return TIMEOUT
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([read(), new Promise<typeof TIMEOUT>(resolve => {
      timer = setTimeout(() => resolve(TIMEOUT), remaining)
    })])
  } finally { clearTimeout(timer) }
}

/** 检查类型只由固定分支产生，标题仅用于判断症状，不参与远程参数拼接。 */
export async function investigate(input: InvestigationInput, ssh: boolean, title: string,
  verify: () => Promise<void>, read: Read): Promise<InvestigationReport> {
  const startedAt = Date.now()
  const report: InvestigationReport = { startedAt, finishedAt: startedAt, stop: 'complete',
    steps: [], hypotheses: [], gaps: [], next: [] }
  const { steps, gaps, next } = report
  const topology = !!input.topologyId
  const service = input.symptom === 'slow' || input.symptom === 'unavailable' ||
    /超时|慢|延[迟时]|不可用|无响应|无法访问|锁等待|死锁|容器|timeout|slow|latency|unavailable|down|container|docker|lock.?wait|deadlock/i.test(title)
  async function take(kind: ProbeKind, connectionId: string, reason: string, container?: string) {
    if (report.stop !== 'complete') return
    if (steps.length >= 7) {
      report.stop = 'budget'
      gaps.push('已达 7 步上限，从「' + labels[kind] + '」起未继续采集。')
      return
    }
    await verify()
    const step: InvestigationStep = { kind, connectionId, reason, at: Date.now(), status: 'ok', summary: '' }
    steps.push(step)
    const sample = await boundedRead(() => read(kind, connectionId, container).catch(() => ({ values: {} })),
      30000 - (Date.now() - startedAt))
    if (sample === TIMEOUT || Date.now() - startedAt >= 30000) {
      report.stop = 'timeout'
      step.status = 'missing'
      step.summary = '达到 30 秒采集上限，已停止后续检查'
      return
    }
    step.summary = describe(step,sample.values,report,topology)
    if (!step.summary) {
      step.status = 'missing'
      step.summary = '未获得有效数据，请核对连接、权限与采集条件'
    }
    if (sample.logAnalysis) step.logAnalysis = sample.logAnalysis
    if (sample.hostCheck) report.hostCheck = sample.hostCheck
    return { signal: step.status === 'signal', missing: step.status === 'missing', sample }
  }

  const id = input.connectionId
  const db = ssh ? input.databaseId : id
  let timeoutHint = false
  let pressure = false
  // 拓扑路径优先取得各资源的基础读数，避免日志和锁等待用尽步数而完全跳过缓存。
  let capacity: Awaited<ReturnType<typeof take>>
  let clients: Awaited<ReturnType<typeof take>>
  if (ssh) {
    const host = await take('host',id,'先检查主机资源是否达到警戒值')
    pressure = !!host?.signal
    const needsLog = pressure || host?.missing || gaps.length
    let docker: Awaited<ReturnType<typeof take>>
    if (topology) {
      docker = await take('docker',id,'只检查符合所选拓扑 Compose 标签的容器')
      if (db) capacity = await take('capacity',db,'核对拓扑中数据库的连接余量')
      if (input.redisId) clients = await take('redisClients',input.redisId,'核对拓扑中缓存的客户端阻塞情况')
    }
    if (needsLog) {
      const log = await take('systemLog',id,pressure ? '主机资源达到警戒值，核对系统错误' : '资源采样不完整，尝试从系统日志补证')
      timeoutHint = !!log?.sample.values.timeouts
    }
    if (topology || service || timeoutHint || pressure) {
      if (!topology) docker = await take('docker',id,service ? '服务异常，检查实例状态' : '核对主机异常是否伴随容器故障')
      if (docker?.signal && docker.sample.containerId) {
        const log = await take('containerLog',id,topology ? '抽查拓扑内一个异常容器的日志尾部' : '抽查一个异常容器的日志尾部',docker.sample.containerId)
        timeoutHint ||= !!log?.sample.values.timeouts
      } else if (docker?.signal) gaps.push('缺少可用的容器编号，未检查应用日志。')
      else if (service && docker && !docker.missing && docker.sample.values.total)
        gaps.push('容器状态未见异常，未读取应用日志，仍需核对服务请求与依赖链路。')
    }
  }

  if (db) {
    if (!topology) capacity = await take('capacity',db,ssh ? '检查指定数据库依赖的连接余量' : '先检查数据库连接容量')
    if (capacity?.signal || capacity?.missing || service || timeoutHint) {
      const activity = await take('activity',db,capacity?.signal ? '连接使用率偏高，核对长查询' :
        capacity?.missing ? '容量采样缺失，尝试核对活动查询' : '服务异常或超时，核对长查询')
      if (activity?.signal || activity?.missing || service || timeoutHint)
        await take('locks',db,activity?.signal ? '存在长查询，检查是否伴随锁等待' : '短时阻塞可能未达长查询阈值，核对锁等待')
    }
  }
  if (input.redisId) {
    if (!topology) clients = await take('redisClients',input.redisId,'检查指定缓存是否有客户端阻塞')
    if (clients?.signal || clients?.missing || service || pressure || timeoutHint)
      await take('redisMemory',input.redisId,clients?.signal ? '客户端出现阻塞，核对缓存内存余量' : '补查缓存内存压力')
  }
  const missing = steps.filter(step => step.status === 'missing').map(step => labels[step.kind])
  if (missing.length) gaps.push(missing.join('、') + '缺少数据，不能排除相关异常。')
  if (ssh && (service || timeoutHint) && !db && !input.redisId)
    gaps.push('未指定数据库或 Redis 连接，未检查下游依赖。')
  if (!report.hypotheses.length) gaps.push('现有采样暂不能确定原因，单次检查不能证明服务正常。')
  if (gaps.length || !next.length) next.push('核对受影响服务、告警时段和采集权限，按需补查缺失证据。')
  report.finishedAt = Date.now()
  return report
}
