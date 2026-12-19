/** BASE-08：版本化处理手册与工具注册表。 */
export type RunbookToolId =
  | 'service.status'
  | 'service.logs'
  | 'service.action'
  | 'ssh.metrics'
  | 'docker.ps'

export type RunbookStepStatus = 'pending' | 'running' | 'succeeded' | 'failed' | 'skipped'

export interface RunbookParameter {
  name: string
  label: string
  type: 'string' | 'number' | 'boolean'
  required: boolean
  default?: string | number | boolean
  description?: string
}

export interface RunbookStep {
  id: string
  title: string
  tool: RunbookToolId
  params: Record<string, unknown>
  timeoutMs?: number
}

export interface RunbookDefinition {
  id: string
  name: string
  version: number
  description: string
  parameters: RunbookParameter[]
  steps: RunbookStep[]
  verification?: RunbookStep[]
  recovery?: RunbookStep[]
  builtin: boolean
  createdAt: string
  updatedAt: string
}

export interface RunbookInput {
  id?: string
  name: string
  description: string
  parameters: RunbookParameter[]
  steps: RunbookStep[]
  verification?: RunbookStep[]
  recovery?: RunbookStep[]
}

export interface RunbookRunInput {
  expectedUpdatedAt?: string
  version?: number
  runbookId: string
  connectionId: string
  values: Record<string, string | number | boolean>
  /** 界面确认包含写步骤后置为 true；Agent 由审批链路另行控制 */
  approvedWrite?: boolean
  /** 生产连接写步骤需逐字输入连接名 */
  confirmedName?: string
}

export interface RunbookStepResult {
  phase?: 'execute' | 'verify'
  action?: string
  uncertain?: boolean
  stepId: string
  title: string
  tool: RunbookToolId
  status: RunbookStepStatus
  summary?: string
  error?: string
  durationMs?: number
}

export interface RunbookRunSummary {
  plannedSteps?: number
  targetRevision?: string
  approvalSource?: 'ui' | 'agent' | 'none'
  review?: { outcome: 'confirmed' | 'not-applied'; at: string }
  id: string
  runbookId: string
  runbookName: string
  runbookVersion: number
  connectionId: string
  connectionName: string
  status: 'running' | 'succeeded' | 'failed' | 'cancelled' | 'needs-review' | 'interrupted'
  steps: RunbookStepResult[]
  startedAt: string
  finishedAt?: string
}

export interface RunbookRunDetail extends RunbookRunSummary {
  values: Record<string, string | number | boolean>
}
