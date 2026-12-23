import type { Environment } from './connections'

export type DeployStatus = 'running' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted'
export type DeployStepStatus = 'pending' | 'running' | 'succeeded' | 'failed' | 'skipped'
export type DeployHealthStatus = 'skipped' | 'passed' | 'failed'
export type DeployHealthType = 'compose' | 'http'
export type DeployOrigin = 'ui' | 'agent'

export interface DeploymentPlan {
  planId: string
  planHash: string
  kind: 'docker-init' | 'compose'
  connectionId: string
  connectionName: string
  revision: string
  env: Environment
  expiresAt: number
  steps: string[]
  changes: string[]
  rollback: string
  project?: string
  version?: number
}

export interface DeployProbeInput {
  connectionId: string
  ports?: number[]
}

export interface DeployProbeReport {
  connectionId: string
  revision: string
  checkedAt: string
  os: string | null
  version: string | null
  arch: string | null
  kernel: string | null
  cpuCount: number | null
  memoryAvailableKiB: number | null
  homeFreeKiB: number | null
  homeWritable: boolean | null
  root: boolean | null
  dockerInstalled: boolean | null
  daemonVersion: string | null
  composeVersion: string | null
  kubectlInstalled: boolean | null
  selinux: 'Enforcing' | 'Permissive' | 'Disabled' | null
  firewalld: 'active' | 'inactive' | 'failed' | null
  ports: Array<{ port: number; state: 'listening' | 'not_listening' | 'unknown' }>
  blockers: string[]
  warnings: string[]
  summary: string
}

export interface DeployEnvVar {
  key: string
  value: string
}

export interface DeployHealthInput {
  type: DeployHealthType
  /** type=http 时必填，仅允许 http / https */
  url?: string
  /** 观察窗口，默认 60 秒，范围 10 秒–10 分钟 */
  windowMs: number
  /** 轮询间隔，默认 3 秒，范围 1–30 秒 */
  intervalMs: number
}

export interface ComposeDeployInput {
  connectionId: string
  project: string
  composeContent: string
  env: DeployEnvVar[]
  health: DeployHealthInput
  /** 部署超时，默认 5 分钟，范围 30 秒–15 分钟 */
  timeoutMs: number
  /** 按历史版本重新部署时传入，用于记录来源 */
  baseVersion?: number
}

export interface DeployPreview {
  previewId: string
  expiresAt: string
  connectionId: string
  connectionName: string
  env: Environment
  project: string
  version: number
  composeContent: string
  images: string[]
  ports: string[]
  envKeys: string[]
  warnings: string[]
  health: DeployHealthInput
  timeoutMs: number
  contentHash: string
}

export interface DeployStep {
  id: string
  label: string
  status: DeployStepStatus
  startedAt: string | null
  finishedAt: string | null
  detail: string
}

export interface DeploySummary {
  expectedServices?: string[]
  targetRevision?: string
  healthFailureConfirmed?: boolean
  planHash?: string
  rollbackOf?: string
  recovery?: { status: 'rolled_back' | 'manual_takeover'; deployId?: string; reason: string }
  id: string
  connectionId: string
  connectionName: string
  env: Environment
  project: string
  version: number
  contentHash: string
  status: DeployStatus
  healthStatus: DeployHealthStatus
  steps: DeployStep[]
  origin: DeployOrigin
  startedAt: string | null
  finishedAt: string | null
  durationMs: number | null
  approvalId: string | null
}

export interface DeployDetail extends DeploySummary {
  logs: string
}

export interface DeployExecuteInput {
  previewId: string
  /** Agent 审批请求 id；界面本地执行为空 */
  approvalId?: string
  /** 生产连接必须由界面让用户输入连接名，服务端逐字比对 */
  confirmedName?: string
}

export interface DeployExecuteResult {
  deployId: string
}

export interface DeployQueryInput {
  connectionId?: string
  project?: string
  limit?: number
}

/** 读取历史归档的 Compose 版本，用于按版本重新部署。 */
export interface DeployComposeVersionInput {
  connectionId: string
  project: string
  version: number
}

export interface DeployEvent {
  deployId: string
  type: 'output' | 'update'
  chunk?: string
  status?: DeployStatus
  step?: DeployStep
}
