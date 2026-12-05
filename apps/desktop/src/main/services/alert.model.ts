import type {
  AlertMetric,
  AlertNotification,
  AlertOperator,
  AlertRuleInput,
  AlertSeverity,
  InspectionReportItem,
  InspectionType,
  ScheduledRunConnectionResult
} from '../../shared/api'
import {
  ALERT_METRIC_META,
  ALERT_OPERATOR_META,
  formatAlertValue,
  isAlertMetric,
  isAlertOperator,
  isAlertSeverity
} from '../../shared/alert-meta'

export const MAX_ALERT_NAME_LENGTH = 40
export const MAX_ALERT_CONNECTIONS = 10
export const MAX_COOLDOWN_MINUTES = 1440
export const MAX_ALERT_THRESHOLD = 1_000_000_000
export const ALERT_COOLDOWN_RETENTION_MS = 48 * 3600 * 1000

export interface NormalizedAlertRuleInput {
  name: string
  templateId: string
  connectionIds: string[]
  metric: AlertMetric
  operator: AlertOperator
  threshold: number
  cooldownMinutes: number
  severity: AlertSeverity
  enabled: boolean
}

/** 校验规则入参；模板存在性与连接类型由服务层再校验。 */
export function normalizeAlertRuleInput(
  input: AlertRuleInput,
  templateType: InspectionType
): NormalizedAlertRuleInput {
  const name = input.name.trim()
  if (!name) throw new Error('规则名称不能为空')
  if (name.length > MAX_ALERT_NAME_LENGTH) {
    throw new Error(`规则名称最多 ${MAX_ALERT_NAME_LENGTH} 个字符`)
  }

  const templateId = input.templateId.trim()
  if (!templateId) throw new Error('请选择巡检模板')

  if (!isAlertMetric(input.metric)) throw new Error('告警指标无效')
  const metricMeta = ALERT_METRIC_META[input.metric]
  if (!metricMeta.types.includes(templateType)) {
    throw new Error(`指标「${metricMeta.label}」不适用于该模板类型`)
  }

  if (!isAlertOperator(input.operator)) throw new Error('比较符无效')
  if (!Number.isFinite(input.threshold)) throw new Error('阈值需为有效数字')
  if (Math.abs(input.threshold) > MAX_ALERT_THRESHOLD) {
    throw new Error('阈值超出允许范围')
  }

  if (
    !Number.isInteger(input.cooldownMinutes) ||
    input.cooldownMinutes < 0 ||
    input.cooldownMinutes > MAX_COOLDOWN_MINUTES
  ) {
    throw new Error(`冷却时间需为 0–${MAX_COOLDOWN_MINUTES} 的整数分钟`)
  }

  if (!isAlertSeverity(input.severity)) throw new Error('严重级别无效')

  const connectionIds = [...new Set(input.connectionIds.filter(Boolean))]
  if (connectionIds.length > MAX_ALERT_CONNECTIONS) {
    throw new Error(`单条规则最多 ${MAX_ALERT_CONNECTIONS} 个连接`)
  }

  return {
    name,
    templateId,
    connectionIds,
    metric: input.metric,
    operator: input.operator,
    threshold: input.threshold,
    cooldownMinutes: input.cooldownMinutes,
    severity: input.severity,
    enabled: input.enabled === true
  }
}

export function compareAlertValue(
  value: number,
  operator: AlertOperator,
  threshold: number
): boolean {
  switch (operator) {
    case 'gt':
      return value > threshold
    case 'gte':
      return value >= threshold
    case 'lt':
      return value < threshold
    case 'lte':
      return value <= threshold
    default:
      return false
  }
}

export interface AlertRuleLike {
  id: string
  name: string
  templateId: string
  connectionIds: string[]
  metric: AlertMetric
  operator: AlertOperator
  threshold: number
  cooldownMinutes: number
  severity: AlertSeverity
  enabled: boolean
}

export interface AlertRunContext {
  taskId: string
  taskName: string
  templateId: string
  templateName: string
  runId: string
  /** 任务目标连接 */
  connectionIds: string[]
  items: ScheduledRunConnectionResult[]
  /** 完整巡检明细，仅用于连接级指标 */
  reportItems?: InspectionReportItem[]
  /** 批次级失败：没有逐连接明细，按目标连接数计入失败 */
  batchFailure?: boolean
}

export interface AlertHit {
  rule: AlertRuleLike
  value: number
  connectionId?: string
  connectionName?: string
  /** 冷却键：ruleId:connectionId，运行级为 ruleId:* */
  cooldownKey: string
}

