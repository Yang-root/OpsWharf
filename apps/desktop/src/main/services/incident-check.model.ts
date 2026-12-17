import type { CheckResult } from '../../shared/incidents'
import type { IncidentSettings, StoredIncident } from '../models/incident.repository'
import type { StoredConnection } from '../models/connection.repository'
import { HIGH_RULES } from './diagnosis.model'

export function checkPlan(item: StoredIncident, s: IncidentSettings, target?: StoredConnection, impact = false) {
  const external = item.source === 'external'
  const keys = target?.type === 'ssh' ? ['memoryPercent','diskPercent','loadPerCpu']
    : target?.type === 'mysql' || target?.type === 'postgres' ? ['connectionPercent'] : []
  const focus = /disk|filesystem|磁盘/i.test(item.title) ? 'diskPercent'
    : /cpu|load|负载/i.test(item.title) ? 'loadPerCpu' : 'memoryPercent'
  const rules = HIGH_RULES.filter(r => keys.includes(r.key))
    .sort((a,b) => Number(b.key === focus) - Number(a.key === focus))
  const blocked = item.status === 'closed' ? '事件已关闭'
    : !target ? '请先核对并绑定资源'
    : item.env && item.env !== target.env ? '环境不匹配'
    : !keys.length && !(impact && target.type === 'redis') ? '当前资源类型暂不支持'
    : external && s.origin !== item.origin ? '监控来源已变更'
    : external && item.observation !== 'active' ? '仅活动告警可诊断'
    : external && (s.error || !s.lastSuccess || Date.now() - s.lastSuccess > 120000) ? '请先同步监控快照'
    : ''
  const label = rules.length && target ? target.type.toUpperCase() + ' · ' + target.env + ' · ' +
    rules.map(r => r.label).join('、') : ''
  const retryAt = item.attemptedAt ? item.attemptedAt + 60000 : 0
  return { rules, plan: { label, blocked, retryAt } }
}

export function summarizeCheck(rules: ReturnType<typeof checkPlan>['rules'], signals: Record<string,number>): CheckResult {
  const values = rules.map(rule => ({ rule, value: signals[rule.key] }))
  const valid = values.filter(v => Number.isFinite(v.value) && v.value >= 0)
  const critical = valid.find(v => v.value >= v.rule.critical)
  const warning = valid.find(v => v.value >= v.rule.warning)
  const missing = valid.length < values.length
  const status = critical ? 'critical' : warning ? 'warning' : !valid.length ? 'failed' : missing ? 'partial' : 'ok'
  const summary = values.map(v => v.rule.label + ' ' + (valid.includes(v) ? v.value + v.rule.unit : '未采集')).join(' · ')
  const advice = (critical ?? warning)?.rule.advice ?? (missing ? '检查连接、权限和采集条件后复查' : '本次未达到诊断阈值，请对照原告警条件持续观察')
  const metrics = Object.fromEntries(valid.filter(v => ['memoryPercent','diskPercent','loadPerCpu','connectionPercent']
    .includes(v.rule.key)).map(v => [v.rule.key,v.value]))
  return { at: Date.now(), status, summary, advice, metrics }
}
