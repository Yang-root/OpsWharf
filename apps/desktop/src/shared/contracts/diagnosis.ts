import type { ConnectionType } from './connections'
import type { QueryCell } from './database'
import type { SshMetrics } from './ssh'

/** 诊断剧本：固定只读步骤，渲染层只能选择剧本与连接。 */
export type DiagnosisRequirement = 'ssh' | 'sql'

export interface DiagnosisPlaybookSummary {
  id: string
  name: string
  description: string
  /** 必选连接类型 */
  requires: DiagnosisRequirement[]
}

export interface DiagnosisRunInput {
  /** 仅供 host-group 剧本使用。 */
  sshConnectionIds?: string[]
  playbookId: string
  sshConnectionId?: string
  sqlConnectionId?: string
}

export type DiagnosisStepKind = 'ssh-metrics' | 'ssh-log' | 'sql'
export type DiagnosisStepStatus = 'ok' | 'warn' | 'error' | 'skipped'
export type DiagnosisLogSource = 'system' | 'auth'

export interface DiagnosisQueryEvidence {
  kind: 'query'
  columns: string[]
  rows: QueryCell[][]
  rowCount: number
  truncated: boolean
}

export interface DiagnosisMetricsEvidence {
  kind: 'metrics'
  metrics: SshMetrics
}

export interface DiagnosisLogEvidence {
  kind: 'log'
  source: DiagnosisLogSource
  lines: string[]
  matched: string[]
  totalLines: number
  truncated: boolean
}

export type DiagnosisEvidence =
  | DiagnosisQueryEvidence
  | DiagnosisMetricsEvidence
  | DiagnosisLogEvidence

export interface DiagnosisStep {
  id: string
  title: string
  kind: DiagnosisStepKind
  connectionId: string | null
  connectionName: string
  status: DiagnosisStepStatus
  durationMs: number
  summary: string
  error?: string
  /** 供结论规则使用的数值信号；缺失表示该步骤未取到 */
  signals?: Record<string, number>
  evidence?: DiagnosisEvidence
}

export type DiagnosisSeverity = 'info' | 'warning' | 'critical'

export interface DiagnosisFinding {
  id: string
  severity: DiagnosisSeverity
  title: string
  detail: string
  evidenceStepIds: string[]
}

export interface DiagnosisTarget {
  connectionId: string
  name: string
  type: ConnectionType
  host: string
  port: number
}

export interface DiagnosisReport {
  id: string
  playbookId: string
  playbookName: string
  startedAt: string
  durationMs: number
  targets: DiagnosisTarget[]
  steps: DiagnosisStep[]
  findings: DiagnosisFinding[]
  conclusion: string
  /** AI 解读与 Agent 工具允许访问的连接 */
  scopeConnectionIds: string[]
}
