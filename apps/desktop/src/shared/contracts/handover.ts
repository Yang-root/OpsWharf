import type { FaultSeverity } from './faults'

/** OPS-01：日常巡检与交接班报告（只读聚合）。 */
export type HandoverSourceId = 'inspection' | 'fault' | 'alert' | 'release'

export type HandoverSourceStatus = 'ok' | 'empty' | 'failed'

export interface HandoverSourceSummary {
  id: HandoverSourceId
  label: string
  status: HandoverSourceStatus
  detail: string
  collectedAt: string
  /** status=failed 时的错误摘要 */
  error?: string
}

export type HandoverItemKind =
  | 'inspection-failure'
  | 'inspection-anomaly'
  | 'fault-event'
  | 'alert'
  | 'release'

export type HandoverItemState = 'new' | 'ongoing' | 'resolved'

export interface HandoverItem {
  /** 跨周期稳定键，用于判断新增 / 持续 */
  id: string
  kind: HandoverItemKind
  state: HandoverItemState
  severity: FaultSeverity
  title: string
  detail: string
  source: HandoverSourceId
  /** 证据摘要：来源、记录 ID、采集时间 */
  evidence: string
  occurredAt: string
  /** 上一周期首次出现时间；仅持续项存在 */
  previousOccurredAt?: string
  connectionId?: string
  connectionName?: string
  eventId?: string
}

export interface HandoverPendingItem {
  id: string
  severity: FaultSeverity
  title: string
  detail: string
  source: HandoverSourceId
  connectionId?: string
  connectionName?: string
  /** 事项已持续分钟数；无明确起点时为空 */
  ageMinutes?: number
}

export interface HandoverInspectionStats {
  runs: number
  failedRuns: number
  connectionFailures: number
  anomalies: number
  previousRuns: number
  previousFailedRuns: number
  previousConnectionFailures: number
  previousAnomalies: number
}

export interface HandoverFaultStats {
  added: number
  recovered: number
  open: number
  previousAdded: number
}

export interface HandoverAlertStats {
  added: number
  unread: number
  previousAdded: number
}

export interface HandoverReleaseStats {
  total: number
  failed: number
  observationFailed: number
  previousTotal: number
}

export interface HandoverStats {
  inspection: HandoverInspectionStats
  faults: HandoverFaultStats
  alerts: HandoverAlertStats
  releases: HandoverReleaseStats
}

export interface HandoverCoverage {
  totalConnections: number
  inspectedConnections: number
  /** 本周期未被任何定时巡检尝试的连接名称，最多 20 个 */
  uncovered: string[]
}

export type HandoverOverall = 'normal' | 'attention' | 'critical' | 'incomplete'

export interface HandoverReport {
  graphEvidence?: {clusterId:string; nodeId?:string; observedAt:number; summary:string}
  generatedAt: string
  periodHours: number
  periodStart: string
  periodEnd: string
  previousStart: string
  previousEnd: string
  overall: HandoverOverall
  headline: string
  sources: HandoverSourceSummary[]
  stats: HandoverStats
  coverage: HandoverCoverage
  newItems: HandoverItem[]
  ongoingItems: HandoverItem[]
  resolvedItems: HandoverItem[]
  pendingItems: HandoverPendingItem[]
}

export interface HandoverGenerateInput {
  /** 周期小时数，1–168，默认 24 */
  periodHours?: number
}

export type HandoverExportFormat = 'json' | 'markdown'

export interface HandoverExportInput {
  defaultName: string
  format: HandoverExportFormat
  report: HandoverReport
}

export interface HandoverExportResult {
  saved: boolean
  path?: string
}

export interface HandoverNote {
  id:string
  connectionId:string
  content:string
  dueAt?:string
  evidenceRef?:string
  revision:string
  updatedAt:string
  confirmedAt?:string
}
