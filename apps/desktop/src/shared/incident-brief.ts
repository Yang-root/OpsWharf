import type { CheckResult, Incident, MonitorState } from './incidents'

export type ObservationHealth = Pick<MonitorState, 'lastSuccess' | 'error' | 'gap' | 'localError'>
export type BriefItem = Pick<Incident, 'id' | 'status' | 'source' | 'severity' | 'observation' | 'lastAt' | 'startsAt'> & {
  mapped: boolean
  assigned: boolean
  evidenceCount: number
  sourceCurrent: boolean
  lastCheck?: Pick<CheckResult, 'at' | 'status'>
}

export function incidentBrief(item: BriefItem, health: ObservationHealth, now: number) {
  const { id, source, status, observation, severity, lastAt, startsAt, mapped, assigned, evidenceCount } = item
  const warnings: string[] = []
  if (source === 'external') {
    if (!item.sourceCurrent) warnings.push('来源已更换或移除')
    else if (health.error) warnings.push('最近一次同步失败')
    else if (!health.lastSuccess || now - health.lastSuccess > 120000) warnings.push('监控快照已过期')
  } else {
    if (health.gap) warnings.push('站内历史存在缺口')
    if (health.localError) warnings.push('站内索引更新失败')
  }
  if (!mapped) warnings.push('资源待核对')
  if (observation === 'missing') warnings.push('未再观察到，需复核恢复情况')
  if (status === 'closed') warnings.push('人工关闭不代表资源已恢复')
  const diagnostic = item.lastCheck
  const resultLabels = { ok: '未达诊断阈值', warning: '警告', critical: '严重', partial: '数据不完整', failed: '采集失败' }
  const checkLines = diagnostic
    ? ['最近诊断 ' + new Date(diagnostic.at).toLocaleString('zh-CN') + ' · ' + resultLabels[diagnostic.status]] : []
  if (diagnostic && diagnostic.at < lastAt) warnings.push('诊断之后有更新的告警观察')
  const next = status === 'closed' ? '核对关闭依据和后续采样'
    : diagnostic?.status === 'failed' || diagnostic?.status === 'partial' ? '检查连接、权限和采集条件后复查'
    : !mapped ? '先核对环境和连接绑定'
      : warnings.length ? '核对采集状态和最新证据'
        : !assigned ? '安排值班人认领并核查证据' : '复查证据和近期变更，记录处理进展'
  const level = { critical: '严重', warning: '警告', info: '提示' }[severity]
  const phase = { open: '待处理', claimed: '处理中', closed: '已关闭' }[status]
  const observed = { active: '快照告警中', suppressed: '静默或抑制', unprocessed: '待监控处理',
    threshold: '阈值触发', missing: '最近未观察到' }[observation]
  const text = [
    [source === 'local' ? '站内' : '外部监控', level, phase, assigned ? '已认领' : '未认领', observed].join(' · '),
    '事件 ' + id,
    '最近观察 ' + new Date(lastAt).toLocaleString('zh-CN') + ' · 证据 ' + evidenceCount + ' 条',
    ...checkLines, ...warnings, '建议' + next
  ].join('\n')
  return { id, source, severity, status, observation, startsAt, lastAt, mapped, assigned, evidenceCount, warnings, next, text }
}
