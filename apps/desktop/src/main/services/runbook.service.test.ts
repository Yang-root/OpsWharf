import { vi, expect, it } from 'vitest'
import type { RunbookDefinition } from '../../shared/api'
const { execute, preview } = vi.hoisted(() => ({ execute: vi.fn(), preview: vi.fn() }))
const book: RunbookDefinition = {
  id: 'example', version: 2, name: 'service', builtin: false, createdAt:'', updatedAt:'', description:'', parameters:[],
  steps: [{ id:'start', title:'start', tool:'service.action', params:{unit:'example.service', action:'start'} },
    {id:'logs', title:'logs', tool:'service.logs', params:{unit:'example.service'}}]
}
vi.mock('../models/runbook.repository', () => ({ readCustomRunbooks: async () => [book], appendRunbookRun: vi.fn() }))
vi.mock('../models/connection.repository', () => ({ readConnections: async () => [{id:'a',name:'test',type:'ssh',env:'test'}] }))
vi.mock('./service.service', () => ({ prepareServiceAction:preview, executeServiceAction:execute }))
vi.mock('../ai/audit', () => ({ appendAiAudit:vi.fn() }))
vi.mock('./docker.service', () => ({}))
vi.mock('./ssh.service', () => ({}))
import { runRunbook } from './runbook.service'
const input = { runbookId:'example', connectionId:'a', values:{}, approvedWrite:true }
it('旧版本确认及缺少版本的写入都不得执行', async () => {
  await expect(runRunbook({...input,version:1})).rejects.toThrow('版本')
  await expect(runRunbook(input)).rejects.toThrow('版本')
  expect(preview).not.toHaveBeenCalled()
})
it('动作已执行但服务状态不符时停止手册', async () => {
  preview.mockResolvedValue({previewId:'p'})
  execute.mockResolvedValue({ok:false, message:'服务未恢复'})
  const result = await runRunbook({...input,version:2})
  expect(result.status).toBe('failed')
  expect(result.steps.map(s=>s.status)).toEqual(['failed','skipped'])
})
