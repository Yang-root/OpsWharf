import type { Environment } from './connections'

/** INF-01：Linux 服务状态查询与审批后动作。 */
export type ServiceBackend = 'systemd' | 'process'
export type ServiceAction = 'start' | 'stop' | 'restart' | 'reload'
export type ServiceState = 'active' | 'inactive' | 'failed' | 'unknown'

export interface ServiceStatusInput {
  connectionId: string
  unit: string
  backend?: ServiceBackend
  pattern?: string
  port?: number
}

export interface ServiceProcessInfo {
  pid: number
  user: string
  command: string
}

export interface ServiceStatus {
  connectionId: string
  unit: string
  backend: ServiceBackend
  state: ServiceState
  subState: string
  loadState: string
  unitFileState: string
  mainPid: number | null
  ports: number[]
  processes: ServiceProcessInfo[]
  detail: string
  checkedAt: string
}

export interface ServiceLogsInput {
  connectionId: string
  unit: string
  /** 默认 200，范围 1–2000 */
  lines?: number
  /** 仅允许 /var/log/ 下的文件；为空时读 journal */
  file?: string
}

export interface ServiceLogsResult {
  text: string
  truncated: boolean
  source: 'journal' | 'file'
}

export interface ServiceActionPrepareInput {
  connectionId: string
  unit: string
  action: ServiceAction
}

export interface ServiceActionPreview {
  previewId: string
  expiresAt: string
  connectionId: string
  connectionName: string
  env: Environment
  unit: string
  action: ServiceAction
  currentState: ServiceState
}

export interface ServiceActionExecuteInput {
  previewId: string
  /** Agent 审批请求 id；界面本地执行为空 */
  approvalId?: string
  /** 生产连接必须由界面让用户输入连接名，服务端逐字比对 */
  confirmedName?: string
}

export interface ServiceActionResult {
  ok: boolean
  message: string
  status?: ServiceStatus
}
