import type { InspectionReport } from '../../shared/api'
import { deriveRunStatus } from './scheduled-task.model'

export const RETRY_DELAY_MS = 2000

export function failedConnectionIds(report: InspectionReport): string[] {
  return report.items.filter((item) => !item.ok).map((item) => item.connectionId)
}

/** 重试结果按连接 ID 覆盖首次结果，保持原连接顺序。 */
export function mergeInspectionReport(
  base: InspectionReport,
  retry: InspectionReport,
  durationMs: number
): InspectionReport {
  const retried = new Map(retry.items.map((item) => [item.connectionId, item]))
  const items = base.items.map((item) => retried.get(item.connectionId) ?? item)
  const successCount = items.filter((item) => item.ok).length
  return {
    ...base,
    durationMs,
    successCount,
    failureCount: items.length - successCount,
    items
  }
}

export interface RunWithRetryDeps {
  execute: (templateId: string, connectionIds: string[]) => Promise<InspectionReport>
  sleep?: (ms: number) => Promise<void>
}

export interface RunWithRetryResult {
  report: InspectionReport
  attempts: number
  status: ReturnType<typeof deriveRunStatus>
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

/**
 * 批量巡检 + 仅失败连接重试。
 * 批次级错误（模板不存在、连接被删除等）直接抛出，由调用方记为失败。
 */
export async function runInspectionWithRetry(
  templateId: string,
  connectionIds: string[],
  maxRetries: number,
  deps: RunWithRetryDeps,
  retryDelayMs = RETRY_DELAY_MS
): Promise<RunWithRetryResult> {
  const started = Date.now()
  const sleep = deps.sleep ?? defaultSleep

  let report = await deps.execute(templateId, connectionIds)
  let attempts = 1

  while (attempts <= maxRetries) {
    const failed = failedConnectionIds(report)
    if (failed.length === 0) break

    if (retryDelayMs > 0) await sleep(retryDelayMs)
    const retry = await deps.execute(templateId, failed)
    report = mergeInspectionReport(report, retry, Date.now() - started)
    attempts += 1
  }

  const finalReport = { ...report, durationMs: Date.now() - started }
  return { report: finalReport, attempts, status: deriveRunStatus(finalReport) }
}
