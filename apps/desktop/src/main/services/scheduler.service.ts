import { randomUUID } from 'node:crypto'
import { Cron } from 'croner'
import { BrowserWindow } from 'electron'
import type {
  InspectionReport,
  ScheduledAnalysis,
  ScheduledChangeEvent,
  ScheduledCronPreview,
  ScheduledFaultOutcome,
  ScheduledRunAccepted,
  ScheduledRunQueryInput,
  ScheduledRunRecord,
  ScheduledTask,
  ScheduledTaskInput,
  ScheduledTaskToggleInput,
  ScheduledRunTrigger
} from '../../shared/api'
import { readConnections } from '../models/connection.repository'
import {
  MAX_RUN_HISTORY,
  readScheduledRuns,
  readScheduledTasks,
  withStoreLock,
  writeScheduledRuns,
  writeScheduledTasks,
  type StoredScheduledTask
} from '../models/scheduled-task.repository'
import { findInspectionTemplate } from './inspection-templates'
import { evaluateAlertsForRun } from './alert.service'
import { runInspection } from './inspection.service'
import { handleInspectionFaults } from './inspection-fault'
import { analyzeScheduledRun } from './scheduled-analysis'
import { runInspectionWithRetry } from './scheduled-runner'
import {
  normalizeTaskInput,
  previewCronExpression,
  toRunConnectionResults
} from './scheduled-task.model'

const jobs = new Map<string, Cron>()
const activeRuns = new Map<string, number>()
let started = false

/** 触发检查与并发额度占用串行化，避免同一任务被同时启动多次。 */
let startQueue: Promise<unknown> = Promise.resolve()

function withStartLock<T>(operation: () => Promise<T>): Promise<T> {
  const next = startQueue.then(operation, operation)
  startQueue = next.then(
    () => undefined,
    () => undefined
  )
  return next
}

function broadcastChange(event: ScheduledChangeEvent): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue
    win.webContents.send('scheduled:changed', event)
  }
}

function templateNameOf(templateId: string): string {
  return findInspectionTemplate(templateId)?.name ?? templateId
}

function computeNextRunAt(task: StoredScheduledTask): string | null {
  if (!task.enabled) return null
  const next = jobs.get(task.id)?.nextRun() ?? null
  if (next) return next.toISOString()
  const preview = previewCronExpression(task.cron)
  return preview.valid ? (preview.nextRuns[0] ?? null) : null
}

function buildTask(task: StoredScheduledTask, runs: ScheduledRunRecord[]): ScheduledTask {
  const lastRun = runs.find((item) => item.taskId === task.id) ?? null
  return {
    id: task.id,
    name: task.name,
    templateId: task.templateId,
    templateName: templateNameOf(task.templateId),
    connectionIds: [...task.connectionIds],
    cron: task.cron,
    enabled: task.enabled,
    maxRetries: task.maxRetries,
    concurrency: task.concurrency,
    aiAnalysis: task.aiAnalysis,
    autoFault: task.autoFault,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    nextRunAt: computeNextRunAt(task),
    running: (activeRuns.get(task.id) ?? 0) > 0,
    lastRun
  }
}

function unscheduleJob(taskId: string): void {
  const job = jobs.get(taskId)
  if (!job) return
  job.stop()
  jobs.delete(taskId)
}

function scheduleJob(task: StoredScheduledTask): void {
  unscheduleJob(task.id)
  if (!started || !task.enabled) return
  if (!previewCronExpression(task.cron).valid) return

  const job = new Cron(task.cron, { unref: true }, () => {
    void triggerScheduledTask(task.id).catch((error) => {
      console.error('定时任务触发失败', error instanceof Error ? error.message : error)
    })
  })
  jobs.set(task.id, job)
}

export async function startScheduler(): Promise<void> {
  if (started) return
  started = true
  try {
    const tasks = await readScheduledTasks()
    for (const task of tasks) scheduleJob(task)
  } catch (error) {
    started = false
    throw error
  }
}

export function stopScheduler(): void {
  for (const taskId of [...jobs.keys()]) unscheduleJob(taskId)
  started = false
}

async function appendRun(record: ScheduledRunRecord): Promise<void> {
  await withStoreLock(async () => {
    const runs = await readScheduledRuns()
    await writeScheduledRuns([record, ...runs].slice(0, MAX_RUN_HISTORY))
  })
  broadcastChange({ type: 'runs', taskId: record.taskId })
}

