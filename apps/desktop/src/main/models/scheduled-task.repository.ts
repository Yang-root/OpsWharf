import { join } from 'node:path'
import { app } from 'electron'
import type { ScheduledRunConnectionResult, ScheduledRunRecord, ScheduledRunStatus } from '../../shared/api'
import { readJsonFile, writeJsonFile } from './json-file'

export interface StoredScheduledTask {
  id: string
  name: string
  templateId: string
  connectionIds: string[]
  cron: string
  enabled: boolean
  maxRetries: number
  concurrency: number
  createdAt: string
  updatedAt: string
}

interface TaskStoreFile {
  version: number
  tasks: StoredScheduledTask[]
}

interface RunStoreFile {
  version: number
  runs: ScheduledRunRecord[]
}

export const MAX_RUN_HISTORY = 200

const RUN_STATUS: ScheduledRunStatus[] = ['success', 'partial', 'failed', 'skipped']

function tasksPath(): string {
  return join(app.getPath('userData'), 'scheduled-tasks.json')
}

function runsPath(): string {
  return join(app.getPath('userData'), 'scheduled-task-runs.json')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function clampInteger(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) return fallback
  return Math.min(max, Math.max(min, value))
}

function sanitizeTask(value: unknown): StoredScheduledTask | null {
  if (!isRecord(value)) return null

  const id = typeof value.id === 'string' ? value.id.trim() : ''
  const name = typeof value.name === 'string' ? value.name.trim() : ''
  const templateId = typeof value.templateId === 'string' ? value.templateId.trim() : ''
  const cron = typeof value.cron === 'string' ? value.cron.trim() : ''
  const connectionIds = Array.isArray(value.connectionIds)
    ? value.connectionIds.filter((item): item is string => typeof item === 'string' && item.length > 0)
    : []
  if (!id || !name || !templateId || !cron || connectionIds.length === 0) return null

  const now = new Date().toISOString()
  return {
    id,
    name,
    templateId,
    connectionIds: [...new Set(connectionIds)],
    cron,
    enabled: value.enabled === true,
    maxRetries: clampInteger(value.maxRetries, 0, 0, 3),
    concurrency: clampInteger(value.concurrency, 1, 1, 3),
    createdAt: typeof value.createdAt === 'string' ? value.createdAt : now,
    updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : now
  }
}

function sanitizeRunItem(value: unknown): ScheduledRunConnectionResult | null {
  if (!isRecord(value)) return null
  const connectionId = typeof value.connectionId === 'string' ? value.connectionId : ''
  const name = typeof value.name === 'string' ? value.name : ''
  if (!connectionId) return null
  return {
    connectionId,
    name,
    ok: value.ok === true,
    durationMs: typeof value.durationMs === 'number' ? value.durationMs : 0,
    ...(typeof value.error === 'string' ? { error: value.error } : {})
  }
}

function sanitizeRun(value: unknown): ScheduledRunRecord | null {
  if (!isRecord(value)) return null

  const id = typeof value.id === 'string' ? value.id : ''
  const taskId = typeof value.taskId === 'string' ? value.taskId : ''
  const status = RUN_STATUS.includes(value.status as ScheduledRunStatus)
    ? (value.status as ScheduledRunStatus)
    : null
  if (!id || !taskId || !status) return null

  return {
    id,
    taskId,
    taskName: typeof value.taskName === 'string' ? value.taskName : '',
    templateId: typeof value.templateId === 'string' ? value.templateId : '',
    templateName: typeof value.templateName === 'string' ? value.templateName : '',
    trigger: value.trigger === 'manual' ? 'manual' : 'schedule',
    status,
    startedAt: typeof value.startedAt === 'string' ? value.startedAt : '',
    finishedAt: typeof value.finishedAt === 'string' ? value.finishedAt : '',
    durationMs: typeof value.durationMs === 'number' ? value.durationMs : 0,
    attempts: typeof value.attempts === 'number' ? value.attempts : 0,
    successCount: typeof value.successCount === 'number' ? value.successCount : 0,
    failureCount: typeof value.failureCount === 'number' ? value.failureCount : 0,
    ...(typeof value.message === 'string' ? { message: value.message } : {}),
    items: Array.isArray(value.items)
      ? value.items
          .map(sanitizeRunItem)
          .filter((item): item is ScheduledRunConnectionResult => item !== null)
      : []
  }
}

export async function readScheduledTasks(): Promise<StoredScheduledTask[]> {
  const file = await readJsonFile<TaskStoreFile>(tasksPath(), { version: 1, tasks: [] })
  if (!Array.isArray(file.tasks)) return []
  return file.tasks
    .map(sanitizeTask)
    .filter((item): item is StoredScheduledTask => item !== null)
}

export async function writeScheduledTasks(tasks: StoredScheduledTask[]): Promise<void> {
  await writeJsonFile(tasksPath(), { version: 1, tasks })
}

export async function readScheduledRuns(): Promise<ScheduledRunRecord[]> {
  const file = await readJsonFile<RunStoreFile>(runsPath(), { version: 1, runs: [] })
  if (!Array.isArray(file.runs)) return []
  return file.runs
    .map(sanitizeRun)
    .filter((item): item is ScheduledRunRecord => item !== null)
}

export async function writeScheduledRuns(runs: ScheduledRunRecord[]): Promise<void> {
  await writeJsonFile(runsPath(), { version: 1, runs: runs.slice(0, MAX_RUN_HISTORY) })
}

let storeQueue: Promise<unknown> = Promise.resolve()

/** 任务与历史共用一个串行队列，避免并发运行与界面操作互相覆盖。 */
export function withStoreLock<T>(operation: () => Promise<T>): Promise<T> {
  const next = storeQueue.then(operation, operation)
  storeQueue = next.then(
    () => undefined,
    () => undefined
  )
  return next
}
