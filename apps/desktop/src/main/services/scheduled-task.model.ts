import { Cron } from 'croner'
import type {
  InspectionReport,
  ScheduledRunConnectionResult,
  ScheduledRunStatus,
  ScheduledTaskInput
} from '../../shared/api'

export const CRON_FIELD_COUNT = 5
export const MAX_TASK_NAME_LENGTH = 40
export const MAX_TASK_CONNECTIONS = 10
export const MAX_TASK_RETRIES = 3
export const MAX_TASK_CONCURRENCY = 3

export interface CronPreviewResult {
  valid: boolean
  error?: string
  normalized: string
  nextRuns: string[]
}

export interface NormalizedTaskInput {
  name: string
  templateId: string
  connectionIds: string[]
  cron: string
  enabled: boolean
  maxRetries: number
  concurrency: number
  aiAnalysis: boolean
  catchUp?: boolean
  autoFault: boolean
}

export function normalizeCronExpression(expression: string): string {
  return expression.trim().replace(/\s+/g, ' ')
}

/**
 * 仅接受 5 段 cron（分钟粒度），统一使用系统本地时区。
 * 预览时创建 paused 任务并立即停止，避免留下后台定时器。
 */
export function previewCronExpression(expression: string): CronPreviewResult {
  const normalized = normalizeCronExpression(expression)
  if (!normalized) {
    return { valid: false, error: 'cron 表达式不能为空', normalized, nextRuns: [] }
  }

  const fields = normalized.split(' ')
  if (fields.length !== CRON_FIELD_COUNT) {
    return {
      valid: false,
      error: `cron 需要 ${CRON_FIELD_COUNT} 段：分 时 日 月 周`,
      normalized,
      nextRuns: []
    }
  }

  let job: Cron | null = null
  try {
    job = new Cron(normalized, { paused: true })
    const nextRuns = job.nextRuns(3).map((date) => date.toISOString())
    if (nextRuns.length === 0) {
      return { valid: false, error: '表达式不会再次触发', normalized, nextRuns: [] }
    }
    return { valid: true, normalized, nextRuns }
  } catch (error) {
    return {
      valid: false,
      error: error instanceof Error ? error.message : 'cron 表达式无效',
      normalized,
      nextRuns: []
    }
  } finally {
    job?.stop()
  }
}

function ensureInteger(value: number, min: number, max: number, label: string): number {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${label}需为 ${min}–${max} 的整数`)
  }
  return value
}

/** 校验任务入参并归一化；连接存在性与类型由服务层基于连接配置再校验。 */
export function normalizeTaskInput(input: ScheduledTaskInput): NormalizedTaskInput {
  const name = input.name.trim()
  if (!name) throw new Error('任务名称不能为空')
  if (name.length > MAX_TASK_NAME_LENGTH) {
    throw new Error(`任务名称最多 ${MAX_TASK_NAME_LENGTH} 个字符`)
  }

  const templateId = input.templateId.trim()
  if (!templateId) throw new Error('请选择巡检模板')

  const connectionIds = [...new Set(input.connectionIds.filter(Boolean))]
  if (connectionIds.length === 0) throw new Error('请选择至少一个连接')
  if (connectionIds.length > MAX_TASK_CONNECTIONS) {
    throw new Error(`单个任务最多 ${MAX_TASK_CONNECTIONS} 个连接`)
  }

  const cron = previewCronExpression(input.cron)
  if (!cron.valid) throw new Error(cron.error ?? 'cron 表达式无效')

  return {
    name,
    templateId,
    connectionIds,
    cron: cron.normalized,
    enabled: input.enabled,
    maxRetries: ensureInteger(input.maxRetries, 0, MAX_TASK_RETRIES, '失败重试次数'),
    concurrency: ensureInteger(input.concurrency, 1, MAX_TASK_CONCURRENCY, '并发上限'),
    aiAnalysis: input.aiAnalysis === true,
    catchUp: input.catchUp === true,
    autoFault: input.autoFault === true
  }
}

export function deriveRunStatus(report: InspectionReport): ScheduledRunStatus {
  if (report.failureCount === 0) return 'success'
  if (report.successCount === 0) return 'failed'
  return 'partial'
}

export function toRunConnectionResults(report: InspectionReport): ScheduledRunConnectionResult[] {
  return report.items.map((item) => ({
    ...(item.hostSample ? { hostSample: item.hostSample } : {}),
    ...(item.containerSample ? { containerSample: item.containerSample } : {}),
    connectionId: item.connectionId,
    name: item.name,
    ok: item.ok,
    durationMs: item.durationMs,
    ...(item.error ? { error: item.error } : {})
  }))
}

/** 历史记录裁剪：保留最新的 `limit` 条，不修改入参。 */
export function trimRunHistory<T>(runs: T[], limit: number): T[] {
  if (limit <= 0) return []
  return runs.slice(0, limit)
}
