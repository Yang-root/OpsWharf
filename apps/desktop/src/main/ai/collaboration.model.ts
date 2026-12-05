import { maskSensitive } from './mask'

/** 协作子任务白名单：全部只读，不包含写工具与递归协作。 */
export const COLLABORATION_KINDS = [
  'sql_query',
  'redis_overview',
  'ssh_metrics',
  'diagnosis',
  'task_history'
] as const

export type CollaborationKind = (typeof COLLABORATION_KINDS)[number]

export const MAX_COLLABORATION_TASKS = 4
export const COLLABORATION_CONCURRENCY = 2
export const COLLABORATION_TASK_TIMEOUT_MS = 30_000
const MAX_SUMMARY_CHARS = 200
const MAX_ERROR_CHARS = 200

export interface CollaborationTaskInput {
  id: string
  kind: CollaborationKind
  connectionId?: string
  sql?: string
  playbookId?: string
  sshConnectionId?: string
  limit?: number
}

export interface CollaborationTaskResult {
  id: string
  kind: CollaborationKind
  ok: boolean
  durationMs: number
  summary: string
  error?: string
}

export interface CollaborationSummary {
  tasks: CollaborationTaskResult[]
  succeeded: number
  failed: number
}

export interface CollaborationOutcome {
  /** 一行摘要，回给模型的全部内容；完整结果由执行器推送工作区 */
  summary: string
}

export type CollaborationExecutor = (
  task: CollaborationTaskInput
) => Promise<CollaborationOutcome>

export type NormalizeCollaborationResult =
  | { ok: true; tasks: CollaborationTaskInput[] }
  | { ok: false; error: string }

const ID_PATTERN = /^[A-Za-z0-9_-]{1,32}$/
const KIND_SET = new Set<string>(COLLABORATION_KINDS)

function readString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function normalizeLimit(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 5
  return Math.max(1, Math.min(20, Math.trunc(value)))
}

function normalizeTask(value: unknown, index: number): CollaborationTaskInput | string {
  if (!value || typeof value !== 'object') return `第 ${index + 1} 个任务不是对象`
  const data = value as Record<string, unknown>
  const id = readString(data.id)
  if (!id || !ID_PATTERN.test(id)) {
    return `第 ${index + 1} 个任务的 id 需为 1–32 位字母、数字、- 或 _`
  }
  const kind = readString(data.kind)
  if (!kind || !KIND_SET.has(kind)) {
    return `任务 ${id} 的 kind 不在白名单内`
  }

  const connectionId = readString(data.connectionId)
  if (kind !== 'task_history' && !connectionId) {
    return `任务 ${id} 缺少 connectionId`
  }

  if (kind === 'sql_query') {
    const sql = readString(data.sql)
    if (!sql) return `任务 ${id} 缺少 sql`
    return { id, kind: 'sql_query', connectionId: connectionId as string, sql }
  }

  if (kind === 'diagnosis') {
    const playbookId = readString(data.playbookId)
    if (!playbookId) return `任务 ${id} 缺少 playbookId`
    const sshConnectionId = readString(data.sshConnectionId)
    return {
      id,
      kind: 'diagnosis',
      connectionId: connectionId as string,
      playbookId,
      ...(sshConnectionId ? { sshConnectionId } : {})
    }
  }

  if (kind === 'task_history') {
    return {
      id,
      kind: 'task_history',
      ...(connectionId ? { connectionId } : {}),
      limit: normalizeLimit(data.limit)
    }
  }

  return { id, kind: kind as CollaborationKind, connectionId: connectionId as string }
}

/** 校验并规范化模型提交的任务清单；错误信息直接回给模型修正。 */
export function normalizeCollaborationTasks(value: unknown): NormalizeCollaborationResult {
  if (!Array.isArray(value)) return { ok: false, error: 'tasks 必须是数组' }
  if (value.length === 0) return { ok: false, error: '至少提交 1 个只读任务' }
  if (value.length > MAX_COLLABORATION_TASKS) {
    return { ok: false, error: `一次最多提交 ${MAX_COLLABORATION_TASKS} 个任务` }
  }

  const tasks: CollaborationTaskInput[] = []
  const ids = new Set<string>()
  for (let index = 0; index < value.length; index += 1) {
    const normalized = normalizeTask(value[index], index)
    if (typeof normalized === 'string') return { ok: false, error: normalized }
    if (ids.has(normalized.id)) return { ok: false, error: `任务 id 重复：${normalized.id}` }
    ids.add(normalized.id)
    tasks.push(normalized)
  }
  return { ok: true, tasks }
}

export function withTimeout<T>(
  value: Promise<T>,
  timeoutMs: number,
  message: string
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    value,
    new Promise<T>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(message)), timeoutMs)
    })
  ]).finally(() => {
    if (timer) clearTimeout(timer)
  })
}

function clip(value: string, max: number): string {
  const text = value.trim()
  return text.length > max ? `${text.slice(0, max)}…` : text
}

function errorText(cause: unknown): string {
  const message = cause instanceof Error ? cause.message : String(cause)
  return clip(maskSensitive(message), MAX_ERROR_CHARS)
}

async function runTask(
  task: CollaborationTaskInput,
  executor: CollaborationExecutor,
  timeoutMs: number,
  now: () => number
): Promise<CollaborationTaskResult> {
  const started = now()
  try {
    const outcome = await withTimeout(
      Promise.resolve().then(() => executor(task)),
      timeoutMs,
      `任务超时（${Math.round(timeoutMs / 1000)} 秒）`
    )
    return {
      id: task.id,
      kind: task.kind,
      ok: true,
      durationMs: now() - started,
      summary: clip(maskSensitive(outcome.summary), MAX_SUMMARY_CHARS)
    }
  } catch (cause) {
    return {
      id: task.id,
      kind: task.kind,
      ok: false,
      durationMs: now() - started,
      summary: '失败',
      error: errorText(cause)
    }
  }
}

/**
 * 并发执行协作任务，最多 concurrency 个同时运行。
 * 单任务超时后继续下一个；4 个任务、并发 2、单任务 30 秒，整体上界 60 秒。
 */
export async function executeCollaboration(
  tasks: readonly CollaborationTaskInput[],
  executor: CollaborationExecutor,
  options: {
    concurrency?: number
    taskTimeoutMs?: number
    now?: () => number
  } = {}
): Promise<CollaborationSummary> {
  const concurrency = Math.max(
    1,
    Math.min(options.concurrency ?? COLLABORATION_CONCURRENCY, tasks.length)
  )
  const timeoutMs = options.taskTimeoutMs ?? COLLABORATION_TASK_TIMEOUT_MS
  const now = options.now ?? Date.now
  const results: CollaborationTaskResult[] = new Array(tasks.length)
  let cursor = 0

  const workers = Array.from({ length: concurrency }, async () => {
    while (true) {
      const index = cursor
      cursor += 1
      if (index >= tasks.length) return
      results[index] = await runTask(tasks[index], executor, timeoutMs, now)
    }
  })
  await Promise.all(workers)

  const succeeded = results.filter((item) => item.ok).length
  return { tasks: results, succeeded, failed: results.length - succeeded }
}
