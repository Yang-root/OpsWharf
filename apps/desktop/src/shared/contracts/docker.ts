import type { Environment } from './connections'

/* ----------------------------- 045 Docker Compose 受控部署 ----------------------------- */

export type DockerContainerAction = 'start' | 'stop' | 'restart'
export type DockerHealthState = 'healthy' | 'unhealthy' | 'starting' | 'none'

export interface DockerContainerInfo {
  id: string
  name: string
  image: string
  state: 'running' | 'exited' | 'paused' | 'restarting' | 'created' | 'dead'
  status: string
  ports: string
  project: string
  service: string
  health: DockerHealthState
  createdAt: string
}

export interface DockerComposeService {
  name: string
  image: string
  state: string
  health: DockerHealthState
}

export interface DockerComposeProject {
  name: string
  status: string
  services: DockerComposeService[]
}

export interface DockerOverview {
  version: string
  containers: DockerContainerInfo[]
  projects: DockerComposeProject[]
  /** 非致命降级提示（例如 Compose 版本不支持 JSON 输出，项目按容器标签推断） */
  warnings?: string[]
}

export interface DockerOverviewInput {
  connectionId: string
}

export interface DockerLogsInput {
  connectionId: string
  containerId: string
  /** 日志行数，默认 500，范围 1–2000 */
  tail?: number
}

export interface DockerLogsResult {
  text: string
  truncated: boolean
}

export interface DockerActionPrepareInput {
  connectionId: string
  containerId: string
  action: DockerContainerAction
}

export interface DockerActionPreview {
  previewId: string
  expiresAt: string
  connectionId: string
  connectionName: string
  env: Environment
  containerId: string
  containerName: string
  action: DockerContainerAction
}

export interface DockerActionExecuteInput {
  previewId: string
  /** Agent 审批请求 id；界面本地执行为空 */
  approvalId?: string
  /** 生产连接必须由界面让用户输入连接名，服务端逐字比对 */
  confirmedName?: string
}

export interface DockerActionExecuteResult {
  ok: boolean
  message: string
}
