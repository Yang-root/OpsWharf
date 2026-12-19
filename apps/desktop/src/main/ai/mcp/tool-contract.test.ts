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
  expect(manifest).toMatchSnapshot()
})
