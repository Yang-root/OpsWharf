import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect, vi, beforeEach, afterEach } from 'vitest'
import { checkpointRun, readScheduledRuns, writeScheduledTasks, writeScheduledRuns,
  reconcileRuns, type StoredScheduledTask } from '../models/scheduled-task.repository'
import { drainScheduler, runScheduledTaskNow, startScheduler, stopScheduler, recoverScheduledGap } from './scheduler.service'
import { runInspection } from './inspection.service'
import { evaluateAlertsForRun } from './alert.service'
import { handleInspectionFaults } from './inspection-fault'
import { analyzeScheduledRun } from './scheduled-analysis'

let dir: string
vi.mock('electron', () => ({ app: { getPath: () => dir }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('../models/connection.repository', () => ({ readConnections: vi.fn() }))
vi.mock('./inspection.service', () => ({ runInspection: vi.fn(async () => ({
  successCount: 1, failureCount: 0, items: [{ connectionId: 'local', ok: true, name: '测试', durationMs: 1 }]
})) }))
vi.mock('./alert.service', () => ({ evaluateAlertsForRun: vi.fn() }))
vi.mock('./inspection-fault', () => ({ handleInspectionFaults: vi.fn() }))
vi.mock('./scheduled-analysis', () => ({ analyzeScheduledRun: vi.fn() }))

const from = '2026-01-01T00:00:00Z'
const until = new Date('2026-01-01T00:05:10Z')
const task: StoredScheduledTask = {
  name: '测试', id: 'test', templateId: 'ssh-docker-health', connectionIds: ['local'],
  enabled: true, cron: '* * * * *', createdAt: from, updatedAt: from, aiAnalysis: true,
  autoFault: true, concurrency: 2, maxRetries: 0, catchUp: true
}
beforeEach(async () => {
  vi.clearAllMocks()
  dir = await mkdtemp(join(tmpdir(), 'opswharf-recovery-'))
  vi.useFakeTimers()
  vi.setSystemTime(until)
})
afterEach(async () => {
  stopScheduler()
  vi.useRealTimers()
  await rm(dir, { recursive: true, force: true })
})

it('合并多次漏跑，重复通知也只补一次，保持告警且不调用 AI 和故障处理', async () => {
  await writeScheduledTasks([task, { ...task, id: 'legacy', catchUp: undefined }])
  await startScheduler()
  await Promise.all([recoverScheduledGap(from, until), recoverScheduledGap(from, until)])
  expect(await recoverScheduledGap(from, until)).toEqual([])
  expect(runInspection).toHaveBeenCalledTimes(1)
  expect(evaluateAlertsForRun).toHaveBeenCalledTimes(1)
  expect(handleInspectionFaults).not.toHaveBeenCalled()
  expect(analyzeScheduledRun).not.toHaveBeenCalled()
  await reconcileRuns()
  const history = await readScheduledRuns()
  expect(history).toHaveLength(1)
  expect(history[0]).toMatchObject({ trigger: 'recovery', status: 'success' })
})

it('重启仅结算未完成记录，不重复归档或重放动作', async () => {
  const draft = {
    id: 'a', taskId: task.id, taskName: task.name, templateId: task.templateId, templateName: '巡检',
    trigger: 'manual' as const, status: 'failed' as const, startedAt: from, finishedAt: from,
    durationMs: 0, attempts: 0, successCount: 0, failureCount: 0, items: []
  }
  await Promise.all([checkpointRun(draft), checkpointRun({ ...draft, id: 'b' })])
  expect(await readScheduledRuns()).toEqual([])
  await writeScheduledRuns([{ ...draft, status: 'success' }])
  await startScheduler()
  await reconcileRuns()
  const history = await readScheduledRuns()
  expect(history.map(r => r.id)).toEqual(['b', 'a'])
  expect(history[0].message).toContain('中断')
  expect(history[1].status).toBe('success')
  expect(runInspection).not.toHaveBeenCalled()
})

it('检查点无法保存时拒绝执行，修复存储后仍能启动', async () => {
  await writeScheduledTasks([task])
  const path = join(dir, 'scheduled-task-runs.json')
  await writeFile(path, '{')
  await expect(runScheduledTaskNow(task.id)).rejects.toThrow('读取失败')
  expect(runInspection).not.toHaveBeenCalled()
  await writeFile(path, '{"version":1,"runs":[]}')
  await startScheduler()
  expect(await recoverScheduledGap(from, until)).toEqual([task.name])
})

it('066 独立节点按到期计划采集并评估告警，不调用 AI 或转故障', async () => {
  await writeScheduledTasks([task, { ...task, id: 'disabled', enabled: false }])
  const log = vi.fn()
  await startScheduler(log)
  await expect(runScheduledTaskNow(task.id)).rejects.toThrow('内置定时任务')
  await vi.advanceTimersByTimeAsync(50000)
  await vi.waitFor(() => expect(log).toHaveBeenCalledWith('success'))
  expect(runInspection).toHaveBeenCalledTimes(1)
  expect(evaluateAlertsForRun).toHaveBeenCalledTimes(1)
  expect(analyzeScheduledRun).not.toHaveBeenCalled()
  expect(handleInspectionFaults).not.toHaveBeenCalled()
  expect(await drainScheduler()).toBe(true)
  await vi.advanceTimersByTimeAsync(120000)
  expect(runInspection).toHaveBeenCalledTimes(1)
})

it('066 连接失败仅按配置重试，恢复后仍能继续下一轮', async () => {
  const log = vi.fn()
  await writeScheduledTasks([{ ...task, maxRetries: 1 }])
  const failed = {
    successCount: 0, failureCount: 1, templateId: task.templateId, templateName: '测试', type: 'ssh' as const,
    startedAt: from, durationMs: 1, items: [{ connectionId: 'local', type: 'ssh' as const, name: '测试', ok: false, durationMs: 1 }]
  }
  vi.mocked(runInspection).mockResolvedValueOnce(failed).mockResolvedValueOnce(failed)
  await startScheduler(log)
  await vi.advanceTimersByTimeAsync(50000)
  await vi.waitFor(() => expect(runInspection).toHaveBeenCalledTimes(1))
  await vi.advanceTimersByTimeAsync(2000)
  await vi.waitFor(() => expect(log).toHaveBeenCalledWith('failed'))
  expect(log).toHaveBeenCalledWith('retry')
  expect(runInspection).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(58000)
  await vi.waitFor(() => expect(log).toHaveBeenCalledWith('success'))
  expect(runInspection).toHaveBeenCalledTimes(3)
  expect(evaluateAlertsForRun).toHaveBeenCalledTimes(2)
})

it('066 到期排空超时保留未完成检查点，迟到结果不启动其他任务', async () => {
  const log = vi.fn()
  let release!: () => void
  const wait = new Promise<void>(resolve => { release = resolve })
  vi.mocked(runInspection).mockImplementationOnce(async () => {
    await wait
    throw new Error('offline')
  })
  await writeScheduledTasks([task])
  await startScheduler(log)
  const recovering = recoverScheduledGap(from, until)
  await vi.waitFor(() => expect(runInspection).toHaveBeenCalledTimes(1))
  const drain = drainScheduler(8000)
  await vi.advanceTimersByTimeAsync(8000)
  expect(await drain).toBe(false)
  expect(await readScheduledRuns()).toHaveLength(0)
  release()
  await recovering
  expect(await recoverScheduledGap(from, until)).toEqual([])
})
