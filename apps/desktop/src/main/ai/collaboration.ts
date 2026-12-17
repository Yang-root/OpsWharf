import type { AiWorkspaceAction } from '../../shared/api'
import { runDiagnosis } from '../services/diagnosis.service'
import { runQuery } from '../services/query.service'
import { getOverview } from '../services/redis.service'
import { listScheduledRuns } from '../models/scheduled-task.repository'
import { readConnectionMetrics } from '../services/ssh.service'
import { summarizeAuditArgs, type AiAuditEntry } from './audit'
import {
  executeCollaboration,
  type CollaborationSummary,
  type CollaborationTaskInput
} from './collaboration.model'
import { selectRunHistory } from './history-context'
import { maskSensitive } from './mask'
import type { MemoryUseInput } from './memory.model'
import { assertInScope } from './scope'

const MAX_ERROR_CHARS = 200
const MAX_SUMMARY_CHARS = 160

export interface CollaborationRuntime {
  scope: () => ReadonlySet<string> | null
  audit: (entry: AiAuditEntry) => void | Promise<void>
  publishWorkspace?: (action: AiWorkspaceAction) => void
  remember?: (input: MemoryUseInput) => void
}

function clip(value: string, max: number): string {
  const text = value.trim()
  return text.length > max ? `${text.slice(0, max)}…` : text
}

function errorText(cause: unknown): string {
  const message = cause instanceof Error ? cause.message : String(cause)
  return clip(maskSensitive(message), MAX_ERROR_CHARS)
}

function firstLine(value: string): string {
  const line = value
    .split('\n')
    .map((item) => item.trim())
    .find(Boolean)
  return clip(line ?? '诊断完成', MAX_SUMMARY_CHARS)
}

function taskArgs(task: CollaborationTaskInput): Record<string, unknown> {
  return {
    id: task.id,
    kind: task.kind,
    ...(task.connectionId ? { connectionId: task.connectionId } : {}),
    ...(task.sql ? { sql: task.sql } : {}),
    ...(task.playbookId ? { playbookId: task.playbookId } : {}),
    ...(task.sshConnectionId ? { sshConnectionId: task.sshConnectionId } : {}),
    ...(task.limit ? { limit: task.limit } : {})
  }
}

function rememberTask(
  runtime: CollaborationRuntime,
  task: CollaborationTaskInput,
  summary: string
): void {
  if (!runtime.remember) return
  const ids = new Set<string>()
  if (task.connectionId) ids.add(task.connectionId)
  if (task.sshConnectionId) ids.add(task.sshConnectionId)
  for (const connectionId of ids) {
    try {
      runtime.remember({
        connectionId,
        tool: `collab:${task.kind}`,
        ...(task.sql ? { sql: task.sql } : {}),
        summary
      })
    } catch {
      // 记忆失败不影响协作结果
    }
  }
}

async function dispatch(
  task: CollaborationTaskInput,
  runtime: CollaborationRuntime
): Promise<string> {
  if (task.kind === 'sql_query') {
    const connectionId = task.connectionId as string
    const result = await runQuery({ connectionId, sql: task.sql as string })
    runtime.publishWorkspace?.({
      kind: 'sql_result',
      connectionId,
      sql: task.sql as string,
      result
    })
    return `返回 ${result.rowCount} 行，耗时 ${result.durationMs}ms`
  }

  if (task.kind === 'redis_overview') {
    const connectionId = task.connectionId as string
    const overview = await getOverview({ connectionId })
    runtime.publishWorkspace?.({ kind: 'open', connectionId, workspace: 'redis' })
    return `Redis ${overview.version}，${overview.totalDatabases} 个库`
  }

  if (task.kind === 'ssh_metrics') {
    const connectionId = task.connectionId as string
    const metrics = await readConnectionMetrics(connectionId)
    runtime.publishWorkspace?.({ kind: 'open', connectionId, workspace: 'ssh' })
    const memoryPercent =
      metrics.memoryUsed !== null && metrics.memoryTotal
        ? Math.round((metrics.memoryUsed / metrics.memoryTotal) * 100)
        : null
    return `负载 ${metrics.load1 ?? '—'}，内存 ${memoryPercent ?? '—'}%`
  }

  if (task.kind === 'diagnosis') {
    const report = await runDiagnosis({
      playbookId: task.playbookId as string,
      sqlConnectionId: task.connectionId,
      ...(task.sshConnectionId ? { sshConnectionId: task.sshConnectionId } : {})
    })
    runtime.publishWorkspace?.({ kind: 'diagnosis', report })
    return firstLine(report.conclusion)
  }

  // task_history：只回摘要，不推送工作区
  const runs = await listScheduledRuns({ limit: 50 })
  const history = selectRunHistory(runs, runtime.scope(), {
    ...(task.connectionId ? { connectionId: task.connectionId } : {}),
    limit: task.limit ?? 5
  })
  if (history.entries.length === 0) return '没有符合条件的运行记录'
  const failed = history.entries.filter(
    (entry) => entry.status === 'failed' || entry.status === 'partial'
  ).length
  return `${history.entries.length} 条运行，失败或部分失败 ${failed} 条`
}

/**
 * 执行协作任务：逐任务校验作用域并审计。
 * 子任务失败只影响自身；完整结果由适配器推送工作区，摘要回给模型。
 */
export async function runCollaborationTasks(
  tasks: readonly CollaborationTaskInput[],
  runtime: CollaborationRuntime
): Promise<CollaborationSummary> {
  return executeCollaboration(tasks, async (task) => {
    const started = Date.now()
    const base = {
      at: new Date().toISOString(),
      source: 'agent' as const,
      tool: `collab:${task.kind}`,
      connectionId: task.connectionId,
      args: summarizeAuditArgs(taskArgs(task))
    }

    try {
      if (task.connectionId) assertInScope(runtime.scope(), task.connectionId)
      if (task.sshConnectionId) assertInScope(runtime.scope(), task.sshConnectionId)
      const summary = await dispatch(task, runtime)
      void runtime.audit({
        ...base,
        status: 'ok',
        durationMs: Date.now() - started,
        approval: 'not_required'
      })
      rememberTask(runtime, task, summary)
      return { summary }
    } catch (cause) {
      void runtime.audit({
        ...base,
        status: 'error',
        durationMs: Date.now() - started,
        error: errorText(cause),
        approval: 'not_required'
      })
      throw cause
    }
  })
}
