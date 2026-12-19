import type { Environment } from './connections'
import type { ReleaseStatus } from './releases'
import type { FaultEventStatus, FaultSeverity } from './faults'

/** 告警阈值规则：只基于巡检结果判定，不执行任何语句。 */
export type AlertMetric =
  | 'runFailureCount'
  | 'rowCount'
  | 'memoryPercent'
  | 'diskPercent'
  | 'load1'
  | 'loadPerCpu'

export type AlertOperator = 'gt' | 'gte' | 'lt' | 'lte'
export type AlertSeverity = 'warning' | 'critical'

export interface AlertRuleInput {
  id?: string
  name: string
  /** 绑定的内置巡检模板 */
  templateId: string
  /** 空数组表示该模板下全部连接 */
  connectionIds: string[]
  metric: AlertMetric
  operator: AlertOperator
  threshold: number
  /** 同一规则同一目标的冷却分钟，0 表示不冷却 */
  cooldownMinutes: number
  severity: AlertSeverity
  enabled: boolean
}

export interface AlertRule extends Omit<AlertRuleInput, 'id'> {
  id: string
  templateName: string
  createdAt: string
  updatedAt: string
}

export interface AlertNotification {
  id: string
  ruleId: string
  ruleName: string
  severity: AlertSeverity
  metric: AlertMetric
  operator: AlertOperator
  threshold: number
  /** 触发时的实际值 */
  value: number
  connectionId?: string
  connectionName?: string
  taskId?: string
  taskName?: string
  runId?: string
  templateId: string
  templateName: string
  message: string
  createdAt: string
  read: boolean
}

export interface NotificationList {
  items: AlertNotification[]
  unreadCount: number
}

export interface NotificationQueryInput {
  limit?: number
}

export interface AlertRuleToggleInput {
  id: string
  enabled: boolean
}

export interface AlertsChangeEvent {
  type: 'rules' | 'notifications'
}

/** OPS-02：告警关联分析。只读聚合，不修改或删除原始通知。 */
export type AlertCorrelationPriority = 'P0' | 'P1' | 'P2' | 'P3'

export interface AlertCorrelationQueryInput {
  /** 回看小时数，1–168，默认 24 */
  lookbackHours?: number
  /** 同一规则同一目标的聚合窗口（分钟），5–240，默认 30 */
  windowMinutes?: number
}

/** 事件内保留的原始告警；降噪只做视图聚合，不删改通知本身。 */
export interface AlertCorrelatedNotification {
  id: string
  createdAt: string
  value: number
  message: string
  read: boolean
}

export interface AlertCorrelationFaultLink {
  id: string
  title: string
  status: FaultEventStatus
  severity: FaultSeverity
  connectionId: string
  connectionName: string
  createdAt: string
  updatedAt: string
}

export interface AlertCorrelationReleaseLink {
  id: string
  applicationName: string
  imageTag: string
  env: Environment
  status: ReleaseStatus
  startedAt: string
  finishedAt: string | null
  message: string
  /** 发布失败或发布后观察未通过 */
  failed: boolean
}

export interface AlertCorrelationEvent {
  /** 稳定键，按规则、目标与首条通知生成 */
  id: string
  ruleId: string
  ruleName: string
  severity: AlertSeverity
  priority: AlertCorrelationPriority
  metric: AlertMetric
  operator: AlertOperator
  threshold: number
  connectionId?: string
  connectionName?: string
  taskName?: string
  templateName: string
  /** 代表消息：取最新一条通知 */
  message: string
  /** 聚合的原始通知条数 */
  count: number
  firstAt: string
  lastAt: string
  notifications: AlertCorrelatedNotification[]
  /** 同连接、时间重叠或未结束的故障事件（最多 5 个） */
  faults: AlertCorrelationFaultLink[]
  /** 同连接、告警前 2 小时至最后一条通知之间的发布（最多 5 条） */
  releases: AlertCorrelationReleaseLink[]
  /** 影响范围说明 */
  impact: string
  /** 无重复且无关联：必须单独展示 */
  independent: boolean
  notes: string[]
}

export type AlertCorrelationSourceId = 'notifications' | 'fault' | 'release'

export interface AlertCorrelationSource {
  id: AlertCorrelationSourceId
  label: string
  status: 'ok' | 'empty' | 'failed'
  detail: string
  error?: string
}

export interface AlertCorrelationStats {
  /** 回看窗口内的原始通知数 */
  notifications: number
  /** 聚合后的事件数 */
  events: number
  /** 被合并掉的通知数（notifications - events） */
  deduped: number
  independent: number
  correlated: number
  critical: number
  /** P0 级事件数 */
  p0: number
  /** 关联到的未结束故障数（去重） */
  activeFaults: number
  /** 关联到的失败发布数（去重） */
  failedReleases: number
}

export interface AlertCorrelationReport {
  generatedAt: string
  lookbackHours: number
  windowMinutes: number
  headline: string
  sources: AlertCorrelationSource[]
  events: AlertCorrelationEvent[]
  stats: AlertCorrelationStats
  /** 事件数超过上限时为 true；原始通知不裁剪 */
  truncated: boolean
}
