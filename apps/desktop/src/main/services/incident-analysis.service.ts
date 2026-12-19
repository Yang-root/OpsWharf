import type { Environment, KnowledgeSearchResult } from '../../shared/api'
import type { CheckInput, IncidentAnalysis, IncidentMetric, InvestigationHostCheck, InvestigationReport, InvestigationStep, ProbeKind } from '../../shared/incidents'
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
const probeLabels: Record<ProbeKind, string> = {
  host: '主机资源', systemLog: '系统日志', docker: '容器状态', containerLog: '异常容器日志',
  capacity: '数据库连接', activity: '长查询', locks: '锁等待', redisMemory: 'Redis 内存', redisClients: 'Redis 客户端'
}
const stopLabels = { complete: '检查结束', budget: '达到步数上限', timeout: '超时停止' } as const
const severityLabels = { critical: '严重', warning: '警告', info: '提示' } as const
const text = (value: unknown, max = 240) => typeof value === 'string'
  ? value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max) : ''
const integer = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined

function validReport(value: unknown): value is InvestigationReport {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const report = value as Partial<InvestigationReport>
  return typeof report.startedAt === 'number' && Number.isFinite(report.startedAt) && report.startedAt > 0 &&
    typeof report.finishedAt === 'number' && Number.isFinite(report.finishedAt) && report.finishedAt >= report.startedAt &&
    (report.stop === 'complete' || report.stop === 'budget' || report.stop === 'timeout') &&
    Array.isArray(report.steps) && report.steps.length > 0 &&
    Array.isArray(report.hypotheses) && Array.isArray(report.gaps) && Array.isArray(report.next)
}

function stepsOf(report: InvestigationReport, allowed: ReadonlySet<string> | null, connectionId: string): InvestigationStep[] {
  const result: InvestigationStep[] = []
  for (const raw of report.steps as unknown[]) {
    if (!raw || typeof raw !== 'object') continue
    const step = raw as Partial<InvestigationStep>
    const kind = typeof step.kind === 'string' && Object.prototype.hasOwnProperty.call(probeLabels, step.kind)
      ? step.kind as ProbeKind : undefined
    const status = step.status === 'ok' || step.status === 'signal' || step.status === 'missing' ? step.status : undefined
    const id = typeof step.connectionId === 'string' ? step.connectionId : ''
    if (!kind || !status || !id) continue
    if (allowed !== null && id !== connectionId && !allowed.has(id)) continue
    result.push({ ...step as InvestigationStep, kind, status, connectionId: id })
  }
  return result
}

function hostEvidence(value: unknown, out: IncidentAnalysis) {
  if (!value || typeof value !== 'object') return
  const check = value as Partial<InvestigationHostCheck>
  if (!Array.isArray(check.steps) || !Array.isArray(check.findings)) return
  const counts = { ok: 0, warn: 0, error: 0, skipped: 0 }
  let total = 0
  for (const raw of check.steps as unknown[]) {
    if (!raw || typeof raw !== 'object') continue
    const status = (raw as { status?: unknown }).status
    if (status !== 'ok' && status !== 'warn' && status !== 'error' && status !== 'skipped') continue
    counts[status]++
    total++
  }
  if (!total) return
  out.facts.push('主机排查 · 共 ' + total + ' 步 · 正常 ' + counts.ok + ' 步 · 需关注 ' + counts.warn +
    ' 步 · 失败 ' + counts.error + ' 步 · 跳过 ' + counts.skipped + ' 步')
  const incomplete = counts.error + counts.skipped
  if (incomplete) out.gaps.push('主机排查有 ' + incomplete + ' 步失败或跳过，结论不完整。')
  let shown = 0
  for (const raw of check.findings as unknown[]) {
    if (shown >= 4) break
    if (!raw || typeof raw !== 'object') continue
    const finding = raw as { severity?: unknown; title?: unknown }
    const severity = typeof finding.severity === 'string' && Object.prototype.hasOwnProperty.call(severityLabels, finding.severity)
      ? severityLabels[finding.severity as keyof typeof severityLabels] : ''
    const title = text(finding.title, 120)
    if (!severity || !title) continue
    out.facts.push('主机排查发现 · ' + severity + ' · ' + title)
    shown++
  }
}

