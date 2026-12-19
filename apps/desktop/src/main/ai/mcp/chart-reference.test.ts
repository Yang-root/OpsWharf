import { expect, it, vi } from 'vitest'
import { createOpsTools } from './tools'

const query = vi.hoisted(() => vi.fn())
vi.mock('electron', () => new Proxy({ app: { getPath: () => process.env.TEMP ?? '.' } }, {
  get: (target, key) => Reflect.get(target, key) ?? {}
}))
vi.mock('../../services/query.service', () => ({ runQuery: query }))
vi.mock('../../models/connection.repository', () => ({
  readConnections: async () => [{ id: 'db', updatedAt: 'v1' }]
}))

it('连续查询两次后按首个结果编号绘图，无编号拒绝猜测，撤权拒绝读取', async () => {
  const scope = new Set(['db'])
  const publishWorkspace = vi.fn()
  const tools = createOpsTools({ scope: () => scope, publishWorkspace, audit: vi.fn(), requestApproval: async () => false })
  const select = tools.find(t => t.name === 'ops_mysql_query')!.handler
  const chart = tools.find(t => t.name === 'ops_render_chart')!.handler
  const args = {connectionId:'db', chartType:'bar', xColumn:'name', yColumn:'amount'}
  for (const amount of [1, 2]) {
    query.mockResolvedValueOnce({ columns:['name','amount'], rows:[['A',amount]], rowCount:1 })
  }
  const first = await select({ connectionId:'db', sql:'SELECT 1' }) as { resultId: string }
  await select({ connectionId:'db', sql:'SELECT 2' })
  await expect(chart(args)).rejects.toThrow('二选一')
  await chart({...args,resultId:first.resultId})
  expect(publishWorkspace).toHaveBeenLastCalledWith(expect.objectContaining({
    kind:'chart',sql:'SELECT 1',result:expect.objectContaining({rows:[['A',1]]})
  }))
  scope.clear()
  await expect(chart({...args,resultId:first.resultId})).rejects.toThrow()
  expect(query).toHaveBeenCalledTimes(2)
})
