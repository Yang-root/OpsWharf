import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { writeConnections, type StoredConnection } from '../models/connection.repository'
import { findIncident, persist, transaction } from '../models/incident.repository'
import { identity } from './incident.model'
import { investigateIncident } from './incident-investigation.service'
import { saveTopology, topologyState, queryIncidentTopology } from './incident-topology.service'

const mock = vi.hoisted(() => ({ dir:'',probe:vi.fn(),close:vi.fn() }))
vi.mock('electron', () => ({ app: { getPath: () => mock.dir } }))
vi.mock('./investigation-probes', () => ({
  probe:mock.probe,
  createProbeSession: () => ({ read: mock.probe, close: mock.close })
}))
vi.mock('./diagnosis.service', () => ({ collectIncidentSignals:vi.fn() }))

const ssh: StoredConnection = { id:'ssh',name:'主机',type:'ssh',env:'test',host:'private-host',port:22,
  username:'private-user',database:'',readonly:true,createdAt:'2020-01-01',updatedAt:'2020-01-01' }
const db: StoredConnection = { ...ssh, id:'db',type:'postgres' }
const cache: StoredConnection = { ...ssh, id:'cache',type:'redis' }
const app = { id:'app',name:'订单服务',env:'test',connectionId:'ssh',project:'orders',
  composeContent:'private-compose',envVars:[{key:'secret',value:'private-value'}],updatedAt:'2026-10-01' }
function apps(...items: unknown[]) {
  writeFileSync(join(mock.dir,'release-apps.json'),JSON.stringify(items))
}
const edit = { action:'upsert',name:'订单 API',connectionId:'ssh',applicationId:'app',project:'orders',
  service:'api',databaseId:'db',redisId:'cache',allowAgent:false }
const query = {incidentId:'event',connectionId:'ssh',version:1}
const save = async (patch = {}) => saveTopology({...edit,token:(await topologyState()).token,...patch})
const all = () => null
beforeEach(async () => {
  mock.dir = mkdtempSync(join(tmpdir(),'ops075-'))
  await writeConnections([ssh,db,cache,{...db,id:'prod',env:'prod'}])
  apps(app,{...app,id:'other',env:'prod'})
  transaction(sql => persist(sql,{
    id:'event', version:0, key:'key',origin:'',source:'local',observation:'threshold',title:'ServiceSlow',
    startsAt:1,lastAt:2,severity:'critical',status:'open',env:'test',fingerprint:'x',owner:'',instance:'',
    binding:identity(ssh),resource:'',connectionId:'',timeline:[],evidence:[]
  }))
  mock.probe.mockReset().mockResolvedValue({values:{memoryPercent:30,diskPercent:20,loadPerCpu:0.5,
    total:1,unhealthy:0,connectionPercent:30,longQueries:0,lockWaits:0,clients:20,blocked:0,usedBytes:100,maxBytes:200}})
})
afterEach(() => rmSync(mock.dir,{recursive:true,force:true}))

it('白名单目录仅返回同主机同环境的发布应用，不泄露地址、变量或正文', async () => {
  const initial = await topologyState()
  expect(initial.applications.map(a => a.id)).toEqual(['app'])
  const saved = await save()
  expect(saved.routes[0]).toMatchObject({valid:true,allowAgent:false,service:'api',project:'orders'})
  expect(JSON.stringify(saved)).not.toMatch(/private|composeContent|envVars|binding/)
  expect(JSON.stringify(await topologyState())).toEqual(JSON.stringify(saved))
  expect(mock.probe).not.toHaveBeenCalled()
})

it('编辑更新修订，拒绝过期写入、重复别名与无效删除',async () => {
  const first = await save()
  const route = first.routes[0]
  await expect(save({name:'订单 api'})).rejects.toThrow('别名')
  const changed = await save({id:route.id,service:'query'})
  expect(changed.routes[0].revision).not.toBe(route.revision)
  await expect(saveTopology({action:'remove',id:route.id,token:first.token})).rejects.toThrow('刷新')
  await expect(saveTopology({action:'remove',id:'no',token:changed.token})).rejects.toThrow('不存在')
  const empty = await saveTopology({action:'remove',id:route.id,token:changed.token})
  expect(empty.routes).toEqual([])
})

it('竞争写入只能提交一个版本，资源快照改变后表单失效',async () => {
  const token = (await topologyState()).token
  const attempts = await Promise.allSettled(['a','b'].map(name => saveTopology({...edit,name,token})))
  expect(attempts.filter(r => r.status === 'fulfilled')).toHaveLength(1)
  const state = await topologyState()
  await writeConnections([ssh,db,{...cache,host:'another.invalid'}])
  await expect(saveTopology({...edit,token:state.token})).rejects.toThrow('刷新')
  expect((await topologyState()).routes[0].valid).toBe(false)
})

it('拒绝环境错误、类型混用、目录外目标、项目错绑及额外参数',async () => {
  for (const bad of [{databaseId:'prod'},{redisId:'db'},{databaseId:'cache'},{connectionId:'db'},
    {databaseId:'unknown'},{applicationId:'other'},{project:'other'},{service:'bad/path'},
    {applicationId:undefined,project:'../../private'},{allowAgent:'yes'},{name:' '},{sql:'secret'}])
    await expect(save(bad)).rejects.toThrow()
  expect((await topologyState()).routes).toEqual([])
})

it('发布应用变化使授权失效，重新核对后可恢复，应用移除可改手动项目',async () => {
  const {id} = (await save({allowAgent:true})).routes[0]
  expect((await queryIncidentTopology(query,all)).routes).toHaveLength(1)
  apps({...app,updatedAt:'2026-11-01'})
  expect((await topologyState()).routes[0].valid).toBe(false)
  expect((await queryIncidentTopology(query,all)).routes).toEqual([])
  expect((await save({id})).routes[0].valid).toBe(true)
  apps()
  expect((await topologyState()).routes[0].valid).toBe(false)
  expect((await save({id,applicationId:undefined})).routes[0].valid).toBe(true)
})

it('本地使用未开放给 Agent 的关系，报告保留历史版本且不包含项目配置',async () => {
  const {id,revision} = (await save()).routes[0]
  const input = {...query,topologyId:id,topologyRevision:revision}
  await expect(investigateIncident(input,all,true)).rejects.toThrow()
  const report = await investigateIncident(input,all,false)
  expect(report.steps.slice(0,4).map(s => s.connectionId)).toEqual(['ssh','ssh','db','cache'])
  expect(report.topology).toMatchObject({id,revision,name:edit.name})
  expect(JSON.stringify(report)).not.toMatch(/private|orders/)
  await save({id,name:'新的订单服务'})
  expect(transaction(sql => findIncident(sql,'event')).lastInvestigation).toEqual(report)
})

it('最后一次采集过程中删除关系，报告提交前被拒绝',async () => {
  const state = await save({databaseId:undefined,redisId:undefined})
  const {id,revision} = state.routes[0]
  mock.probe.mockImplementation(async (kind:string) => {
    if (kind === 'docker') await saveTopology({action:'remove',token:state.token,id})
    return {values:{memoryPercent:10,diskPercent:20,loadPerCpu:0.2,total:1,unhealthy:0}}
  })
  await expect(investigateIncident({...query,topologyId:id,topologyRevision:revision},all,false)).rejects.toThrow()
  expect(mock.probe).toHaveBeenCalledTimes(2)
  expect(transaction(sql => findIncident(sql,'event')).lastInvestigation).toBeUndefined()
})
