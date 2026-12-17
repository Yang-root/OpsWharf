import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AlertNotification } from '../../shared/api'
import type { MonitorAlert, PolicyOptions } from '../../shared/incidents'
import { transaction, findIncident, type StoredIncident } from '../models/incident.repository'
import type { StoredConnection } from '../models/connection.repository'
import { snapshot, indexLocal } from './incident.model'
import { enableAutoDiagnosis, listPolicies, savePolicy, scheduleChecks } from './auto-diagnosis.service'

const mock = vi.hoisted(() => ({ dir:'', collect:vi.fn(), send:vi.fn(), resources: [] as StoredConnection[] }))
vi.mock('electron', () => ({ app:{ getPath: () => mock.dir } }))
vi.mock('../models/connection.repository', () => ({ readConnections:async () => mock.resources }))
vi.mock('./diagnosis.service', () => ({collectIncidentSignals:mock.collect}))
vi.mock('./feishu.service', () => ({publishDiagnosis:mock.send}))

beforeEach(() => {
  vi.useFakeTimers({toFake:['Date']})
  mock.dir = mkdtempSync(join(tmpdir(),'ops071-'))
  mock.resources = [{ id:'c', type:'ssh', host:'demo', env:'test', name:'test', port:22, readonly:true,
    username:'demo', database:'', createdAt:'2020-01-01', updatedAt:'2020-01-01' }]
  mock.collect.mockReset().mockResolvedValue({memoryPercent:94})
  mock.send.mockReset().mockResolvedValue(undefined)
  enableAutoDiagnosis(true)
  transaction((_,s) => { s.origin='origin' })
})
afterEach(async () => {
  await scheduleChecks([],[])
  enableAutoDiagnosis(false)
  vi.useRealTimers()
  rmSync(mock.dir,{recursive:true,force:true})
})

function tick(ms = 10) { vi.setSystemTime(Date.now()+ms) }
async function grant(patch: Partial<PolicyOptions> = {}) {
  const {version,targets} = await listPolicies()
  const result = await savePolicy({version, binding:targets[0].binding,connectionId:'c', local:true,external:true,
    minimum:'critical',hourly:2,notify:false,...patch})
  tick()
  return result
}
function alerts(...values: Partial<MonitorAlert>[]) {
  const batch:StoredIncident[] = []
  transaction((db,s) => snapshot(db,s,values.map((v,i) => ({
    fingerprint:'f'+i, startsAt:Date.now(), env:'test',instance:'demo:22',title:'MemoryHigh', severity:'critical',
    observation:'active', ...v
  })),mock.resources,Date.now(),batch))
  return batch
}
function submit(...values: Partial<MonitorAlert>[]) {
  return scheduleChecks(alerts(...values),mock.resources)
}

it('默认关闭，拒绝无效额度、过期修改和身份变化，换源授权失效',async () => {
  await submit({})
  expect(mock.collect).not.toHaveBeenCalled()
  await expect(grant({hourly:7})).rejects.toThrow()
  const initial = await grant()
  await expect(savePolicy({version:0,connectionId:'c',remove:true})).rejects.toThrow()
  mock.resources[0].username = 'changed'
  expect((await listPolicies()).policies[0].valid).toBe(false)
  await submit({})
  mock.resources[0].username = 'demo'
  transaction((_,s) => {s.origin='new'})
  expect((await listPolicies()).policies[0].valid).toBe(false)
  tick()
  await submit({})
  expect(mock.collect).not.toHaveBeenCalled()
  expect(initial.policies[0].valid).toBe(true)
})

it('过期、未绑定、低等级和静默不触发，新事件仅执行一次并留证',async () => {
  await grant({notify:true})
  await submit({startsAt:Date.now()-180000},{instance:'other'},{severity:'warning'},{observation:'suppressed'})
  expect(mock.collect).not.toHaveBeenCalled()
  tick()
  const batch = alerts({})
  await scheduleChecks(batch,mock.resources)
  await submit({})
  expect(mock.collect).toHaveBeenCalledTimes(1)
  expect(mock.send).toHaveBeenCalledWith(batch[0].id,'critical','critical',expect.any(Function))
  const item = transaction(db => findIncident(db,batch[0].id))
  expect(item.timeline.join()).toContain('策略自动诊断')
  expect(item.lastCheck?.status).toBe('critical')
})

it('失败扣次，撤销重建也不会清零，滚动一小时后释放',async () => {
  const policy = await grant({hourly:1})
  mock.collect.mockRejectedValueOnce(new Error('private'))
  await submit({})
  expect((await listPolicies()).policies[0].last).toContain('采集失败')
  await savePolicy({version:policy.version, connectionId:'c', remove:true})
  await grant({hourly:1})
  tick(61000)
  await submit({})
  expect((await listPolicies()).policies[0].last).toContain('额度')
  tick(3600001)
  await submit({})
  expect(mock.collect).toHaveBeenCalledTimes(2)
  expect(mock.send).not.toHaveBeenCalled()
})

it('同一连接不同事件共享冷却，停用工作台不执行',async () => {
  await grant()
  await submit({}, {})
  expect(mock.collect).toHaveBeenCalledTimes(1)
  expect((await listPolicies()).policies[0].last).toContain('冷却')
  tick(61000)
  enableAutoDiagnosis(false)
  await submit({})
  expect(mock.collect).toHaveBeenCalledTimes(1)
})

it('排队期间撤权拒绝后续采集和通知',async () => {
  const p = await grant({notify:true})
  mock.collect.mockImplementationOnce(async () => {
    await savePolicy({version:p.version,connectionId:'c',remove:true})
    return { memoryPercent:98 }
  })
  await submit({}, {})
  expect(mock.collect).toHaveBeenCalledTimes(1)
  expect(mock.send).not.toHaveBeenCalled()
  expect((await listPolicies()).policies).toHaveLength(0)
})

it('只选站内时外部不执行，站内重复通知不会重放',async () => {
  await grant({external:false})
  await submit({})
  expect(mock.collect).not.toHaveBeenCalled()
  const n:AlertNotification = {id:'notice',createdAt:new Date().toISOString(),ruleId:'r',ruleName:'r',connectionId:'c',
    templateId:'t',templateName:'',message:'',metric:'memoryPercent',operator:'gt',threshold:80,value:95,severity:'critical',read:false}
  for (let i=0;i<2;i++) {
    const batch:StoredIncident[] = []
    transaction((db,s) => indexLocal(db,s,[n],mock.resources,batch))
    await scheduleChecks(batch,mock.resources)
  }
  expect(mock.collect).toHaveBeenCalledTimes(1)
})
