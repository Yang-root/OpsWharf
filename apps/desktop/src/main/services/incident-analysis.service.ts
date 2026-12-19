import { investigationEvidence } from './investigation-evidence'
import type { Environment, KnowledgeSearchResult } from '../../shared/api'
import type { CheckInput, IncidentAnalysis, IncidentMetric } from '../../shared/incidents'
import { readConnections } from '../models/connection.repository'
import { listFaultEvents } from '../models/fault.repository'
import { readReleaseRecords } from '../models/release.repository'
import { analysisSnapshot } from '../models/incident-analysis.repository'
import { IncidentError } from '../models/incident.repository'
import { identity } from './incident.model'
import { HIGH_RULES } from './diagnosis.model'
import { searchKnowledge } from './knowledge.service'

const checks: Record<IncidentMetric, [string,string,string]> = {
  memoryPercent: ['内存','内存压力可能影响服务','对照进程常驻内存、缓存和交换区趋势，区分进程增长与可回收缓存'],
  diskPercent: ['磁盘','可用空间可能限制写入','核对告警挂载点、剩余空间和增长最快的目录，再确认是否存在写入失败'],
  loadPerCpu: ['负载','计算或 I/O 排队可能增加响应时间','对照 CPU 使用率、运行队列和 I/O 等待，区分计算压力与阻塞'],
  connectionPercent: ['连接数','数据库连接池可能接近容量上限','对照连接上限、活跃及空闲连接趋势，核对连接池释放情况']
}
const safeId = (v: unknown): v is string => typeof v === 'string' && /^[\w.:-]{1,128}$/.test(v)
const stamp = (at: number) => new Date(at).toLocaleString('zh-CN')
type Snapshot = NonNullable<ReturnType<typeof analysisSnapshot>>
function measurements(row: Snapshot, out: IncidentAnalysis, database: boolean) {
  const keys: IncidentMetric[] = database ? ['connectionPercent'] : ['memoryPercent','diskPercent','loadPerCpu']
  const terms: string[] = []
  const stale = row.sampled < row.start || row.sampled > out.generatedAt || out.generatedAt - row.sampled > 900000
  if (!row.sampled) out.gaps.push('尚无诊断采样，请先核对绑定并发起只读诊断。')
  else if (row.result === 'failed') out.gaps.push('最近诊断采集失败，请检查连接和采集权限。')
  else if (!row.metrics) out.gaps.push('旧版诊断缺少结构化数值，请重新采样。')
  else {
    if (stale) out.gaps.push('采样不在事件发生后的最近 15 分钟内，仅作历史参考。')
    if (row.latest > row.sampled) out.gaps.push('采样之后仍有更新的事件观察，请核对最新状态。')
    let valid = 0
    for (const key of keys) {
      const value = row.metrics[key]
      const rule = HIGH_RULES.find(r => r.key === key)
      if (!rule || typeof value !== 'number' || !Number.isFinite(value) || value < 0) continue
      valid++
      const basis = stamp(row.sampled) + ' · ' + rule.label + ' ' + value + rule.unit + '，诊断警戒值 ' + rule.warning + rule.unit
      out.facts.push(basis)
      if (!stale && value >= rule.warning) {
        const [term,cause,verify] = checks[key]
        terms.push(term)
        out.hypotheses.push({ cause, basis, verify })
      }
    }
    if (valid < keys.length) out.gaps.push('部分指标未采集，不能判定为正常。')
    if (valid && !terms.length && !stale) out.gaps.push('已采样指标未达诊断警戒值，请对照原告警阈值和持续时间。')
  }
  return terms
}

function citations(result: KnowledgeSearchResult, connectionId: string, env: Environment, out: IncidentAnalysis) {
  if (result.sourceStates.some(s => s.status === 'failed')) out.gaps.push('部分知识来源读取失败。')
  const conflicts = new Set(result.conflicts.flatMap(c => c.documentIds))
  for (const hit of result.hits) {
    const d = hit.document
    if (!safeId(d.id) || d.status !== 'active' || (d.env && d.env !== env) ||
      !d.connectionIds.length || !d.connectionIds.every(id => id === connectionId) ||
      (d.expiresAt && !(Date.parse(d.expiresAt) > out.generatedAt)) ||
      conflicts.has(d.id) || hit.applicability.status !== 'match') continue
    const ref = hit.citations.find(c => c.documentId === d.id && safeId(c.sectionId))
    if (ref) out.references.push((d.kind === 'markdown' ? '手册' : '复盘') + ' ' + d.id + ' · 章节 ' + ref.sectionId)
    if (out.references.length === 3) break
  }
  if (!out.references.length) out.gaps.push('未找到适用且无冲突的有效知识引用。')
}

