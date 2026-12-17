import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { writeConnections, type StoredConnection } from '../models/connection.repository'
import { findIncident, persist, transaction } from '../models/incident.repository'
import { identity } from './incident.model'
import { saveTopology, topologyState } from './incident-topology.service'
import { checkServiceHealth, incidentImpact } from './service-impact.service'

const mock = vi.hoisted(() => ({dir:'', probe:vi.fn()}))
vi.mock('electron', () => ({app:{getPath:() => mock.dir}}))
vi.mock('./investigation-probes', () => ({probe:mock.probe}))

const ssh: StoredConnection = {id:'ssh',type:'ssh',host:'private-address',port:22,name:'host',
  username:'private-user',database:'',readonly:true,env:'test',createdAt:'2020-01-01',updatedAt:'2020-01-01'}
const db: StoredConnection = {...ssh,id:'db',type:'mysql'}
const redis: StoredConnection = {...ssh,id:'cache',type:'redis'}
const other = {...ssh,id:'other'}
const all = () => null
const query = (connectionId='cache') => ({incidentId:'event-'+connectionId,version:1,connectionId})
const local = (connectionId='cache') => incidentImpact(query(connectionId),all,false)
const request = (r:{id:string; revision:string}) => ({...query(),topologyId:r.id,topologyRevision:r.revision})
const route = async (name:string,patch={}) => {
  const state = await saveTopology({action:'upsert',token:(await topologyState()).token,name,connectionId:'ssh',
    project:'orders',service:'api',databaseId:'db',redisId:'cache',allowAgent:true,...patch})
  return state.routes.find(r => r.name === name)!
}
const sample = {values:{total:2,unhealthy:1},containerId:'private-container'}
beforeEach(async () => {
  mock.dir = mkdtempSync(join(tmpdir(),'ops076-'))
  mock.probe.mockReset().mockResolvedValue(sample)
  await writeConnections([ssh,other,db,redis])
  transaction(sql => {
    for (const target of [ssh,db,redis]) persist(sql,{
      id:query(target.id).incidentId,key:target.id,version:0,origin:'',source:'local',observation:'threshold',
      title:'private-title',severity:'critical',env:'test',status:'open',owner:'',resource:'',connectionId:'',
      fingerprint:'x',instance:'',binding:identity(target),timeline:[],evidence:[],startsAt:Date.now()-1000,lastAt:Date.now()
    })
  })
})
afterEach(() => {
  vi.useRealTimers()
  rmSync(mock.dir,{recursive:true,force:true})
})

it('只反查告警资源的直接依赖，工作台与 Agent 的范围独立',async () => {
  await route('A')
  await route('B',{connectionId:'other',databaseId:undefined,allowAgent:false})
  await route('C',{redisId:undefined})
  const names = async (id:string) => (await local(id)).items.map(i => i.name).sort()
  expect(await names('cache')).toEqual(['A','B'])
  expect(await names('db')).toEqual(['A','C'])
  expect(await names('ssh')).toEqual(['A','C'])
  const report = await incidentImpact(query(),all)
  expect(report.source).toBe('redis')
  expect(report.items.map(i => i.name)).toEqual(['A'])
  expect((await incidentImpact(query(),() => new Set(['cache','ssh']))).items).toEqual([])
  await expect(incidentImpact(query(),() => new Set(['db','ssh']))).rejects.toThrow()
  await writeConnections([redis,other,db,{...ssh,host:'replaced'}])
  expect(await names('cache')).toEqual(['B'])
  expect(mock.probe).not.toHaveBeenCalled()
})

it('仅采集指定服务，异常优先，未检查其次，未见异常仍须核实',async () => {
  const first = await route('A')
  const second = await route('B',{service:'worker'})
  await route('C',{service:'third'})
  mock.probe.mockResolvedValueOnce({values:{total:2,unhealthy:0}})
  await checkServiceHealth(request(first))
  const report = await checkServiceHealth(request(second))
  expect(mock.probe.mock.calls).toEqual([
    ['docker','ssh',undefined,{project:'orders',service:'api'}],
    ['docker','ssh',undefined,{project:'orders',service:'worker'}]
  ])
  expect(report.items.map(i => [i.name,i.priority,i.health?.status])).toEqual([
    ['B',1,'abnormal'],['C',2,undefined],['A',3,'clear']
  ])
  expect(JSON.stringify(report)).not.toContain('private')
  expect((await local('db')).items).toEqual(report.items)
  await route('B',{id:second.id,service:'changed'})
  expect((await local()).items.find(i => i.name === 'B')?.health).toBeUndefined()
})

