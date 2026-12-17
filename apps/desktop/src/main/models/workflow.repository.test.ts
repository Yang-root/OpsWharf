import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it, vi } from 'vitest'
import { readWorkflows, writeWorkflows } from './workflow.repository'
import { WorkflowEngine } from '../services/workflow.engine'

let dir: string
vi.mock('electron', () => ({ app: { getPath: () => dir } }))

it('临时目录恢复运行中的检查点，禁止读取缺少部署核对的发布任务', async () => {
  dir = await mkdtemp(join(tmpdir(), 'ops065-'))
  try {
    const deps = {
      read: readWorkflows, write: writeWorkflows,
      targets: async () => [{ id: 'host', name: 'test', type: 'ssh' as const, updatedAt: 'v1' }],
      collect: async () => ({ ok: true, summary: '测试' }), verifyDeploy: async () => ({ summary: '匹配', receipt: { version: 1, approvalId: null, finishedAt: '2026-01-01' } })
    }
    const task = await new WorkflowEngine(deps).start({ mode: 'release', sshId: 'host', project: 'demo' }, 'user')
    await vi.waitFor(async () => expect((await readWorkflows())[0].status).toBe('waiting'))
    await writeWorkflows([task])
    const engine = new WorkflowEngine(deps)
    expect((await engine.list())[0].status).toBe('interrupted')
    expect((await readWorkflows())[0].steps[0].status).toBe('interrupted')
    task.steps.splice(1, 1)
    await writeFile(join(dir, 'workflow-runs.json'), JSON.stringify({ version: 1, runs: [task] }))
    await expect(engine.list()).rejects.toThrow('损坏')
  } finally { await rm(dir, { recursive: true, force: true }) }
})
