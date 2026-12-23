import { needsCatchUp } from './worker.model'
import { randomUUID } from 'node:crypto'
import { Cron } from 'croner'
import { BrowserWindow } from 'electron'
import type {
  InspectionReport,
  NodeEvent,
  ScheduledAnalysis,
  ScheduledChangeEvent,
  ScheduledCronPreview,
  ScheduledFaultOutcome,
  ScheduledRunAccepted,
  ScheduledRunRecord,
  ScheduledTask,
  ScheduledTaskInput,
  ScheduledTaskToggleInput,
  ScheduledRunTrigger
} from '../../shared/api'
import { readConnections, withConnections } from '../models/connection.repository'
import {
  checkpointRun,
  reconcileRuns,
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
let draining = false
const inFlight = new Set<Promise<void>>()
type NodeLog = (event: NodeEvent) => void
let nodeLog: NodeLog | undefined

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
    workspaceOnly: !!task.localRevisions,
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
    catchUp: task.catchUp === true,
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

export async function startScheduler(log?: NodeLog): Promise<void> {
  if (started) return
  nodeLog = log
  draining = false
  started = true
  try {
    await reconcileRuns()
    const tasks = await readScheduledTasks()
    for (const task of tasks) scheduleJob(task)
  } catch (error) {
    started = false
    throw error
  }
}

export function stopScheduler(): void {
  nodeLog = undefined
  for (const taskId of [...jobs.keys()]) unscheduleJob(taskId)
  started = false
}

/** 停止新增触发，等待已占用的启动锁和进行中的结果归档。超时由下次启动核对。 */
export async function drainScheduler(ms = 8000): Promise<boolean> {
  draining = true
  stopScheduler()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      startQueue.then(async () => {
        await Promise.allSettled([...inFlight])
        return true
      }),
      new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), ms) })
    ])
  } finally { clearTimeout(timer) }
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

// 仅在启动锁内调用。保存失败时直接向调用者报错，不占用并发额度。
async function beginRun(task: StoredScheduledTask, trigger: ScheduledRunTrigger) {
  if (draining) throw new Error('调度器正在停止')
  const log = nodeLog
  if (log && (trigger === 'manual' || !task.enabled || !findInspectionTemplate(task.templateId))) {
    throw new Error('独立巡检只执行已启用的内置定时任务')
  }
  const checkpoint = toRunRecord(task, trigger, new Date().toISOString(), 0, {
    status: 'failed', attempts: 0, successCount: 0, failureCount: 0, items: []
  })
  await checkpointRun(checkpoint)
  activeRuns.set(task.id, (activeRuns.get(task.id) ?? 0) + 1)
  broadcastChange({ type: 'tasks', taskId: task.id })
  const done = executeRun(task, checkpoint, log)
  inFlight.add(done)
  void done.then(() => inFlight.delete(done), () => { inFlight.delete(done); log?.('storageError') })
  return { done, runId:checkpoint.id }
}

async function executeRun(task: StoredScheduledTask, checkpoint: ScheduledRunRecord, log?: NodeLog): Promise<void> {
  const { trigger, startedAt } = checkpoint
  const startedMs = Date.parse(startedAt)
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
          execute: (templateId, connectionIds) => runInspection({ templateId, connectionIds }, task.localRevisions)
        }
      )
      report = outcome.report
      if (outcome.attempts > 1) log?.('retry')
      const extras: {
        analysis?: ScheduledAnalysis
        faults?: ScheduledFaultOutcome
      } = {}
      // AI 分析只补充说明，失败不改变巡检状态
      if (!log && trigger !== 'recovery' && task.aiAnalysis) {
        extras.analysis = await analyzeScheduledRun(report)
      }
      // 异常转故障事件只处理容器健康巡检，失败同样不改变巡检状态
      if (!log && trigger !== 'recovery' && task.autoFault && findInspectionTemplate(task.templateId)?.supportsFault) {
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
      const failedItems = task.localRevisions ? task.connectionIds.map(connectionId => ({
        connectionId, name: connectionId, ok: false, durationMs: 0,
        error: '巡检未完成，请核对连接、模板及任务配置'
      })) : []
      record = toRunRecord(task, trigger, startedAt, Date.now() - startedMs, {
        status: 'failed',
        attempts: 0,
        successCount: 0,
        failureCount: failedItems.length,
        message: error instanceof Error ? error.message : String(error),
        items: failedItems
      })
    }

    record.id = checkpoint.id
    await appendRun(record)
    log?.(record.status === 'success' ? 'success' : 'failed')
    if (task.localRevisions) return

    try {
      await evaluateAlertsForRun({
        independent: Boolean(log),
        record,
        report,
        batchFailure,
        connectionIds: task.connectionIds
      })
    } catch (error) {
      log?.('alertError')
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
    if (!started || !task || !task.enabled) return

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

    const { done } = await beginRun(task, 'schedule')
    void done.catch((error) => {
      console.error('定时任务执行失败', error instanceof Error ? error.message : error)
    })
  })
}