/** 从巡检明细中取连接级指标；数据缺失返回 null，跳过判定。 */
export function resolveAlertMetricValue(
  metric: AlertMetric,
  item: InspectionReportItem
): number | null {
  if (metric === 'rowCount') {
    if (item.query) return item.query.rowCount
    if (item.redis) return item.redis.rows.length
    return null
  }

  const metrics = item.metrics
  if (!metrics) return null

  switch (metric) {
    case 'memoryPercent':
      if (metrics.memoryUsed === null || metrics.memoryTotal === null || metrics.memoryTotal <= 0) {
        return null
      }
      return (metrics.memoryUsed / metrics.memoryTotal) * 100
    case 'diskPercent':
      if (metrics.diskUsed === null || metrics.diskTotal === null || metrics.diskTotal <= 0) {
        return null
      }
      return (metrics.diskUsed / metrics.diskTotal) * 100
    case 'load1':
      return metrics.load1
    case 'loadPerCpu':
      if (metrics.load1 === null || metrics.cpuCount === null || metrics.cpuCount <= 0) return null
      return metrics.load1 / metrics.cpuCount
    default:
      return null
  }
}

/**
 * 评估一次运行命中的规则。只处理启用、模板一致且连接范围有交集的规则；
 * 运行级指标每次运行最多一条候选，连接级指标逐连接判定。
 */
export function evaluateAlertRules(
  rules: AlertRuleLike[],
  context: AlertRunContext
): AlertHit[] {
  const hits: AlertHit[] = []

  for (const rule of rules) {
    if (!rule.enabled || rule.templateId !== context.templateId) continue

    const scoped =
      rule.connectionIds.length > 0
        ? context.connectionIds.filter((id) => rule.connectionIds.includes(id))
        : [...context.connectionIds]
    if (scoped.length === 0) continue

    const meta = ALERT_METRIC_META[rule.metric]
    if (!meta) continue

    if (meta.scope === 'run') {
      const failed = context.batchFailure
        ? scoped.length
        : context.items.filter((item) => !item.ok && scoped.includes(item.connectionId)).length
      if (compareAlertValue(failed, rule.operator, rule.threshold)) {
        hits.push({ rule, value: failed, cooldownKey: `${rule.id}:*` })
      }
      continue
    }

    for (const item of context.reportItems ?? []) {
      if (!item.ok || !scoped.includes(item.connectionId)) continue
      const value = resolveAlertMetricValue(rule.metric, item)
      if (value === null) continue
      if (!compareAlertValue(value, rule.operator, rule.threshold)) continue
      hits.push({
        rule,
        value,
        connectionId: item.connectionId,
        connectionName: item.name,
        cooldownKey: `${rule.id}:${item.connectionId}`
      })
    }
  }

  return hits
}

export interface AlertCooldownResult {
  hits: AlertHit[]
  cooldowns: Record<string, string>
}

/** 过滤冷却期内的候选，并为通过的候选记录新的触发时间。 */
export function applyAlertCooldown(
  hits: AlertHit[],
  cooldowns: Record<string, string>,
  now: Date
): AlertCooldownResult {
  const next = { ...cooldowns }
  const accepted: AlertHit[] = []

  for (const hit of hits) {
    const minutes = hit.rule.cooldownMinutes
    if (minutes > 0) {
      const last = next[hit.cooldownKey]
      const lastMs = last ? Date.parse(last) : Number.NaN
      if (Number.isFinite(lastMs) && now.getTime() - lastMs < minutes * 60_000) continue
      next[hit.cooldownKey] = now.toISOString()
    }
    accepted.push(hit)
  }

  return { hits: accepted, cooldowns: next }
}

/** 清理已删除规则或超过保留期的冷却键。 */
export function pruneAlertCooldowns(
  cooldowns: Record<string, string>,
  ruleIds: Set<string>,
  now: Date
): Record<string, string> {
  const next: Record<string, string> = {}
  for (const [key, value] of Object.entries(cooldowns)) {
    const separator = key.indexOf(':')
    if (separator <= 0 || !ruleIds.has(key.slice(0, separator))) continue
    const time = Date.parse(value)
    if (!Number.isFinite(time)) continue
    if (now.getTime() - time > ALERT_COOLDOWN_RETENTION_MS) continue
    next[key] = value
  }
  return next
}

export function buildAlertMessage(hit: AlertHit, context: AlertRunContext): string {
  const meta = ALERT_METRIC_META[hit.rule.metric]
  const symbol = ALERT_OPERATOR_META[hit.rule.operator].symbol
  const actual = formatAlertValue(hit.rule.metric, hit.value)
  const expected = formatAlertValue(hit.rule.metric, hit.rule.threshold)
  const target = hit.connectionName
    ? `「${hit.connectionName}」`
    : `「${context.taskName}」本次运行`
  return `${target}${meta.label} ${actual} ${symbol} ${expected}`
}

export function buildAlertNotification(
  hit: AlertHit,
  context: AlertRunContext,
  id: string,
  createdAt: string
): AlertNotification {
  return {
    id,
    ruleId: hit.rule.id,
    ruleName: hit.rule.name,
    severity: hit.rule.severity,
    metric: hit.rule.metric,
    operator: hit.rule.operator,
    threshold: hit.rule.threshold,
    value: hit.value,
    ...(hit.connectionId ? { connectionId: hit.connectionId } : {}),
    ...(hit.connectionName ? { connectionName: hit.connectionName } : {}),
    taskId: context.taskId,
    taskName: context.taskName,
    runId: context.runId,
    templateId: context.templateId,
    templateName: context.templateName,
    message: buildAlertMessage(hit, context),
    createdAt,
    read: false
  }
}
