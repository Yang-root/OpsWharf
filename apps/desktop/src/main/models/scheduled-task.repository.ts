import { join } from 'node:path'
import { app } from 'electron'
import type {
  InspectionAnomaly,
  InspectionAnomalySeverity,
  ScheduledAnalysis,
  ScheduledAnalysisStatus,
  ScheduledFaultOutcome,
  ScheduledRunConnectionResult,
  ScheduledRunRecord,
  ScheduledRunQueryInput,
  ScheduledRunStatus
} from '../../shared/api'
import { readJsonFile, writeJsonFile } from './json-file'

export interface StoredScheduledTask {
  localRevisions?: Record<string, string>
  id: string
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
  pending?: ScheduledRunRecord[]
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
    ...(value.localRevisions !== undefined ? { localRevisions: Object.fromEntries(connectionIds.map(id =>
      [id, isRecord(value.localRevisions) ? text(value.localRevisions[id], 80) : ''])) } : {}),
    aiAnalysis: value.localRevisions === undefined && value.aiAnalysis === true,
    catchUp: value.localRevisions === undefined && value.catchUp === true,
    autoFault: value.localRevisions === undefined && value.autoFault === true,
    createdAt: typeof value.createdAt === 'string' ? value.createdAt : now,
    updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : now
  }
}

function readSample<S extends 'docker-ps' | 'ssh-metrics'>(sample: unknown, source: S) {
  if (!isRecord(sample) || sample.source !== source ||
    typeof sample.collectedAt !== 'string' || !Number.isFinite(Date.parse(sample.collectedAt)) ||
    typeof sample.targetRevision !== 'string') return undefined
  return {
    source, collectedAt: text(sample.collectedAt, 40),
    targetRevision: text(sample.targetRevision, 80), missing: text(sample.missing, 200) || undefined
  }
}

function sanitizeRunItem(value: unknown): ScheduledRunConnectionResult | null {
  if (!isRecord(value)) return null
  const connectionId = typeof value.connectionId === 'string' ? value.connectionId : ''
  const name = typeof value.name === 'string' ? value.name : ''
  if (!connectionId) return null
  const containerSample = readSample(value.containerSample, 'docker-ps')
  const hostSample = readSample(value.hostSample, 'ssh-metrics')
  return {
    ...(hostSample ? { hostSample } : {}),
    ...(containerSample ? { containerSample } : {}),
    connectionId,
    name,
    ok: value.ok === true,
    durationMs: typeof value.durationMs === 'number' ? value.durationMs : 0,
    ...(typeof value.error === 'string' ? { error: value.error } : {})
  }
}

const ANALYSIS_STATUS: ScheduledAnalysisStatus[] = ['ok', 'failed', 'unavailable']
const ANOMALY_SEVERITY: InspectionAnomalySeverity[] = ['info', 'warning', 'critical']

function text(value: unknown, limit: number): string {
  return typeof value === 'string' ? value.slice(0, limit) : ''
}

function severityOf(value: unknown, fallback: InspectionAnomalySeverity): InspectionAnomalySeverity {
  return ANOMALY_SEVERITY.includes(value as InspectionAnomalySeverity)
    ? (value as InspectionAnomalySeverity)
    : fallback
}

function sanitizeAnomaly(value: unknown): InspectionAnomaly | null {
  if (!isRecord(value)) return null
  const id = text(value.id, 120)
  const connectionId = text(value.connectionId, 64)
  if (!id || !connectionId) return null
  return {
    id,
    connectionId,
    connectionName: text(value.connectionName, 80),
    kind: value.kind === 'container-health' ? 'container-health' : 'connection-failed',
    severity: severityOf(value.severity, 'warning'),
    title: text(value.title, 160),
    detail: text(value.detail, 400),
    ...(typeof value.containerId === 'string' ? { containerId: value.containerId } : {}),
    ...(typeof value.containerName === 'string' ? { containerName: value.containerName } : {})
  }
}

function sanitizeAnalysis(value: unknown): ScheduledAnalysis | undefined {
  if (!isRecord(value)) return undefined
  const status = ANALYSIS_STATUS.includes(value.status as ScheduledAnalysisStatus)
    ? (value.status as ScheduledAnalysisStatus)
    : null
  if (!status) return undefined
  const findings = Array.isArray(value.findings)
    ? value.findings
        .filter(isRecord)
        .slice(0, 5)
        .map((item) => ({
          severity: severityOf(item.severity, 'info'),
          title: text(item.title, 120),
          detail: text(item.detail, 300)
        }))
    : []
  const recommendations = Array.isArray(value.recommendations)
    ? value.recommendations
        .filter((item): item is string => typeof item === 'string')
        .slice(0, 5)
        .map((item) => item.slice(0, 300))
    : []
  const anomalies = Array.isArray(value.anomalies)
    ? value.anomalies
        .map(sanitizeAnomaly)
        .filter((item): item is InspectionAnomaly => item !== null)
        .slice(0, 20)
    : []
  return {
    status,
    summary: text(value.summary, 2_000),
    findings,
    recommendations,
    anomalies,
    model: typeof value.model === 'string' ? value.model : null,
    durationMs: typeof value.durationMs === 'number' ? value.durationMs : 0,
    ...(value.degraded === true ? { degraded: true } : {}),
    ...(typeof value.error === 'string' ? { error: value.error.slice(0, 500) } : {})
  }
}

