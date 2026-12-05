import type { AlertMetric, AlertOperator, AlertSeverity, InspectionType } from './api'

export interface AlertMetricMeta {
  label: string
  unit: string
  /** run：整次运行聚合；connection：逐连接取值 */
  scope: 'run' | 'connection'
  types: InspectionType[]
}

/** 指标固定在共享层：主进程判定与渲染层展示使用同一套定义。 */
export const ALERT_METRIC_META: Record<AlertMetric, AlertMetricMeta> = {
  runFailureCount: {
    label: '失败连接数',
    unit: '',
    scope: 'run',
    types: ['mysql', 'postgres', 'redis', 'ssh']
  },
  rowCount: {
    label: '结果行数',
    unit: ' 行',
    scope: 'connection',
    types: ['mysql', 'postgres', 'redis']
  },
  memoryPercent: {
    label: '内存使用率',
    unit: '%',
    scope: 'connection',
    types: ['ssh']
  },
  diskPercent: {
    label: '磁盘使用率',
    unit: '%',
    scope: 'connection',
    types: ['ssh']
  },
  load1: {
    label: '1 分钟负载',
    unit: '',
    scope: 'connection',
    types: ['ssh']
  },
  loadPerCpu: {
    label: '每核负载',
    unit: '',
    scope: 'connection',
    types: ['ssh']
  }
}

/** 指标展示顺序：运行级在前，资源指标在后。 */
export const ALERT_METRIC_ORDER: AlertMetric[] = [
  'runFailureCount',
  'rowCount',
  'memoryPercent',
  'diskPercent',
  'load1',
  'loadPerCpu'
]

export const ALERT_OPERATOR_META: Record<AlertOperator, { label: string; symbol: string }> = {
  gt: { label: '大于', symbol: '>' },
  gte: { label: '大于等于', symbol: '≥' },
  lt: { label: '小于', symbol: '<' },
  lte: { label: '小于等于', symbol: '≤' }
}

export const ALERT_SEVERITY_META: Record<AlertSeverity, { label: string }> = {
  warning: { label: '警告' },
  critical: { label: '严重' }
}

const ALERT_OPERATORS: AlertOperator[] = ['gt', 'gte', 'lt', 'lte']
const ALERT_SEVERITIES: AlertSeverity[] = ['warning', 'critical']

export function isAlertMetric(value: unknown): value is AlertMetric {
  return (
    typeof value === 'string' &&
    Object.prototype.hasOwnProperty.call(ALERT_METRIC_META, value)
  )
}

export function isAlertOperator(value: unknown): value is AlertOperator {
  return ALERT_OPERATORS.includes(value as AlertOperator)
}

export function isAlertSeverity(value: unknown): value is AlertSeverity {
  return ALERT_SEVERITIES.includes(value as AlertSeverity)
}

export function alertMetricsForType(type: InspectionType): AlertMetric[] {
  return ALERT_METRIC_ORDER.filter((metric) => ALERT_METRIC_META[metric].types.includes(type))
}

function trimTrailingZeros(text: string): string {
  if (!text.includes('.')) return text
  return text.replace(/0+$/, '').replace(/\.$/, '')
}

/** 按指标精度格式化数值，不附加单位。 */
export function formatAlertNumber(metric: AlertMetric, value: number): string {
  switch (metric) {
    case 'memoryPercent':
    case 'diskPercent':
      return trimTrailingZeros(value.toFixed(1))
    case 'load1':
    case 'loadPerCpu':
      return trimTrailingZeros(value.toFixed(2))
    default:
      return String(Math.round(value))
  }
}

export function formatAlertValue(metric: AlertMetric, value: number): string {
  return `${formatAlertNumber(metric, value)}${ALERT_METRIC_META[metric].unit}`
}

/** 规则条件的可读文案，如「内存使用率 > 85%」。 */
export function describeAlertCondition(
  metric: AlertMetric,
  operator: AlertOperator,
  threshold: number
): string {
  return `${ALERT_METRIC_META[metric].label} ${ALERT_OPERATOR_META[operator].symbol} ${formatAlertValue(
    metric,
    threshold
  )}`
}
