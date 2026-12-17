import { createHash } from 'node:crypto'
import type { AlertSeverity, FaultEventSummary, ScheduledRunRecord } from '../../shared/api'
import type { Delivery } from '../../shared/feishu'
import type { CheckResult } from '../../shared/incidents'
import { ALERT_METRIC_META, ALERT_SEVERITY_META, describeAlertCondition, formatAlertValue } from '../../shared/alert-meta'
import type { StoredAlertRule } from '../models/alert.repository'
import { compareAlertValue, resolveAlertMetricValue, type AlertRunContext, type AlertHit } from './alert.model'

export const preview = '【OpsWharf】飞书群机器人测试消息。此消息仅用于确认通知渠道可用。'

export interface Signal {
  kind: Delivery['kind']
  source: string
  text: string
  at: number
  track?: string
  severity?: AlertSeverity
  authorized?: () => boolean
}

const checkLabels: Record<CheckResult['status'], string> = {
  ok: '未发现异常', warning: '警告', critical: '严重', partial: '部分完成', failed: '检查失败'
}

export function diagnosisSignals(
  id: string, status: CheckResult['status'], severity: AlertSeverity, authorized: () => boolean
): Signal[] {
  if (!Object.hasOwn(checkLabels, status) || !['critical', 'warning'].includes(severity) || authorized() !== true) return []
  return [{ kind: 'diagnosis', source: id, text: '自动诊断 · ' + checkLabels[status], at: Date.now(), severity, authorized }]
}

export function digest(...parts: unknown[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

export function faultSignals(event: Pick<FaultEventSummary, 'id' | 'status' | 'updatedAt'>): Signal[] {
  const terminal = { recovered: '已恢复', failed: '处理失败', stopped: '已停止', interrupted: '已中断' }
  if (!Object.hasOwn(terminal, event.status)) return []
  return [{
    kind: 'fault', source: event.id, at: Date.parse(event.updatedAt),
    text: '故障处理 · ' + terminal[event.status as keyof typeof terminal]
  }]
}

export function runSignals(
  context: AlertRunContext,
  record: Pick<ScheduledRunRecord, 'trigger' | 'status' | 'finishedAt' | 'successCount' | 'failureCount'>,
  rules: StoredAlertRule[],
  accepted: AlertHit[]
): Signal[] {
  const signals: Signal[] = []
  if (record.status === 'skipped') return signals
  const source = context.runId
  const at = Date.parse(record.finishedAt)
  const hits = new Map(accepted.map(hit => [hit.cooldownKey, hit]))
  for (const rule of rules) {
    if (!rule.enabled || rule.templateId !== context.templateId) continue
    const scope = context.connectionIds.filter(id => !rule.connectionIds.length || rule.connectionIds.includes(id))
    if (!scope.length) continue
    const grouped = rule.metric === 'runFailureCount'
    for (const id of grouped ? ['*'] : scope) {
      const track = digest(context.taskId, rule.id, rule.updatedAt, rule.metric, rule.operator,
        rule.threshold, rule.severity, grouped ? [...scope].sort() : id)
      const hit = hits.get(rule.id + ':' + id)
      let value = hit?.value
      if (!hit) {
        // 没有命中还可能是冷却、缺失、采集失败。只能用本次有效正常采样解除告警。
        if (context.batchFailure) continue
        const complete = (target: string) => context.items.some(item => item.connectionId === target && item.ok === true)
        if (grouped) {
          if (!scope.every(complete)) continue
          value = 0
        } else {
          const sample = context.reportItems?.find(item => item.connectionId === id && item.ok === true)
          if (!sample || !complete(id)) continue
          value = resolveAlertMetricValue(rule.metric, sample) ?? undefined
        }
        if (value === undefined || compareAlertValue(value, rule.operator, rule.threshold)) continue
      }
      if (value === undefined || !Number.isFinite(value) || !Number.isFinite(rule.threshold)) continue
      const label = hit ? ALERT_SEVERITY_META[rule.severity].label + '告警' : '指标恢复'
      signals.push({
        kind: hit ? 'alert' : 'recovery', source, at, track, severity: rule.severity,
        text: label + ' · ' + ALERT_METRIC_META[rule.metric].label + ' ' + formatAlertValue(rule.metric, value)
          + '\n告警条件 ' + describeAlertCondition(rule.metric, rule.operator, rule.threshold)
      })
    }
  }
  if (record.trigger === 'schedule' && Number.isSafeInteger(record.successCount) && Number.isSafeInteger(record.failureCount)) {
    signals.push({ kind: 'inspection', source, at,
      text: context.batchFailure
        ? '定时巡检 · 整批执行失败，未取得逐项结果'
        : '定时巡检 · 成功 ' + record.successCount + ' 项，失败 ' + record.failureCount + ' 项' })
  }
  return signals
}
