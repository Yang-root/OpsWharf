import type { Environment } from './connections'
import type { DiagnosisStep, DiagnosisFinding } from './diagnosis'

/** 故障事件来源：手动发起 / 部署健康失败 / 健康观察任务。 */
export type FaultEventSource = 'manual' | 'deploy' | 'monitor' | 'inspection'

export type FaultEventStatus =
  | 'open'
  | 'diagnosing'
  | 'waiting-confirm'
  | 'recovering'
  | 'verifying'
  | 'recovered'
  | 'failed'
  | 'stopped'
  | 'interrupted'

export type FaultSeverity = 'info' | 'warning' | 'critical'

export type FaultEvidenceStatus = 'ok' | 'failed' | 'denied' | 'skipped'

export interface FaultEvidenceItem {
  hostCheck?: {
    steps: Pick<DiagnosisStep, 'title' | 'status' | 'summary' | 'error'>[]
    findings: Pick<DiagnosisFinding, 'severity' | 'title'>[]
  }
  logAnalysis?: Pick<import('../insights').LogReport,
    'start' | 'middle' | 'end' | 'current' | 'previous' | 'outside' | 'skippedLines' | 'truncated' | 'context'>
  id: string
  title: string
  source: 'docker' | 'ssh-metrics' | 'ssh-log' | 'deploy' | 'diagnosis'
  status: FaultEvidenceStatus
  collectedAt: string | null
  summary: string
  /** 采集失败原因；status=ok 时为空 */
  error?: string
  /** 结构化片段，统一截断；不保存完整日志 */
  detail?: string
}

export interface FaultFinding {
  id: string
  severity: FaultSeverity
  kind: 'confirmed' | 'suspected' | 'pending'
  title: string
  detail: string
  evidenceIds: string[]
}

export interface FaultTimelineStep {
  id: string
  label: string
  status: 'pending' | 'running' | 'succeeded' | 'failed' | 'skipped'
  startedAt: string | null
  finishedAt: string | null
  detail: string
}

export interface FaultRecoveryPlan {
  action: 'restart'
  containerId: string
  containerName: string
  /** 策略自动执行时为 policyId；手动确认为空 */
  policyId: string | null
  attempt: number
  /** 当日剩余可执行次数 */
  remainingToday: number
  cooldownUntil: string | null
  warnings: string[]
}

export interface FaultRecoveryPreview {
  previewId: string
  expiresAt: string
  connectionId: string
  connectionName: string
  env: Environment
  eventId: string
  plan: FaultRecoveryPlan
  evidenceHash: string
}

export type FaultVerificationResult = 'recovered' | 'not-recovered' | 'uncertain' | 'stopped'

export interface FaultVerification {
  windowMs: number
  intervalMs: number
  attempts: number
  lastProbeAt: string | null
  result: FaultVerificationResult | null
  detail: string
}

export interface FaultEventSummary {
  id: string
  connectionId: string
  connectionName: string
  env: Environment
  source: FaultEventSource
  status: FaultEventStatus
  severity: FaultSeverity
  title: string
  targetContainerId: string
  targetContainerName: string
  project: string
  policyId: string | null
  createdAt: string
  updatedAt: string
}

export interface FaultEventDetail extends FaultEventSummary {
  conclusion: string
  evidence: FaultEvidenceItem[]
  findings: FaultFinding[]
  timeline: FaultTimelineStep[]
  plan: FaultRecoveryPlan | null
  verification: FaultVerification
  approvalId: string | null
  /** 转人工原因与建议 */
  handover: string | null
  /** 是否由策略自动执行 */
  autoRecovered: boolean
}

export interface FaultEventQueryInput {
  /** 工作台需要看全活动事件，limit 只裁剪终态历史。 */
  includeAllActive?: boolean
  targetContainerId?: string
  connectionId?: string
  status?: FaultEventStatus
  limit?: number
}

export interface FaultCreateInput {
  connectionId: string
  containerId: string
  source: FaultEventSource
  note?: string
}

export interface FaultDiagnoseInput {
  eventId: string
  /** 可选：叠加运行 022 的 host-resource 剧本 */
  runDiagnosisPlaybook?: boolean
}

export interface FaultRecoverInput {
  eventId: string
  previewId?: string
  approvalId?: string
  confirmedName?: string
  /** 手动执行时为 true；策略自动执行由主进程内部置为 false */
  requireConfirm: boolean
}

export interface FaultPolicyHealth {
  type: 'compose' | 'http'
  url?: string
  intervalSec: number
  failureThreshold: number
  windowSec: number
  pollSec: number
}

export interface FaultPolicyTarget {
  containerId: string
  containerName: string
}

export interface FaultPolicy {
  id: string
  connectionId: string
  connectionName: string
  env: Environment
  enabled: boolean
  targets: FaultPolicyTarget[]
  health: FaultPolicyHealth
  autoRecover: boolean
  cooldownMin: number
  maxPerDay: number
  /** 生产连接启用自动恢复时的确认时间；不保存连接名文本 */
  prodAutoConfirmedAt: string | null
  lastTriggeredAt: string | null
  usedToday: number
  updatedAt: string
}

export interface FaultPolicyInput {
  id?: string
  connectionId: string
  enabled: boolean
  targets: FaultPolicyTarget[]
  health: FaultPolicyHealth
  autoRecover: boolean
  cooldownMin: number
  maxPerDay: number
  /** 生产环境保存策略时必须提供连接名 */
  confirmedName?: string
}

export interface FaultEventPush {
  eventId: string
  type: 'update'
  event?: FaultEventSummary
}
