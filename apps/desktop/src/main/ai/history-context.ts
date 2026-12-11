import type {
  ScheduledAnalysisStatus,
  ScheduledRunRecord,
  ScheduledRunStatus,
  ScheduledRunTrigger
} from '../../shared/api'
import { clipText, type RecentRunSummary } from './memory.model'
import { maskSensitive } from './mask'

const MAX_MESSAGE_CHARS = 300
const MAX_ERROR_CHARS = 200
const MAX_ANALYSIS_SUMMARY_CHARS = 400

export interface RunHistoryItem {
  connectionId: string
  name: string
  ok: boolean
  durationMs: number
  error?: string
}

export interface RunHistoryAnalysis {
  status: ScheduledAnalysisStatus
  degraded?: boolean
  /** 有 scope 时不给摘要，避免泄露范围外连接信息 */
  summary?: string
  findings?: Array<{ severity: string; title: string; detail: string }>
  recommendations?: string[]
  anomalyCount?: number
  error?: string
}

export interface RunHistoryEntry {
  id: string
  taskName: string
  templateName: string
  trigger: ScheduledRunTrigger
  status: ScheduledRunStatus
  startedAt: string
  durationMs: number
  successCount: number
  failureCount: number
  message?: string
  items: RunHistoryItem[]
  analysis?: RunHistoryAnalysis
  /** 有 scope 时不给转事件计数 */
  faults?: { created: number; skipped: number; eventIds: number }
}

export interface RunHistoryResult {
  entries: RunHistoryEntry[]
  /** 因 scope 被剔除的连接明细条数 */
  hiddenConnections: number
  /** 因 scope 整条隐藏的运行数 */
  hiddenRuns: number
}

function byStartedDesc(a: ScheduledRunRecord, b: ScheduledRunRecord): number {
  return b.startedAt.localeCompare(a.startedAt)
}

function safeText(value: string | undefined, max: number): string | undefined {
  if (!value) return undefined
  const masked = maskSensitive(value).trim()
  return masked ? clipText(masked, max) : undefined
}

/** 任务名 / 模板名 / 连接名也可能被用户写入敏感信息，统一脱敏。 */
function safeName(value: string): string {
  return clipText(maskSensitive(value).trim() || value, 120)
}

/** 分析结果只在与 scope 无冲突时给出内容；有 scope 时仅保留状态。 */
function historyExtras(
  run: ScheduledRunRecord,
  scope: ReadonlySet<string> | null
): { analysis?: RunHistoryAnalysis; faults?: RunHistoryEntry['faults'] } {
  const analysis = run.analysis
  const extra: { analysis?: RunHistoryAnalysis; faults?: RunHistoryEntry['faults'] } = {}

  if (analysis) {
    if (scope !== null) {
      extra.analysis = { status: analysis.status }
    } else {
      extra.analysis = {
        status: analysis.status,
        ...(analysis.degraded ? { degraded: true } : {}),
        ...(safeText(analysis.summary, MAX_ANALYSIS_SUMMARY_CHARS)
          ? { summary: safeText(analysis.summary, MAX_ANALYSIS_SUMMARY_CHARS) }
          : {}),
        ...(analysis.findings.length > 0
          ? {
              findings: analysis.findings.slice(0, 3).map((item) => ({
                severity: item.severity,
                title: safeName(item.title),
                detail: safeText(item.detail, 160) ?? ''
              }))
            }
          : {}),
        ...(analysis.recommendations.length > 0
          ? {
              recommendations: analysis.recommendations
                .slice(0, 3)
                .map((item) => safeText(item, 160))
                .filter((item): item is string => Boolean(item))
            }
          : {}),
        ...(analysis.anomalies.length > 0 ? { anomalyCount: analysis.anomalies.length } : {}),
        ...(safeText(analysis.error, MAX_ERROR_CHARS)
          ? { error: safeText(analysis.error, MAX_ERROR_CHARS) }
          : {})
      }
    }
  }

  if (run.faults && scope === null) {
    extra.faults = {
      created: run.faults.created,
      skipped: run.faults.skipped,
      eventIds: run.faults.eventIds.length
    }
  }

  return extra
}