function toRunRecord(
  task: StoredScheduledTask,
  trigger: ScheduledRunTrigger,
  startedAt: string,
  durationMs: number,
  fields: Pick<ScheduledRunRecord, 'status' | 'attempts' | 'successCount' | 'failureCount' | 'items'> & {
    message?: string
    analysis?: ScheduledAnalysis
    faults?: ScheduledFaultOutcome
  }
): ScheduledRunRecord {
  const finishedAt = new Date(Date.now()).toISOString()
  return {
    id: randomUUID(),
    taskId: task.id,
    taskName: task.name,
    templateId: task.templateId,
    templateName: templateNameOf(task.templateId),
    trigger,
    status: fields.status,
    startedAt,
    finishedAt,
    durationMs,
    attempts: fields.attempts,
    successCount: fields.successCount,
    failureCount: fields.failureCount,
    ...(fields.message ? { message: fields.message } : {}),
    ...(fields.analysis ? { analysis: fields.analysis } : {}),
    ...(fields.faults ? { faults: fields.faults } : {}),
    items: fields.items
  }
}

async function executeRun(task: StoredScheduledTask, trigger: ScheduledRunTrigger): Promise<void> {
  const startedMs = Date.now()
  const startedAt = new Date(startedMs).toISOString()

  try {
    let record: ScheduledRunRecord
    let report: InspectionReport | null = null
    let batchFailure = false
    try {
      const outcome = await runInspectionWithRetry(
        task.templateId,
        task.connectionIds,
        task.maxRetries,
        {
          execute: (templateId, connectionIds) => runInspection({ templateId, connectionIds })
        }
      )
      report = outcome.report
      const extras: {
        analysis?: ScheduledAnalysis
        faults?: ScheduledFaultOutcome
      } = {}
      // AI 分析只补充说明，失败不改变巡检状态
      if (task.aiAnalysis) {
        extras.analysis = await analyzeScheduledRun(report)
      }
      // 异常转故障事件只处理容器健康巡检，失败同样不改变巡检状态
      if (task.autoFault && findInspectionTemplate(task.templateId)?.supportsFault) {
        try {
          extras.faults = await handleInspectionFaults({ report, taskName: task.name })
        } catch (error) {
          extras.faults = {
            created: 0,
            skipped: 0,
            eventIds: [],
            error: error instanceof Error ? error.message : String(error)
          }
        }
      }
      record = toRunRecord(task, trigger, startedAt, Date.now() - startedMs, {
        status: outcome.status,
        attempts: outcome.attempts,
        successCount: outcome.report.successCount,
        failureCount: outcome.report.failureCount,
        items: toRunConnectionResults(outcome.report),
        ...extras
      })
    } catch (error) {
      batchFailure = true
      record = toRunRecord(task, trigger, startedAt, Date.now() - startedMs, {
        status: 'failed',
        attempts: 0,
        successCount: 0,
        failureCount: 0,
        message: error instanceof Error ? error.message : String(error),
        items: []
      })
    }

    await appendRun(record)

    try {
      await evaluateAlertsForRun({
        record,
        report,
        batchFailure,
        connectionIds: task.connectionIds
      })
    } catch (error) {
      console.error('告警规则评估失败', error instanceof Error ? error.message : error)
    }
  } finally {
    const remaining = (activeRuns.get(task.id) ?? 1) - 1
    if (remaining <= 0) activeRuns.delete(task.id)
    else activeRuns.set(task.id, remaining)
    broadcastChange({ type: 'tasks', taskId: task.id })
  }
}

async function triggerScheduledTask(taskId: string): Promise<void> {
  await withStartLock(async () => {
    const task = (await readScheduledTasks()).find((item) => item.id === taskId)
    if (!task || !task.enabled) return

    const current = activeRuns.get(taskId) ?? 0
    if (current >= task.concurrency) {
      const now = new Date().toISOString()
      const skipped = toRunRecord(task, 'schedule', now, 0, {
        status: 'skipped',
        attempts: 0,
        successCount: 0,
        failureCount: 0,
        message: `已达到并发上限（${task.concurrency}），本次触发已跳过`,
        items: []
      })
      await appendRun(skipped)
      return
    }

    activeRuns.set(taskId, current + 1)
    broadcastChange({ type: 'tasks', taskId })
    void executeRun(task, 'schedule').catch((error) => {
      console.error('定时任务执行失败', error instanceof Error ? error.message : error)
    })
  })
}

