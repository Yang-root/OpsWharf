import type { InspectionReportItem, InspectionAnomalySeverity, InspectionAnomaly } from './inspection'

export type ScheduledAnalysisStatus = 'ok' | 'failed' | 'unavailable'

export interface ScheduledAnalysisFinding {
  severity: InspectionAnomalySeverity
  title: string
  detail: string
}

/** 定时任务运行后的 AI 分析结果；失败不改变巡检运行状态。 */
export interface ScheduledAnalysis {
  status: ScheduledAnalysisStatus
  /** 模型摘要；失败时为空字符串 */
  summary: string
  findings: ScheduledAnalysisFinding[]
  recommendations: string[]
  /** 确定性异常，不依赖模型 */
  anomalies: InspectionAnomaly[]
  model: string | null
  durationMs: number
  /** 模型输出无法解析为 JSON 时为 true，此时 summary 为原始文本摘要 */
  degraded?: boolean
  error?: string
}

export interface ScheduledFaultOutcome {
  created: number
  skipped: number
  eventIds: string[]
  error?: string
}

/** 定时任务：复用巡检模板，不接受自定义 SQL 或命令。 */
export interface ScheduledTaskInput {
  id?: string
  name: string
  templateId: string
  connectionIds: string[]
  /** 5 段 cron：分 时 日 月 周 */
  cron: string
  enabled: boolean
  /** 失败连接重试次数，0–3 */
  maxRetries: number
  /** 同一任务允许同时运行的实例数，1–3 */
  concurrency: number
  /** 运行后 AI 分析，默认 false */
  aiAnalysis: boolean
  /** 心跳恢复后合并漏跑的计划，默认关闭 */
  catchUp?: boolean
  /** 异常自动转故障事件，默认 false；仅 supportsFault 模板可用 */
  autoFault: boolean
}

export type ScheduledRunStatus = 'success' | 'partial' | 'failed' | 'skipped'
export type ScheduledRunTrigger = 'schedule' | 'manual' | 'recovery'

export interface ScheduledRunConnectionResult {
  hostSample?: InspectionReportItem['hostSample']
  containerSample?: InspectionReportItem['containerSample']
  connectionId: string
  name: string
  ok: boolean
  durationMs: number
  error?: string
}

export interface ScheduledRunRecord {
  id: string
  taskId: string
  taskName: string
  templateId: string
  templateName: string
  trigger: ScheduledRunTrigger
  status: ScheduledRunStatus
  startedAt: string
  finishedAt: string
  durationMs: number
  /** 实际执行次数（含重试） */
  attempts: number
  successCount: number
  failureCount: number
  /** skipped 的跳过原因或批次级失败原因 */
  message?: string
  items: ScheduledRunConnectionResult[]
  /** 运行后 AI 分析（任务开启时存在） */
  analysis?: ScheduledAnalysis
  /** 异常转故障事件结果（任务开启时存在） */
  faults?: ScheduledFaultOutcome
}

export interface ScheduledTask {
  workspaceOnly?: boolean
  id: string
  name: string
  templateId: string
  templateName: string
  connectionIds: string[]
  cron: string
  enabled: boolean
  maxRetries: number
  concurrency: number
  aiAnalysis: boolean
  catchUp?: boolean
  autoFault: boolean
  createdAt: string
  updatedAt: string
  /** 仅启用任务返回；暂停或表达式无效为 null */
  nextRunAt: string | null
  running: boolean
  lastRun: ScheduledRunRecord | null
}

export interface ScheduledCronPreview {
  valid: boolean
  error?: string
  nextRuns: string[]
}

export interface ScheduledRunQueryInput {
  taskId?: string
  limit?: number
}

export interface ScheduledRunAccepted {
  runId?: string
  accepted: boolean
  message?: string
}

export interface ScheduledTaskToggleInput {
  id: string
  enabled: boolean
}

export interface ScheduledChangeEvent {
  type: 'tasks' | 'runs'
  taskId?: string
}