function sanitizeFaults(value: unknown): ScheduledFaultOutcome | undefined {
  if (!isRecord(value)) return undefined
  const eventIds = Array.isArray(value.eventIds)
    ? value.eventIds.filter((item): item is string => typeof item === 'string').slice(0, 20)
    : []
  return {
    created: typeof value.created === 'number' ? value.created : 0,
    skipped: typeof value.skipped === 'number' ? value.skipped : 0,
    eventIds,
    ...(typeof value.error === 'string' ? { error: value.error.slice(0, 500) } : {})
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

  const analysis = sanitizeAnalysis(value.analysis)
  const faults = sanitizeFaults(value.faults)

  return {
    id,
    taskId,
    taskName: typeof value.taskName === 'string' ? value.taskName : '',
    templateId: typeof value.templateId === 'string' ? value.templateId : '',
    templateName: typeof value.templateName === 'string' ? value.templateName : '',
    trigger: value.trigger === 'recovery' ? 'recovery' : value.trigger === 'manual' ? 'manual' : 'schedule',
    status,
    startedAt: typeof value.startedAt === 'string' ? value.startedAt : '',
    finishedAt: typeof value.finishedAt === 'string' ? value.finishedAt : '',
    durationMs: typeof value.durationMs === 'number' ? value.durationMs : 0,
    attempts: typeof value.attempts === 'number' ? value.attempts : 0,
    successCount: typeof value.successCount === 'number' ? value.successCount : 0,
    failureCount: typeof value.failureCount === 'number' ? value.failureCount : 0,
    ...(typeof value.message === 'string' ? { message: value.message } : {}),
    ...(analysis ? { analysis } : {}),
    ...(faults ? { faults } : {}),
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

export async function readScheduledRuns(strict = false): Promise<ScheduledRunRecord[]> {
  const file = await readJsonFile<RunStoreFile>(runsPath(), { version: 1, runs: [] })
  if (!Array.isArray(file.runs)) {
    if (strict) throw Error('运行历史格式异常')
    return []
  }
  const rows = file.runs
    .map(sanitizeRun)
    .filter((item): item is ScheduledRunRecord => item !== null)
  if (strict && rows.length !== file.runs.length) throw Error('运行历史格式异常')
  return rows
}

export async function writeScheduledRuns(runs: ScheduledRunRecord[]): Promise<void> {
  const pending = await readPending()
  const done = new Set(runs.map(run => run.id))
  await writeJsonFile(runsPath(), {
    version: 1, runs: runs.slice(0, MAX_RUN_HISTORY),
    pending: pending.filter(run => !done.has(run.id))
  })
}

async function readPending(): Promise<ScheduledRunRecord[]> {
  const file = await readJsonFile<RunStoreFile>(runsPath(), { version: 1, runs: [] })
  if (file.pending === undefined) return []
  if (!Array.isArray(file.pending)) throw new Error('巡检检查点格式异常')
  return file.pending.map(value => {
    const record = sanitizeRun(value)
    if (!record) throw new Error('无法读取巡检检查点')
    return record
  })
}

// 最终结果与检查点删除通过一次 rename 提交。
export function checkpointRun(record: ScheduledRunRecord) {
  return withStoreLock(async () => {
    const runs = await readScheduledRuns()
    const pending = await readPending()
    await writeJsonFile(runsPath(), { version: 1, runs, pending: [record, ...pending] })
  })
}

export function reconcileRuns(now = new Date()) {
  return withStoreLock(async () => {
    const pending = await readPending()
    if (!pending.length) return
    const runs = await readScheduledRuns()
    const interrupted = pending.map(run => ({
      ...run, finishedAt: now.toISOString(), status: 'failed' as const,
      message: '上次运行中断，实际耗时和执行结果未知。请核对故障事件与目标状态后再操作。'
    }))
    await writeJsonFile(runsPath(), {
      version: 1, runs: [...interrupted, ...runs].slice(0, MAX_RUN_HISTORY), pending: []
    })
  })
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

export async function listScheduledRuns(
  input?: ScheduledRunQueryInput
): Promise<ScheduledRunRecord[]> {
  const runs = await readScheduledRuns()
  const filtered = input?.taskId ? runs.filter((item) => item.taskId === input.taskId) : runs

  const rawLimit = input?.limit
  const limit =
    typeof rawLimit === 'number' && Number.isFinite(rawLimit)
      ? Math.min(MAX_RUN_HISTORY, Math.max(1, Math.trunc(rawLimit)))
      : 50
  return filtered.slice(0, limit)
}
