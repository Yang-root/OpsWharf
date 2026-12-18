import { vi, expect, it } from 'vitest'
import type { RunbookDefinition } from '../../shared/api'
const { execute, preview } = vi.hoisted(() => ({ execute: vi.fn(), preview: vi.fn() }))
const book: RunbookDefinition = {
  id: 'example', version: 2, name: 'service', builtin: false, createdAt:'', updatedAt:'', description:'', parameters:[],
  steps: [{ id:'start', title:'start', tool:'service.action', params:{unit:'example.service', action:'start'} },
    {id:'logs', title:'logs', tool:'service.logs', params:{unit:'example.service'}}]
}
vi.mock('../models/runbook.repository', () => ({ readCustomRunbooks: async () => [book], appendRunbookRun: vi.fn(), recoverRunbooks: vi.fn() }))
vi.mock('../models/connection.repository', () => ({ readConnections: async () => [{id:'a',name:'test',type:'ssh',env:'test'}] }))
vi.mock('./service.service', () => ({ prepareServiceAction:preview, executeServiceAction:execute }))
vi.mock('../ai/audit', () => ({ appendAiAudit:vi.fn() }))
vi.mock('./docker.service', () => ({}))
vi.mock('./ssh.service', () => ({}))
import { runRunbook } from './runbook.service'
import { appendRunbookRun } from '../models/runbook.repository'
const input = { runbookId:'example', connectionId:'a', values:{}, approvedWrite:true }
it('旧版本确认及缺少版本的写入都不得执行', async () => {
  await expect(runRunbook({...input,version:1})).rejects.toThrow('版本')
  await expect(runRunbook(input)).rejects.toThrow('版本')
  expect(preview).not.toHaveBeenCalled()
})
it('动作已执行但服务状态不符时停止手册', async () => {
  preview.mockResolvedValue({previewId:'p'})
  execute.mockResolvedValue({ok:false, message:'服务未恢复'})
  const notify = vi.fn(() => { throw new Error('模拟窗口退出') })
  const result = await runRunbook({...input,version:2}, {}, notify)
  expect(execute).toHaveBeenCalledTimes(1)
  expect(result.plannedSteps).toBe(2)
  expect(notify).toHaveBeenLastCalledWith(expect.objectContaining({ total: 2, processed: 2, failed: 1, skipped: 1 }))
  expect(result.status).toBe('failed')
  expect(result.steps.map(s=>s.status)).toEqual(['failed','skipped'])
})
it('无法持久化步骤意图，不提交操作', async () => {
  execute.mockClear()
  vi.mocked(appendRunbookRun).mockResolvedValueOnce().mockRejectedValueOnce(new Error('磁盘不可用'))
  await expect(runRunbook({...input,version:2})).rejects.toThrow('磁盘不可用')
  expect(execute).not.toHaveBeenCalled()
})

it('提交后超时保留同一运行编号，迟到的回执不会覆盖待核对状态', async () => {
  vi.useFakeTimers()
  try {
    const history: string[] = []
    const ids = new Set<string>()
    vi.mocked(appendRunbookRun).mockImplementation(async run => {
      ids.add(run.id)
      history.push(run.status + '/' + (run.steps[0]?.status ?? 'empty'))
    })
    preview.mockResolvedValue({previewId:'p'})
    execute.mockClear().mockImplementationOnce(async (_, guard) => {
      guard.beforeSubmit()
      await new Promise(resolve => setTimeout(resolve, 61_000))
      return { ok: true, message: '迟到回执' }
    })
    const task = runRunbook({...input,version:2})
    await vi.advanceTimersByTimeAsync(60_001)
    const result = await task
    await vi.advanceTimersByTimeAsync(2000)
    expect(result.status).toBe('needs-review')
    expect(history.slice(0,2)).toEqual(['running/empty','running/running'])
    expect(history.at(-1)).toBe('needs-review/failed')
    expect([...ids]).toEqual([result.id])
    expect(execute).toHaveBeenCalledTimes(1)
  } finally {
    vi.mocked(appendRunbookRun).mockReset()
    vi.useRealTimers()
  }
})

it('预览阶段超时后，不允许迟到的准备结果触发变更', async () => {
  vi.useFakeTimers()
  try {
    execute.mockClear()
    preview.mockImplementationOnce(async () => {
      await new Promise(resolve => setTimeout(resolve, 61_000))
      return {previewId:'late'}
    })
    const task = runRunbook({...input,version:2})
    await vi.advanceTimersByTimeAsync(62_000)
    expect((await task).status).toBe('failed')
    expect(execute).not.toHaveBeenCalled()
  } finally { vi.useRealTimers() }
})