export async function listScheduledTasks(): Promise<ScheduledTask[]> {
  const [tasks, runs] = await Promise.all([readScheduledTasks(), readScheduledRuns()])
  return tasks.map((task) => buildTask(task, runs))
}

export async function saveScheduledTask(input: ScheduledTaskInput): Promise<ScheduledTask> {
  const normalized = normalizeTaskInput(input)
  const template = findInspectionTemplate(normalized.templateId)
  if (!template) throw new Error('巡检模板不存在')
  if (normalized.autoFault && !template.supportsFault) {
    throw new Error('所选巡检模板不支持异常转故障事件')
  }

  const connections = await readConnections()
  const byId = new Map(connections.map((item) => [item.id, item]))
  for (const connectionId of normalized.connectionIds) {
    const connection = byId.get(connectionId)
    if (!connection) throw new Error(`连接不存在：${connectionId}`)
    if (connection.type !== template.type) {
      throw new Error(`连接「${connection.name}」类型与巡检模板不匹配`)
    }
  }

  const now = new Date().toISOString()
  const saved = await withStoreLock(async () => {
    const tasks = await readScheduledTasks()

    if (input.id) {
      const index = tasks.findIndex((item) => item.id === input.id)
      if (index < 0) throw new Error('任务不存在')
      const updated: StoredScheduledTask = {
        ...tasks[index],
        ...normalized,
        updatedAt: now
      }
      tasks[index] = updated
      await writeScheduledTasks(tasks)
      return updated
    }

    const created: StoredScheduledTask = {
      id: randomUUID(),
      ...normalized,
      createdAt: now,
      updatedAt: now
    }
    tasks.push(created)
    await writeScheduledTasks(tasks)
    return created
  })

  scheduleJob(saved)
  broadcastChange({ type: 'tasks', taskId: saved.id })
  const runs = await readScheduledRuns()
  return buildTask(saved, runs)
}

export async function removeScheduledTask(id: string): Promise<void> {
  await withStoreLock(async () => {
    const tasks = await readScheduledTasks()
    const remaining = tasks.filter((item) => item.id !== id)
    if (remaining.length === tasks.length) throw new Error('任务不存在')
    await writeScheduledTasks(remaining)

    const runs = await readScheduledRuns()
    const remainingRuns = runs.filter((item) => item.taskId !== id)
    if (remainingRuns.length !== runs.length) await writeScheduledRuns(remainingRuns)
  })

  unscheduleJob(id)
  activeRuns.delete(id)
  broadcastChange({ type: 'tasks' })
  broadcastChange({ type: 'runs' })
}

export async function setScheduledTaskEnabled(
  input: ScheduledTaskToggleInput
): Promise<ScheduledTask> {
  const now = new Date().toISOString()
  const saved = await withStoreLock(async () => {
    const tasks = await readScheduledTasks()
    const index = tasks.findIndex((item) => item.id === input.id)
    if (index < 0) throw new Error('任务不存在')
    const updated: StoredScheduledTask = {
      ...tasks[index],
      enabled: input.enabled === true,
      updatedAt: now
    }
    tasks[index] = updated
    await writeScheduledTasks(tasks)
    return updated
  })

  scheduleJob(saved)
  broadcastChange({ type: 'tasks', taskId: saved.id })
  const runs = await readScheduledRuns()
  return buildTask(saved, runs)
}

export async function runScheduledTaskNow(id: string): Promise<ScheduledRunAccepted> {
  return withStartLock(async () => {
    const task = (await readScheduledTasks()).find((item) => item.id === id)
    if (!task) throw new Error('任务不存在')

    const current = activeRuns.get(id) ?? 0
    if (current >= task.concurrency) {
      return {
        accepted: false,
        message: `已达到并发上限（${task.concurrency}），请等待当前运行结束`
      }
    }

    activeRuns.set(id, current + 1)
    broadcastChange({ type: 'tasks', taskId: id })
    void executeRun(task, 'manual').catch((error) => {
      console.error('定时任务执行失败', error instanceof Error ? error.message : error)
    })
    return { accepted: true }
  })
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

export function previewScheduledCron(cron: string): ScheduledCronPreview {
  const preview = previewCronExpression(cron)
  return {
    valid: preview.valid,
    ...(preview.error ? { error: preview.error } : {}),
    nextRuns: preview.nextRuns
  }
}
