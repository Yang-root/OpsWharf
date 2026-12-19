import type { IncidentAnalysis, InvestigationHostCheck, InvestigationReport, InvestigationStep, ProbeKind } from '../../shared/incidents'

const stamp = (at: number) => new Date(at).toLocaleString('zh-CN')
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
export function investigationEvidence(row: { investigation?: InvestigationReport; start: number; latest: number }, out: IncidentAnalysis,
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
