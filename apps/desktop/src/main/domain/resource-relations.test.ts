import { expect, it } from 'vitest'
import type { Dependency } from '../../shared/insights'
import type { TopologyRoute } from '../../shared/incidents'
import { relationGroups } from './resource-relations'

const now = Date.parse('2026-12-17T00:00:00Z')
const host = { id: 'ssh', name: '订单主机', env: 'test', updatedAt: 'rev1' } as const
const db = { ...host, id: 'db', name: '订单数据库' }
const prod = { ...db, env: 'prod' as const, id: 'prod' }
const link: Dependency = {
  id: 'manual', env: 'test', at: new Date(now).toISOString(), basis: '值班记录',
  source: { connectionId: host.id, kind: 'service', name: 'api' },
  target: { connectionId: db.id, kind: 'database', name: 'orders' },
  revisions: ['rev1', 'rev1']
}
const route: TopologyRoute = {
  id: 'r', name: '订单', connectionId: 'ssh', databaseId: 'db', project: 'shop',
  service: 'api', valid: true, revision: 'v1', issue: '', allowAgent: true
}

it('按端点归组，不混合同名环境和不同服务权限', () => {
  const rows = relationGroups([host, db, prod], [link], [route,
    {...route, id:'b', service:'batch', allowAgent:false}], 'ssh', now)
  expect(rows).toHaveLength(1)
  expect(rows[0].entries.map(e => e.agentEligible)).toEqual([true,false,false])
  expect(relationGroups([host, db, prod], [link], [route], 'prod', now)).toEqual([])
  expect(relationGroups([host, db], [link], [{...route,valid:false}], 'ssh', now)[0]
    .entries.every(e => !e.agentEligible)).toBe(true)
})

it('过期或修订已变均标记失效，旧记录不会成为授权，归档后移除', () => {
  const entries = relationGroups([host,db], [
    {...link, at: new Date(now - 31*86400000).toISOString()},
    {...link, revisions:['rev1','rev0']}, {...link, revisions:undefined},
    {...link, removedAt:link.at}
  ], [], undefined, now)[0].entries
  expect(entries).toHaveLength(3)
  expect(entries[0].issue).toContain('30 天')
  expect(entries[1].issue).toContain('修订')
  expect(entries[2].revision).toBeUndefined()
  expect(entries.every(e => !e.agentEligible)).toBe(true)
})