function logEvidence(value: unknown, stale: boolean, out: IncidentAnalysis,
  addHypothesis: (cause: string, basis: string, verify: string) => void) {
  if (!value || typeof value !== 'object') return false
  const logs = value as Record<string, unknown>
  const current = integer(logs.current), previous = integer(logs.previous)
  const outside = integer(logs.outside), skipped = integer(logs.skippedLines)
  const context = logs.context && typeof logs.context === 'object' ? logs.context as Record<string, unknown> : undefined
  if (current === undefined || previous === undefined || outside === undefined || skipped === undefined || !context ||
      !Array.isArray(context.facts) || !Array.isArray(context.candidates) || !Array.isArray(context.gaps)) return false
  const start = typeof logs.start === 'string' ? Date.parse(logs.start) : NaN
  const end = typeof logs.end === 'string' ? Date.parse(logs.end) : NaN
  let fact = '容器日志两窗口分析'
  if (Number.isFinite(start) && Number.isFinite(end)) fact += ' · 覆盖 ' + stamp(start) + ' ~ ' + stamp(end)
  fact += ' · 最近 5 分钟 ' + current + ' 条 · 此前 5 分钟 ' + previous + ' 条'
  if (outside) fact += ' · 窗口外 ' + outside + ' 条'
  if (skipped) fact += ' · 无法解析 ' + skipped + ' 行'
  if (logs.truncated === true) fact += ' · 样本已截断'
  out.facts.push(fact)
  let patterns = 0
  for (const item of context.facts as unknown[]) {
    if (patterns >= 3) break
    const pattern = text(item, 200)
    if (!pattern) continue
    out.facts.push('容器日志 · ' + pattern)
    patterns++
  }
  if (!stale) {
    let candidates = 0
    for (const raw of context.candidates as unknown[]) {
      if (candidates >= 2) break
      if (!raw || typeof raw !== 'object') continue
      const candidate = raw as { cause?: unknown; support?: unknown; counter?: unknown; next?: unknown }
      const cause = text(candidate.cause, 160)
      if (!cause) continue
      const support = text(candidate.support, 200) || '两窗口统计显示异常线索'
      const verify = [text(candidate.counter, 200), text(candidate.next, 200)].filter(Boolean).join(' ') ||
        '结合覆盖范围复核日志与依赖状态。'
      addHypothesis(cause, '容器日志两窗口分析 · ' + support, verify)
      candidates++
    }
  }
  let gaps = 0
  for (const item of context.gaps as unknown[]) {
    if (gaps >= 3) break
    const gap = text(item, 220)
    if (!gap) continue
    out.gaps.push('容器日志：' + gap)
    gaps++
  }
  return true
}

/** 将同一事件最近一次取证报告的固定规则内容压缩为分析结论，不复制原因、原始错误或拓扑别名。 */
function investigationEvidence(row: Snapshot, out: IncidentAnalysis,
  allowed: ReadonlySet<string> | null, connectionId: string) {
  if (!validReport(row.investigation)) return []
  const report = row.investigation
  const steps = stepsOf(report, allowed, connectionId)
  if (!steps.length) return []
  const allInScope = steps.length === report.steps.length
  const finish = report.finishedAt
  const stale = finish < row.start || finish > out.generatedAt || out.generatedAt - finish > 900000
  const counts = { ok: 0, signal: 0, missing: 0 }
  for (const step of steps) counts[step.status]++
  out.facts.push('最近动态取证 ' + stamp(finish) + ' · ' + stopLabels[report.stop] + ' · 共 ' + steps.length +
    ' 步，有线索 ' + counts.signal + ' 步，缺少数据 ' + counts.missing + ' 步')
  let signalFacts = 0
  for (const step of steps) {
    if (step.status !== 'signal' || signalFacts >= 5) continue
    const summary = text(step.summary, 200)
    if (!summary) continue
    out.facts.push('动态取证步骤 · ' + probeLabels[step.kind] + ' · 有线索 · ' + summary)
    signalFacts++
  }
  const addHypothesis = (cause: string, basis: string, verify: string) => {
    if (out.hypotheses.some(item => item.cause === cause)) return
    out.hypotheses.push({ cause, basis, verify })
  }
  if (allInScope && !stale) {
    let added = 0
    for (let i = 0; i < report.hypotheses.length && added < 4; i++) {
      const cause = text(report.hypotheses[i], 200)
      if (!cause) continue
      const verify = text(report.next[i], 240) || '逐项复核动态取证线索，必要时重新取证确认当前状态。'
      addHypothesis(cause, '动态取证 · ' + stamp(finish) + ' · 候选原因', verify)
      added++
    }
  }
  if (stale) out.gaps.push('最近动态取证不在事件发生后的最近 15 分钟内，仅作历史参考。')
  if (row.latest > finish) out.gaps.push('取证之后仍有更新的事件观察，请核对最新状态。')
  if (report.stop !== 'complete') out.gaps.push('动态取证未完成（' + stopLabels[report.stop] + '），存在未检查项。')
  if (counts.missing) {
    const labels = [...new Set(steps.filter(step => step.status === 'missing').map(step => probeLabels[step.kind]))]
    out.gaps.push('动态取证有 ' + counts.missing + ' 步缺少数据（' + labels.join('、') + '），不能排除相关异常。')
  }
  if (steps.some(step => step.kind === 'systemLog')) hostEvidence(report.hostCheck, out)
  let logs = 0
  for (const step of steps) {
    if (step.kind !== 'containerLog' || logs >= 2) continue
    if (logEvidence(step.logAnalysis, stale, out, addHypothesis)) logs++
  }
  if (allInScope) {
    let added = 0
    for (const item of report.gaps) {
      if (added >= 5) break
      const gap = text(item, 220)
      if (!gap) continue
      out.gaps.push('动态取证：' + gap)
      added++
    }
  }
  return [...new Set(steps.map(step => step.connectionId))]
}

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