it.each([
  [{total:0,unhealthy:0},'empty'],
  [{total:1,unhealthy:2},'missing'],
  [{total:1,unhealthy:0,inactive:1},'missing'],
  [{total:1},'missing']
] as const)('不将不可用数据判为正常 %j',async (values,status) => {
  mock.probe.mockResolvedValueOnce({values})
  const report = await checkServiceHealth(request(await route('A')))
  expect(report.items[0]).toMatchObject({priority:2,health:{status}})
})

it('连接失败隐藏异常，样本早于事件或超过 15 分钟时降为过期',async () => {
  vi.useFakeTimers({toFake:['Date']})
  const input = request(await route('A'))
  mock.probe.mockRejectedValueOnce(new Error('private-host'))
  const failed = await checkServiceHealth(input)
  expect(failed.items[0].health?.status).toBe('missing')
  expect(JSON.stringify(failed)).not.toContain('private')
  vi.setSystemTime(Date.now()+60001)
  await checkServiceHealth(input)
  vi.setSystemTime(Date.now()+100)
  transaction(sql => persist(sql,{...findIncident(sql,query('db').incidentId),startsAt:Date.now()}))
  const freshEvent = await incidentImpact({...query('db'),version:2},all,false)
  expect(freshEvent.items[0].health?.status).toBe('stale')
  vi.setSystemTime(Date.now()+900001)
  expect((await local()).items[0]).toMatchObject({priority:2,health:{status:'stale'}})
})

it('拒绝额外参数、错误版本、无关关系与已关闭事件',async () => {
  const input = request(await route('A'))
  const unrelated = request(await route('B',{redisId:undefined}))
  for (const q of [unrelated,{...input,version:2},{...input,topologyRevision:'old'},{...input,sql:'private'}])
    await expect(checkServiceHealth(q)).rejects.toThrow()
  transaction(sql => persist(sql,{...findIncident(sql,input.incidentId),status:'closed'}))
  await expect(checkServiceHealth({...input,version:2})).rejects.toThrow()
  expect(mock.probe).not.toHaveBeenCalled()
})

it('并发与跨事件共用关系冷却，超时后迟到结果不入库',async () => {
  vi.useFakeTimers({toFake:['Date','setTimeout','clearTimeout']})
  const input = request(await route('A'))
  let finish!: (value: typeof sample) => void
  let started!: () => void
  const entered = new Promise<void>(resolve => { started = resolve })
  mock.probe.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; started() }))
  const task = checkServiceHealth(input)
  await entered
  await expect(checkServiceHealth({...input,...query('db')})).rejects.toThrow()
  await vi.advanceTimersByTimeAsync(15000)
  expect((await task).items[0].health?.status).toBe('timeout')
  finish(sample)
  await expect(checkServiceHealth(input)).rejects.toThrow()
  expect((await local()).items[0].health?.status).toBe('timeout')
  expect(mock.probe).toHaveBeenCalledTimes(1)
})

it.each(['event','route','connection'])('检查途中变更 %s 后丢弃结果',async kind => {
  const r = await route('A')
  mock.probe.mockImplementationOnce(async () => {
    if (kind === 'event') transaction(sql => persist(sql,{...findIncident(sql,query().incidentId),owner:'new'}))
    if (kind === 'route') await route('A',{id:r.id,service:'worker'})
    if (kind === 'connection') await writeConnections([ssh,redis,{...db,env:'prod'}])
    return sample
  })
  await expect(checkServiceHealth(request(r))).rejects.toThrow()
  expect((await local('ssh')).items.every(i => !i.health)).toBe(true)
})