/**
 * 按作用域裁剪运行记录。
 * 有 scope 时只返回范围内连接明细，并重算成功 / 失败数，避免泄露范围外数量。
 */
export function selectRunHistory(
  runs: readonly ScheduledRunRecord[],
  scope: ReadonlySet<string> | null,
  filter: { connectionId?: string; limit: number }
): RunHistoryResult {
  const limit = Math.max(1, Math.min(20, Math.trunc(filter.limit) || 5))
  const entries: RunHistoryEntry[] = []
  let hiddenConnections = 0
  let hiddenRuns = 0

  if (filter.connectionId && scope !== null && !scope.has(filter.connectionId)) {
    return { entries: [], hiddenConnections: 0, hiddenRuns: 0 }
  }

  for (const run of [...runs].sort(byStartedDesc)) {
    if (run.items.length === 0) {
      // 没有连接明细时无法判断范围；有 scope 时不返回
      if (scope !== null) {
        hiddenRuns += 1
        continue
      }
      if (filter.connectionId) continue
      entries.push({
        id: run.id,
        taskName: safeName(run.taskName),
        templateName: safeName(run.templateName),
        trigger: run.trigger,
        status: run.status,
        startedAt: run.startedAt,
        durationMs: run.durationMs,
        successCount: 0,
        failureCount: 0,
        ...(safeText(run.message, MAX_MESSAGE_CHARS)
          ? { message: safeText(run.message, MAX_MESSAGE_CHARS) }
          : {}),
        items: [],
        ...historyExtras(run, scope)
      })
      continue
    }

    const visible = run.items.filter(
      (item) => scope === null || scope.has(item.connectionId)
    )
    hiddenConnections += run.items.length - visible.length

    const filtered = filter.connectionId
      ? visible.filter((item) => item.connectionId === filter.connectionId)
      : visible
    if (filtered.length === 0) {
      if (visible.length === 0) hiddenRuns += 1
      continue
    }

    const successCount = filtered.filter((item) => item.ok).length
    entries.push({
      id: run.id,
      taskName: safeName(run.taskName),
      templateName: safeName(run.templateName),
      trigger: run.trigger,
      status: run.status,
      startedAt: run.startedAt,
      durationMs: run.durationMs,
      successCount,
      failureCount: filtered.length - successCount,
      ...(safeText(run.message, MAX_MESSAGE_CHARS)
        ? { message: safeText(run.message, MAX_MESSAGE_CHARS) }
        : {}),
      items: filtered.map((item) => ({
        connectionId: item.connectionId,
        name: safeName(item.name),
        ok: item.ok,
        durationMs: item.durationMs,
        ...(safeText(item.error, MAX_ERROR_CHARS)
          ? { error: safeText(item.error, MAX_ERROR_CHARS) }
          : {})
      })),
      ...historyExtras(run, scope)
    })
    if (entries.length >= limit) break
  }

  return { entries, hiddenConnections, hiddenRuns }
}

/**
 * 为 Copilot 选择当前连接最近一次运行摘要：失败 / 部分失败优先，其次最近成功。
 * 连接不在 scope 内或没有运行记录时返回 null。
 */
export function summarizeRecentRunForConnection(
  runs: readonly ScheduledRunRecord[],
  connectionId: string,
  scope: ReadonlySet<string> | null
): RecentRunSummary | null {
  if (scope !== null && !scope.has(connectionId)) return null
  const matched = [...runs]
    .sort(byStartedDesc)
    .filter((run) => run.items.some((item) => item.connectionId === connectionId))
  if (matched.length === 0) return null

  const run =
    matched.find((item) => item.status === 'failed' || item.status === 'partial') ?? matched[0]
  return {
    taskName: run.taskName,
    status: run.status,
    successCount: run.successCount,
    failureCount: run.failureCount,
    startedAt: run.startedAt
  }
}
