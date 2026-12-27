import { createHash } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { createOpsTools } from './tools'

vi.mock('electron', () => new Proxy({ app: { getPath: () => process.env.TEMP ?? '.' } }, {
  get: (target, key) => Reflect.get(target, key) ?? {}
}))

it('保持拆分前的工具顺序、名称、读写标记、说明与完整参数模式', () => {
  const tools = createOpsTools({ scope: () => null, audit: vi.fn(), requestApproval: async () => false })
  expect(new Set(tools.map(t => t.name)).size).toBe(tools.length)
  const manifest = tools.map(({name, write, description, inputSchema}) => {
    const hash = createHash('sha256').update(JSON.stringify([description,inputSchema])).digest('hex')
    return { name, write: !!write, required: inputSchema.required ?? [], hash }
  })
  expect(manifest).toHaveLength(131)
  expect(manifest.slice(115, 125).map((item) => item.name)).toEqual([
    'ops_llm_probe',
    'ops_llm_plan',
    'ops_llm_apply',
    'ops_llm_status',
    'ops_llm_verify',
    'ops_llm_logs',
    'ops_llm_stop',
    'ops_llm_rollback',
    'ops_llm_uninstall',
    'ops_llm_register_provider'
  ])
  expect(manifest.slice(125).map((item) => ({ name: item.name, write: item.write }))).toEqual([
    { name: 'ops_server_health', write: false },
    { name: 'ops_server_health_trend', write: false },
    { name: 'ops_change_preview', write: false },
    { name: 'ops_host_profile', write: false },
    { name: 'ops_host_profile_find', write: false },
    { name: 'ops_log_diagnose', write: false }
  ])
  expect(manifest).toMatchSnapshot()
})