export async function recoverScheduledGap(from: string, until: Date): Promise<string[]> {
  const recovered: string[] = []
  const candidates = (await readScheduledTasks()).filter(task => needsCatchUp(task, from, until))
  for (const candidate of candidates) {
    // 逐项补检，等待期间不占用调度锁。重新确认任务仍启用，避免重放旧配置。
    const accepted = await withStartLock(async () => {
      if (!started || activeRuns.has(candidate.id)) return
      const task = (await readScheduledTasks()).find(item => item.id === candidate.id)
      if (!task || task.updatedAt !== candidate.updatedAt) return
      const latest = (await readScheduledRuns())
        .filter(run => run.taskId === task.id && run.status !== 'skipped')
        .map(run => run.startedAt).sort().pop()
      if (!needsCatchUp(task, from, until, latest)) return
      return { name: task.name, ...await beginRun(task, 'recovery') }
    })
    if (accepted) {
      await accepted.done
      recovered.push(accepted.name)
    }
  }
  return recovered
}

export async function listScheduledTasks(): Promise<ScheduledTask[]> {
  const [tasks, runs] = await Promise.all([readScheduledTasks(), readScheduledRuns()])
  return tasks.map((task) => buildTask(task, runs))
}

export async function saveScheduledTask(input: ScheduledTaskInput, guard?: {
  revisions: Record<string,string>; check: () => Promise<void>; expectedUpdatedAt?: string
}): Promise<ScheduledTask> {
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
    const existing = tasks.find(t => t.id === input.id)
    const local = (!!guard && !input.id) || !!existing?.localRevisions
    if ((local || guard) && (normalized.aiAnalysis || normalized.autoFault || normalized.catchUp)) {
      throw new Error('仅工作台计划不支持 AI 分析、自动处置或补跑')
    }
    if (guard && input.id && (!existing || !guard.expectedUpdatedAt || guard.expectedUpdatedAt !== existing.updatedAt)) throw new Error('创建计划不能修改已有任务')
    if (guard && tasks.some(t => t.id !== input.id && t.templateId === normalized.templateId &&
      t.cron === normalized.cron && t.connectionIds.length === normalized.connectionIds.length &&
      t.connectionIds.every(id => normalized.connectionIds.includes(id)))) {
      throw new Error('相同目标、模板和时间的计划已存在，请在定时任务中查看')
    }
    const localRevisions = local ? Object.fromEntries(normalized.connectionIds.map(id =>
      [id, byId.get(id)!.updatedAt])) : undefined

    async function persist() {
      if (!guard) return writeScheduledTasks(tasks)
      await withConnections(async fresh => {
        for (const id of normalized.connectionIds) {
          const revision = fresh.find(c => c.id === id)?.updatedAt
          if (!revision || revision !== guard.revisions[id] || revision !== byId.get(id)?.updatedAt)
            throw new Error('巡检目标已变更，请重新确认')
        }
        await guard.check()
        await writeScheduledTasks(tasks)
      })
    }
    if (input.id) {
      const index = tasks.findIndex((item) => item.id === input.id)
      if (index < 0) throw new Error('任务不存在')
      const updated: StoredScheduledTask = {
        ...tasks[index],
        localRevisions,
        ...normalized,
        updatedAt: now
      }
      tasks[index] = updated
      await persist()
      return updated
    }

    const created: StoredScheduledTask = {
      id: randomUUID(),
      localRevisions,
      ...normalized,
      createdAt: now,
      updatedAt: now
    }
    tasks.push(created)
    await persist()
    return created
  })

  scheduleJob(saved)
  broadcastChange({ type: 'tasks', taskId: saved.id })
  if (guard) return buildTask(saved, [])
  const runs = await readScheduledRuns()
  return buildTask(saved, runs)
}

export async function removeScheduledTask(id: string, revision?: string): Promise<void> {
  return withStartLock(() => removeIdleTask(id, revision))
}

async function removeIdleTask(id: string, revision?: string) {
  if (activeRuns.has(id)) throw new Error('任务运行中，请结束后再删除')
  await withStoreLock(async () => {
    const tasks = await readScheduledTasks()
    if (revision && !tasks.some(t => t.id === id && t.updatedAt === revision)) throw Error('计划已变化')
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
  input: ScheduledTaskToggleInput, revision?: string
): Promise<ScheduledTask> {
  const now = new Date().toISOString()
  const saved = await withStoreLock(async () => {
    const tasks = await readScheduledTasks()
    const index = tasks.findIndex((item) => item.id === input.id)
    if (index < 0) throw new Error('任务不存在')
    if (revision && tasks[index].updatedAt !== revision) throw Error('计划已变化')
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

export async function runScheduledTaskNow(id: string, revision?: string): Promise<ScheduledRunAccepted> {
  return withStartLock(async () => {
    const task = (await readScheduledTasks()).find((item) => item.id === id)
    if (!task) throw new Error('任务不存在')

    if (revision && task.updatedAt !== revision) throw Error('计划已变化')
    const current = activeRuns.get(id) ?? 0
    if (current >= task.concurrency) {
      return {
        accepted: false,
        message: `已达到并发上限（${task.concurrency}），请等待当前运行结束`
      }
    }

    const { done, runId } = await beginRun(task, 'manual')
    void done.catch((error) => {
      console.error('定时任务执行失败', error instanceof Error ? error.message : error)
    })
    return revision ? { accepted:true, runId } : { accepted:true }
  })
}

export { listScheduledRuns } from '../models/scheduled-task.repository'

export function previewScheduledCron(cron: string): ScheduledCronPreview {
  const preview = previewCronExpression(cron)
  return {
    valid: preview.valid,
    ...(preview.error ? { error: preview.error } : {}),
    nextRuns: preview.nextRuns
  }
}