export async function analyzeIncident(input: CheckInput | Record<string,unknown>, scope: () => ReadonlySet<string> | null) {
  const { incidentId, connectionId, version } = input ?? {}
  const denied = new IncidentError('事件不可用或已变更，请刷新并核对绑定及权限')
  if (!safeId(incidentId) || !safeId(connectionId) || !Number.isSafeInteger(version) ||
      Object.keys(input).some(k => !['incidentId','connectionId','version'].includes(k))) throw denied
  async function verify(id: string, targetId: string) {
    const resources = await readConnections()
    const allowed = scope()
    if (allowed && !allowed.has(targetId)) throw denied
    const c = resources.find(c => c.id === targetId)
    const row = analysisSnapshot(id)
    if (!c || !row || row.version !== version || row.binding !== identity(c) || (row.env && row.env !== c.env)) throw denied
    return { row, c, allowed }
  }
  try {
    const { row,c,allowed } = await verify(incidentId,connectionId)
    const out: IncidentAnalysis = { incidentId, generatedAt:Date.now(), facts:[], hypotheses:[], gaps:[], references:[] }
    out.facts.push('首次观察 ' + stamp(row.start) + ' · 最近观察 ' + stamp(row.latest))
    if (row.source === 'external' && (!row.current || row.failed || out.generatedAt-row.synced > 120000)) out.gaps.push('外部来源已变更或数据不新鲜，请先核对监控快照。')
    if (row.source === 'local' && row.incomplete) out.gaps.push('站内索引可能不完整。')
    if (row.status === 'closed' || ['missing','suppressed'].includes(row.observation)) out.gaps.push('关闭、静默或未观察到告警均不能证明服务恢复。')
    const terms = measurements(row,out,c.type === 'mysql' || c.type === 'postgres')
    const investigationIds = investigationEvidence(row,out,allowed,connectionId)
    const [faults,releases,knowledge] = await Promise.allSettled([
      listFaultEvents({connectionId,limit:500}), readReleaseRecords(),
      searchKnowledge({ query:terms.join(' ') || (c.type === 'ssh' ? '主机' : '连接数'), connectionId, env:c.env, limit:10 },
        { scope:new Set([connectionId]) })
    ])
    const recent = (id:string,env:string,at:string,hours:number) =>
      id === connectionId && env === c.env && Date.parse(at) < row.start && Date.parse(at) >= row.start-hours*3600000
    if (faults.status === 'rejected') out.gaps.push('历史故障读取失败。')
    else {
      const rows = faults.value.filter(f => safeId(f.id) && recent(f.connectionId,f.env,f.createdAt,168))
        .sort((a,b) => Date.parse(b.createdAt)-Date.parse(a.createdAt)).slice(0,3)
      for (const f of rows) out.facts.push('历史故障 ' + f.id + ' · ' + stamp(Date.parse(f.createdAt)))
      if (rows.length) out.hypotheses.push({ cause:'需排查同资源故障是否复发', basis:'前 7 天故障记录 ' + rows.map(f => f.id).join('、'),
        verify:'对比受影响服务、异常表现和当时的验证结果。仅目标相同不能判断复发。' })
      else out.gaps.push('本地记录中未找到此前 7 天的同资源故障。')
    }
    if (releases.status === 'rejected') out.gaps.push('发布记录读取失败。')
    else {
      const rows = releases.value.filter(r => safeId(r.id) && recent(r.connectionId,r.env,r.startedAt,24))
        .sort((a,b) => Date.parse(b.startedAt)-Date.parse(a.startedAt)).slice(0,3)
      for (const r of rows) out.facts.push('发布 ' + r.id + ' · 开始于 ' + stamp(Date.parse(r.startedAt)))
      if (rows.length) out.hypotheses.push({cause:'需排查近期发布是否影响同一服务', basis:'前 24 小时发布记录 ' + rows.map(r => r.id).join('、'),
        verify:'先确认变更是否实际生效，再核对服务范围及变更前后指标。不能仅凭时间接近决定回滚。'})
      else out.gaps.push('本地记录中未找到此前 24 小时的同资源发布。')
    }
    if (knowledge.status === 'fulfilled') citations(knowledge.value,connectionId,c.env,out)
    else out.gaps.push('知识库检索失败。')
    const latest = await verify(incidentId,connectionId)
    if (row.latest !== latest.row.latest || row.current !== latest.row.current || row.failed !== latest.row.failed) throw denied
    const finalScope = latest.allowed
    if (finalScope && investigationIds.some(id => !finalScope.has(id))) throw denied
    return out
  } catch { throw denied }
}
