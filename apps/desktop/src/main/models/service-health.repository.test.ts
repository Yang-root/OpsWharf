import { DatabaseSync } from 'node:sqlite'
import { expect, it, vi } from 'vitest'
import { readHealth } from './service-health.repository'

vi.mock('electron', () => ({ app:{} }))
const route = {id:'service',revision:'rev',name:'订单',connectionId:'ssh',project:'orders',allowAgent:true,valid:true,issue:''}

it('忽略旧版本、矛盾计数和损坏样本，不透传附加字段', () => {
  const db = new DatabaseSync(':memory:')
  try {
    db.exec('CREATE TABLE service_health(id TEXT PRIMARY KEY, revision TEXT, attempted INTEGER, sample TEXT)')
    const put = (raw:string) => db.prepare('INSERT OR REPLACE INTO service_health VALUES(?,?,?,?)').run('service','rev',100,raw)
    const valid = {at:100,status:'clear',total:2,unhealthy:0}
    put(JSON.stringify({...valid,raw:'private'}))
    expect(readHealth(db,route).health).toEqual(valid)
    expect(readHealth(db,{...route,revision:'rev2'}).health).toBeUndefined()
    for (const raw of ['{',JSON.stringify({...valid,unhealthy:1}),JSON.stringify({...valid,at:42})]) {
      put(raw)
      expect(readHealth(db,route).health).toBeUndefined()
    }
  } finally { db.close() }
})
