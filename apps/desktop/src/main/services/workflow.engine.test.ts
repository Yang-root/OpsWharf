import { afterEach, expect, it, vi } from 'vitest'
import type { WorkflowInput, WorkflowRun } from '../../shared/api'
import { WorkflowEngine, normalizeWorkflow, type WorkflowDeps } from './workflow.engine'

const plan: WorkflowInput = { mode: 'release', sshId: 'h', dbId: 'd', project: 'web' }
const ok = { ok: true, summary: '采集成功' }
function fixture() {
  let data: WorkflowRun[] = []
  let version = 'v1'
  const collect = vi.fn<WorkflowDeps['collect']>(async () => ok)
  const write = vi.fn<WorkflowDeps['write']>(async rows => { data = structuredClone(rows) })
  const deps: WorkflowDeps = {
    read: async () => structuredClone(data), write, collect,
    targets: async input => [input.sshId, ...(input.dbId ? [input.dbId] : [])].map((id, i) => ({
      id, type: i ? 'mysql' : 'ssh', name: id, updatedAt: version
    })),
    verifyDeploy: async () => ({ summary: '核对成功', receipt: { version: 2, approvalId: 'approval', finishedAt: '2026-01-01' } })
  }
  return { engine: new WorkflowEngine(deps), deps, collect, write, rows: () => data,
    change: () => { version = 'v2' } }
}
afterEach(() => vi.useRealTimers())

it('拒绝不合法的输入', () => {
  for (const patch of [{ mode: 'write' }, { project: '' }, { project: '../secret' },
    { sshId: ' ' }, { dbId: 'h' }, { project: 'web\n' }]) {
    expect(() => normalizeWorkflow({ ...plan, ...patch } as WorkflowInput)).toThrow()
  }
})

it('持久化后才采集，等待部署时重启仍保留等待，核对后只执行剩余步骤', async () => {
  const f = fixture()
  const seen: string[] = []
  f.collect.mockImplementation(async (_, kind) => {
    seen.push(kind + ':' + f.rows()[0].steps.find(s => s.kind === kind)?.status)
    return ok
  })
  const run = await f.engine.start(plan, 'agent')
  await vi.waitFor(() => expect(f.rows()[0].status).toBe('waiting'))
  const engine = new WorkflowEngine(f.deps)
  expect((await engine.list())[0].status).toBe('waiting')
  await expect(engine.resume(run.id)).rejects.toThrow()
  await engine.reconcile(run.id, 'deploy-1')
  await expect(engine.reconcile(run.id, 'deploy-1')).rejects.toThrow()
  await vi.waitFor(() => expect(f.rows()[0].status).toBe('succeeded'))
  expect(seen).toEqual(['host:running', 'database:running', 'containers:running'])
  expect(f.rows()[0].steps[2].receipt?.approvalId).toBe('approval')
  expect(f.rows()[0].steps[2].deployId).toBe('deploy-1')
})

it('运行中重启标记为中断，续跑不重做主机检查，双击也只执行一次', async () => {
  const f = fixture()
  f.collect.mockResolvedValueOnce(ok).mockRejectedValueOnce(new Error('secret'))
  const run = await f.engine.start(plan, 'user')
  await vi.waitFor(() => expect(f.rows()[0].status).toBe('failed'))
  expect(JSON.stringify(f.rows())).not.toContain('secret')
  const first = structuredClone(f.rows()[0].steps[0])
  f.rows()[0].status = f.rows()[0].steps[1].status = 'running'
  const engine = new WorkflowEngine(f.deps)
  expect((await engine.list())[0].status).toBe('interrupted')
  const results = await Promise.allSettled([engine.resume(run.id), engine.resume(run.id)])
  expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
  await vi.waitFor(() => expect(f.rows()[0].status).toBe('waiting'))
  expect(f.rows()[0].steps[0]).toEqual(first)
  expect(f.collect.mock.calls.map(call => call[1])).toEqual(['host', 'database', 'database'])
})

it('失败暂停，每步最多三次，连接变更拒绝续跑', async () => {
  const f = fixture()
  f.collect.mockResolvedValue({ ok: false, summary: '异常' })
  const run = await f.engine.start(plan, 'user')
  for (let i = 1; i <= 3; i++) {
    await vi.waitFor(() => expect(f.rows()[0].status).toBe('failed'))
    if (i < 3) await f.engine.resume(run.id)
  }
  await expect(f.engine.resume(run.id)).rejects.toThrow('三次')
  expect(f.collect).toHaveBeenCalledTimes(3)
  const another = await f.engine.start(plan, 'user')
  await vi.waitFor(() => expect(f.rows()[0].status).toBe('failed'))
  f.change()
  await expect(f.engine.resume(another.id)).rejects.toThrow('配置已变更')
})

it.each(['cancel', 'timeout'])('%s 后迟到结果不推进', async action => {
  vi.useFakeTimers()
  const f = fixture()
  f.collect.mockImplementationOnce(() => new Promise(resolve => setTimeout(() => resolve(ok), 65000)))
  const run = await f.engine.start(plan, 'user')
  await vi.advanceTimersByTimeAsync(10)
  if (action === 'cancel') await f.engine.cancel(run.id)
  await vi.advanceTimersByTimeAsync(70000)
  expect(f.rows()[0].status).toBe(action === 'cancel' ? 'cancelled' : 'failed')
  expect(f.collect).toHaveBeenCalledTimes(1)
})

it('首个检查点写入失败时不执行，历史只裁剪终态', async () => {
  const f = fixture()
  f.write.mockRejectedValueOnce(new Error('disk'))
  await expect(f.engine.start(plan, 'user')).rejects.toThrow('disk')
  expect(f.collect).not.toHaveBeenCalled()
  const run = await f.engine.start(plan, 'user')
  await vi.waitFor(() => expect(f.rows()[0].status).toBe('waiting'))
  for (let i = 0; i < 55; i++) f.rows().push({ ...run, id: String(i), status: 'cancelled' })
  await f.engine.start(plan, 'user')
  expect(f.rows().filter(r => r.status === 'cancelled')).toHaveLength(50)
  expect(f.rows().some(r => r.id === run.id)).toBe(true)
})

it('第二次写入失败保留首步中断状态，不执行数据库检查', async () => {
  const f = fixture()
  f.collect.mockImplementationOnce(async () => {
    f.write.mockRejectedValueOnce(new Error('busy'))
    return ok
  })
  await f.engine.start(plan, 'user')
  await vi.waitFor(() => expect(f.rows()[0].status).toBe('interrupted'))
  expect(f.rows()[0].steps[1].status).toBe('pending')
  expect(f.collect).toHaveBeenCalledTimes(1)
})

it('只读检查可以不关联部署，采集期间配置变化阻止完成', async () => {
  const f = fixture()
  const input: WorkflowInput = { mode: 'check', sshId: 'h' }
  await f.engine.start(input, 'user')
  await vi.waitFor(() => expect(f.rows()[0].status).toBe('succeeded'))
  expect(f.rows()[0].steps.map(s => s.kind)).toEqual(['host', 'report'])
  f.collect.mockImplementationOnce(async () => { f.change(); return ok })
  await f.engine.start(input, 'user')
  await vi.waitFor(() => expect(f.rows()[0].status).toBe('failed'))
})
