import { expect, it, vi } from 'vitest'
import type { WorkflowRun } from '../../shared/api'
import { workflowTargets, collectWorkflow, verifyDeploy } from './workflow.service'

const mocks = vi.hoisted(() => ({ deploy: vi.fn(), inspect: vi.fn(), diagnosis: vi.fn() }))
vi.mock('../models/workflow.repository', () => ({ readWorkflows: vi.fn(), writeWorkflows: vi.fn() }))
vi.mock('../models/connection.repository', () => ({ readConnections: async () => [
  { id: 'h', type: 'ssh', updatedAt: 'v1' }, { id: 'db', type: 'mysql', updatedAt: 'v1' }
] }))
vi.mock('../models/deploy.repository', () => ({ getDeployRecord: mocks.deploy }))
vi.mock('./inspection.service', () => ({ runInspection: mocks.inspect }))
vi.mock('./diagnosis.service', () => ({ runDiagnosis: mocks.diagnosis }))

const run = { mode: 'release', project: 'demo', sshId: 'h', dbId: 'db' } as WorkflowRun
it('校验连接存在和类型', async () => {
  expect(await workflowTargets(run)).toHaveLength(2)
  await expect(workflowTargets({ ...run, sshId: 'db' })).rejects.toThrow()
  await expect(workflowTargets({ ...run, dbId: 'missing' })).rejects.toThrow()
})
it('部署必须匹配项目、目标和等待窗口，且已成功完成', async () => {
  const valid = { connectionId: 'h', project: 'demo', version: 2, status: 'succeeded', healthStatus: 'passed',
    startedAt: '2025-02-02', finishedAt: '2025-02-03' }
  for (const diff of [{ connectionId: 'other' }, { project: 'other' }, { status: 'running' },
    { status: 'failed' }, { healthStatus: 'failed' }, { startedAt: '2024-01-01' }, { finishedAt: null }]) {
    mocks.deploy.mockResolvedValueOnce({ ...valid, ...diff })
    await expect(verifyDeploy(run, 'id', '2025-02-01')).rejects.toThrow()
  }
  mocks.deploy.mockResolvedValueOnce(valid)
  expect(await verifyDeploy(run, 'id', '2025-02-01')).toMatchObject({
    summary: expect.stringContaining('v2'), receipt: { version: 2, approvalId: null, finishedAt: valid.finishedAt }
  })
})
it('单独核对项目容器，不能把缺少信号或空项目记作健康', async () => {
  const good = { project: 'demo', state: 'running', health: 'healthy' }
  for (const containers of [[], [{ ...good, project: 'other' }], [{ ...good, health: 'none' }],
    [good, { ...good, health: 'unhealthy' }], [{ ...good, state: 'exited' }], [good]]) {
    mocks.inspect.mockResolvedValueOnce({ items: [{ connectionId: 'h', ok: true, containers }] })
    expect((await collectWorkflow(run, 'containers')).ok).toBe(containers.length === 1 && containers[0] === good)
  }
})
it('主机严重告警和数据库证据不完整均暂停', async () => {
  const metrics = { load1: 0.2, cpuCount: 2, diskUsed: 1, diskTotal: 10, memoryUsed: 95, memoryTotal: 100 }
  mocks.inspect.mockResolvedValueOnce({ items: [{ connectionId: 'h', ok: true, metrics }] })
  expect((await collectWorkflow(run, 'host')).ok).toBe(false)
  mocks.diagnosis.mockResolvedValueOnce({ steps: [], conclusion: 'secret' })
  const result = await collectWorkflow(run, 'database')
  expect(result.ok).toBe(false)
  expect(result.summary).not.toContain('secret')
})
