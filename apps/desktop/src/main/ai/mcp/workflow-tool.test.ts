import { expect, it, vi } from 'vitest'
import { createOpsTools } from './tools'
const workflows = vi.hoisted(() => ({ start: vi.fn(), list: vi.fn() }))
vi.mock('electron', () => new Proxy({ app: { getPath: () => process.env.TEMP ?? '.' } }, {
  get: (target, key) => Reflect.get(target, key) ?? {}
}))
vi.mock('../../services/workflow.service', () => ({ workflows }))

it('Agent 启动和查询均检查全部目标，无恢复或放行接口', async () => {
  const scope = new Set(['host'])
  const tools = createOpsTools({ scope: () => scope, audit: vi.fn(), requestApproval: async () => false })
    .filter(t => t.name.startsWith('ops_workflow_'))
  expect(tools.map(t => t.name)).toEqual(['ops_workflow_start', 'ops_workflow_list'])
  const plan = { mode: 'check', sshId: 'host', dbId: 'db' }
  const run = { ...plan, id: 'job', status: 'running', targets: [{ id: 'host' }, { id: 'db' }], steps: [] }
  workflows.list.mockResolvedValue([run])
  await expect(tools[0].handler(plan)).rejects.toThrow('授权范围')
  expect(workflows.start).not.toHaveBeenCalled()
  expect(await tools[1].handler({ id: 'job' })).toEqual({ runs: [] })
  scope.add('db')
  workflows.start.mockResolvedValue(run)
  expect(await tools[0].handler(plan)).toMatchObject({ id: 'job' })
  expect(workflows.start).toHaveBeenCalledWith(expect.objectContaining(plan), 'agent')
  expect(await tools[1].handler({})).toMatchObject({ runs: [{ id: 'job' }] })
})
