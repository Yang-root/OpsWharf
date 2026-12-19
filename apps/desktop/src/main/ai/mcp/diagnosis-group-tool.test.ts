import { expect, it, vi } from 'vitest'
import { createOpsTools } from './tools'
const run = vi.hoisted(() => vi.fn())
vi.mock('electron', () => new Proxy({ app: { getPath: () => process.env.TEMP ?? '.' } }, {
  get: (target, key) => Reflect.get(target, key) ?? {}
}))
vi.mock('../../services/diagnosis.service', () => ({
  runDiagnosis: run, listDiagnosisPlaybooks: () => [{ id: 'host-group', name: '对比', requires: ['ssh'] }]
}))

it('Agent 在整批校验后调用，返回摘要并推送工作台证据', async () => {
  const publishWorkspace = vi.fn()
  const tool = createOpsTools({
    scope: () => new Set(['a', 'b']), audit: vi.fn(), requestApproval: async () => false, publishWorkspace
  }).find(t => t.name === 'ops_run_diagnosis')!
  const playbookId = 'host-group'
  await expect(tool.handler({ playbookId, sshConnectionIds: ['a', 'c'] })).rejects.toThrow('授权范围')
  await expect(tool.handler({ playbookId, sshConnectionIds: ['a', 'b'], sqlConnectionId: 'a' })).rejects.toThrow('混用')
  expect(run).not.toHaveBeenCalled()
  const report = { conclusion: '完成', steps: [{ id: 's', evidence: { secret: 'full-evidence' } }],
    findings: [], targets: [], scopeConnectionIds: ['a', 'b'] }
  run.mockResolvedValue(report)
  const result = await tool.handler({ playbookId, sshConnectionIds: ['a', 'b'] })
  expect(run).toHaveBeenCalledWith(expect.objectContaining({ playbookId, sshConnectionIds: ['a', 'b'] }))
  expect(publishWorkspace).toHaveBeenCalledWith({ kind: 'diagnosis', report })
  expect(JSON.stringify(result)).not.toContain('full-evidence')
})
