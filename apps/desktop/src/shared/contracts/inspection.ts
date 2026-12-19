import type { QueryCell } from './database'
import type { SshMetrics } from './ssh'
import type { DockerHealthState } from './docker'

/** 运维巡检：模板固定在主进程，渲染层只能选择模板与连接。 */
export type InspectionType = 'mysql' | 'postgres' | 'redis' | 'ssh'

export interface InspectionTemplateSummary {
  id: string
  type: InspectionType
  name: string
  description: string
  /** 该模板的异常可转为 046 故障事件（首期仅容器健康巡检） */
  supportsFault?: boolean
}

/** 容器健康巡检结果：只读 docker ps 的稳定字段。 */
export interface InspectionContainerHealth {
  id: string
  name: string
  image: string
  state: 'running' | 'exited' | 'paused' | 'restarting' | 'created' | 'dead'
  health: DockerHealthState
  project: string
  service: string
  status: string
}

export interface InspectionRunInput {
  templateId: string
  connectionIds: string[]
}

export interface InspectionQueryData {
  columns: string[]
  rows: QueryCell[][]
  rowCount: number
  truncated: boolean
}

export interface InspectionRedisData {
  columns: string[]
  rows: string[][]
}

export interface InspectionReportItem {
  hostSample?: { source: 'ssh-metrics'; collectedAt: string; targetRevision: string; missing?: string }
  containerSample?: { source: 'docker-ps'; collectedAt: string; targetRevision: string; missing?: string }
  connectionId: string
  name: string
  type: InspectionType
  ok: boolean
  durationMs: number
  error?: string
  query?: InspectionQueryData
  redis?: InspectionRedisData
  metrics?: SshMetrics
  /** 容器健康巡检结果 */
  containers?: InspectionContainerHealth[]
}

export interface InspectionReport {
  templateId: string
  templateName: string
  type: InspectionType
  startedAt: string
  durationMs: number
  successCount: number
  failureCount: number
  items: InspectionReportItem[]
}

export type InspectionExportFormat = 'json' | 'markdown'

export interface InspectionExportInput {
  defaultName: string
  format: InspectionExportFormat
  report: InspectionReport
}

export interface InspectionExportResult {
  saved: boolean
  path?: string
}

/** 巡检异常：确定性识别，不依赖模型。 */
export type InspectionAnomalyKind = 'connection-failed' | 'container-health'
export type InspectionAnomalySeverity = 'info' | 'warning' | 'critical'

export interface InspectionAnomaly {
  id: string
  connectionId: string
  connectionName: string
  kind: InspectionAnomalyKind
  severity: InspectionAnomalySeverity
  title: string
  detail: string
  containerId?: string
  containerName?: string
}
