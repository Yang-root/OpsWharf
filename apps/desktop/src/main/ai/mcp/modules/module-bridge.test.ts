import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createOpsTools, type OpsToolOptions } from '../tools'
import { saveConnection, listConnections } from '../../../services/connection.service'
import { analyzeAgentIntent, buildAgentTaskContract } from '../../cross-module'
import { acpToolFailure } from '../../agent-task/acp-outcome'
import { capabilities } from './gateway'
import { saveScheduledTask, stopScheduler } from '../../../services/scheduler.service'

const state = vi.hoisted(() => ({ dir:'', confirm:vi.fn(), test:vi.fn(), relations:vi.fn(), topology:vi.fn(), read:vi.fn(),
  run:vi.fn(), workflow:vi.fn(), resume:vi.fn(), import:vi.fn(), export:vi.fn() }))
vi.mock('electron', () => new Proxy({
  app:{getPath:() => state.dir}, BrowserWindow:{getAllWindows:() => [],getFocusedWindow:() => null},
  dialog:{showMessageBox:state.confirm,showOpenDialog:state.import,showSaveDialog:state.export}
}, { get:(t,k) => Reflect.get(t,k) ?? {} }))
vi.mock('../../../services/connection.service',async orig => ({
  ...await orig<typeof import('../../../services/connection.service')>(),testConnection:state.test
}))
vi.mock('../../../services/infra.service',async orig => ({
  ...await orig<typeof import('../../../services/infra.service')>(),
  registeredInfra:() => ({ read:state.read,profiles:async () => [{id:'s3',type:'s3',env:'test',endpoint:'hidden'}] })
}))
vi.mock('../../../services/insights.service',() => ({insightsService:{relations:state.relations}}))
vi.mock('../../../services/incident-topology.service',async orig => ({
  ...await orig<typeof import('../../../services/incident-topology.service')>(),topologyState:state.topology
}))
vi.mock('../../../services/workflow.service',() => ({workflows:{list:state.workflow,resume:state.resume}}))
vi.mock('../../../services/inspection.service',async orig => ({
  ...await orig<typeof import('../../../services/inspection.service')>(),runInspection:state.run
}))

const base = { type:'ssh' as const,name:'demo',host:'test.invalid',port:22,username:'ops',env:'test' as const }
const add = (name:string,env:'prod'|'test' = 'test') => saveConnection({ ...base, name, env,readonly:true,database:'' })
type Args = Record<string,unknown>
async function session(admin=false,overrides:Partial<OpsToolOptions>={}) {
  const [host,other] = await Promise.all([add('A','prod'),add('B')])
  const controller = new AbortController()
  const scope = new Set([host.id])
  const workspace = vi.fn()
  const audit = vi.fn()
  const approve = vi.fn(async () => true)
  const tools = createOpsTools({ scope:() => scope, taskSignal:() => controller.signal, moduleAdmin:() => admin,
    scopeRevision:id => id === host.id ? host.updatedAt : other.updatedAt,requestApproval:approve,
    audit, publishWorkspace:workspace, ...overrides })
  const call = async (key:string,args:Args) => await tools.find(t => t.name === 'ops_module_' + key)!.handler(args) as Args
  const query = (action:string,params:Args={}) => call('query',{action,params})
  const preview = (action:string,params:Args={}) => call('preview',{action,params})
  const apply = ({planId,planHash}:Args) => call('apply',{planId,planHash})
  return { host,other,workspace,scope,audit,approve,controller,call,query,preview,apply }
}
beforeEach(async () => {
  vi.resetAllMocks()
  state.dir = await mkdtemp(join(tmpdir(),'ops110-vitest-'))
})
afterEach(() => { stopScheduler(); vi.useRealTimers() })

describe('模块目录和工作区', () => {
  it('20 个入口，读写合同互斥，通用意图使用目录且仅预览时限制写操作',async () => {
    const {call,query,preview} = await session()
    expect((await call('catalog',{})).pages).toHaveLength(20)
    const counts = Object.fromEntries([...new Set(capabilities.map(c => c.page))].map(page =>
      [page, capabilities.filter(c => c.page === page).length]))
    expect(counts).toEqual({connections:7,infra:9,dependencies:1,topology:1,storage:2,inspection:2,
      scheduled:8,runbooks:4,workflow:4,maintenance:13,releases:9,dashboard:1,trends:1,insights:4,diagnosis:1,alerts:8,fault:4,handover:3,knowledge:8,settings:8})
    expect(new Set(capabilities.map(c => c.action)).size).toBe(capabilities.length)
    for (const c of capabilities) expect(!!c.read).not.toBe(!!c.prepare)
    await expect(query('connections.remove')).rejects.toThrow('预览')
    await expect(preview('inspection.templates')).rejects.toThrow('只读')
    expect(buildAgentTaskContract({text:'看看任务编排'}).promptBlock).toContain('ops_module_catalog')
    expect(analyzeAgentIntent('停用这个定时任务').mode).toBe('change')
    expect(analyzeAgentIntent('只预览，帮我删除连接').mode).toBe('read_only')
  })
  it('打开连接表单绑定范围，页面和参数白名单拒绝额外字段',async () => {
    const {call,other,host,workspace} = await session()
    await expect(call('open',{page:'connections',id:other.id})).rejects.toThrow('范围')
    await expect(call('open',{page:'shell'})).rejects.toThrow()
    await expect(call('open',{page:'connections',url:'x'})).rejects.toThrow()
    await call('open',{page:'connections',id:host.id})
    expect(workspace).toHaveBeenCalledWith({kind:'module',page:'connections',id:host.id})
  })
  it('已有连接不可越权，本地管理需要单独授权', async () => {
    const {query,preview,other,host} = await session()
    expect((await query('connections.list')).data).toMatchObject([{id:host.id}])
    await expect(query('connections.test',{connectionId:other.id})).rejects.toThrow('范围')
    await expect(preview('connections.create',base)).rejects.toThrow('模块管理')
    await expect(query('infra.profiles')).rejects.toThrow('模块管理')
    expect(state.test).not.toHaveBeenCalled()
  })
  it('不把凭据、连接错误或导出路径带入模型及审计',async () => {
    const {preview,query,host,audit,approve} = await session(true)
    for (const key of ['password','privateKey','passphrase','token','mongoUri','extra'])
      await expect(preview('connections.create',{ ...base,[key]:'hidden' })).rejects.toThrow()
    await expect(preview('connections.create',{ ...base,name:'password=hidden' })).rejects.toThrow()
    expect(approve).not.toHaveBeenCalled()
    state.test.mockResolvedValue({ok:false,message:'password=hidden'})
    const result = await query('connections.test',{connectionId:host.id})
    expect(result.ok).toBe(false)
    expect(JSON.stringify([audit.mock.calls,result])).not.toContain('hidden')
    expect(audit).toHaveBeenLastCalledWith(expect.objectContaining({status:'error'}))
  })
})

describe('预览、审批、执行和复验',() => {
  it('连接创建走原服务，不含凭据，打开编辑器但不新增本轮权限',async () => {
    const {preview,apply,query,workspace,approve} = await session(true)
    const plan = await preview('connections.create',base)
    expect(await listConnections()).toHaveLength(2)
    const result = await apply(plan)
    expect(result).toMatchObject({status:'succeeded',verified:true,result:{name:'demo',hasCredential:false}})
    expect(workspace).toHaveBeenCalledWith(expect.objectContaining({page:'connections',id:expect.any(String)}))
    expect(approve).toHaveBeenCalledWith(expect.objectContaining({moduleApproval:true,deploymentEnv:'test'}))
    expect((await query('connections.list')).data).toHaveLength(1)
    await expect(apply(plan)).rejects.toThrow('已消费')
  })
  it('编辑生产连接要求环境与审批标识，变更修订后旧范围失效',async () => {
    const {host,preview,apply,query,approve} = await session()
    const plan = await preview('connections.edit',{connectionId:host.id,group:'数据库'})
    await expect(apply({...plan,planHash:'forged'})).rejects.toThrow()
    expect(await apply(plan)).toMatchObject({verified:true,result:{group:'数据库'}})
    expect(approve).toHaveBeenCalledWith(expect.objectContaining({connectionId:host.id,deploymentEnv:'prod',deploymentApprovalId:expect.any(String)}))
    await expect(query('connections.list')).rejects.toThrow('更新')
  })
  it.each(['deny','revision','scope','policy','cancel','expired','mode'])('审批期间变化不得删除连接 · %s', async reason => {
    let after = false
    const {host,preview,apply,approve,scope,controller} = await session(false,{
      taskWriteBlock:() => after && reason === 'mode' ? '只读' : null,
      getPolicy:() => ({deniedWriteTools:after && reason === 'policy' ? ['ops_module_apply'] : [],
        subagentEnabled:false,requireProdConfirm:true})
    })
    const plan = await preview('connections.remove',{connectionId:host.id})
    approve.mockImplementation(async () => {
      after=true
      if (reason === 'cancel') controller.abort()
      if (reason === 'scope') scope.clear()
      if (reason === 'revision') await saveConnection({...host,expectedUpdatedAt:host.updatedAt,name:'updated'})
      if (reason === 'expired') vi.useFakeTimers().setSystemTime(Date.now()+130000)
      return reason !== 'deny'
    })
    await expect(apply(plan)).rejects.toThrow()
    expect(await listConnections()).toHaveLength(2)
    await expect(apply(plan)).rejects.toThrow()
  })
  it('导出仅含已选连接，重新导入去重，取消不记成功',async () => {
    const {host,preview,apply} = await session(true)
    const filePath=join(state.dir,'export.json')
    state.export.mockResolvedValue({filePath,canceled:false})
    const result = await apply(await preview('connections.export',{connectionIds:[host.id]}))
    expect(result).toMatchObject({verified:true,result:{count:1}})
    expect(JSON.stringify(result)).not.toContain(filePath)
    state.import.mockResolvedValue({filePaths:[filePath],canceled:false})
    state.confirm.mockResolvedValue({response:1})
    expect(await apply(await preview('connections.import'))).toMatchObject({verified:false,result:{imported:0,skipped:1}})
    expect(state.confirm).toHaveBeenCalledWith(expect.objectContaining({detail:expect.stringContaining('生产 1 项')}))
    expect(await apply(await preview('connections.remove',{connectionId:host.id}))).toMatchObject({verified:true})
  })
  it('本地保存位置选择期间修订变化阻止导出',async () => {
    const {host,preview,apply}=await session()
    const filePath=join(state.dir,'stale.json')
    state.export.mockImplementation(async () => {
      await saveConnection({...host,name:'changed',expectedUpdatedAt:host.updatedAt})
      return {filePath,canceled:false}
    })
    expect(await apply(await preview('connections.export',{connectionIds:[host.id]}))).toMatchObject({ok:false})
    const { stat } = await import('node:fs/promises')
    await expect(stat(filePath)).rejects.toMatchObject({code:'ENOENT'})
  })
  it('拒绝已禁用工具的替代入口',async () => {
    const {host,preview,apply,approve} = await session(false,{getPolicy:() => ({
      deniedWriteTools:['ops_create_inspection_plan'],subagentEnabled:false,requireProdConfirm:true
    })})
    const p = await preview('scheduled.save',{name:'每日',connectionIds:[host.id],cron:'0 9 * * *',templateId:'ssh-host-metrics',enabled:false})
    await expect(apply(p)).rejects.toThrow('治理')
    expect(approve).not.toHaveBeenCalled()
  })
})

describe('模块联动',() => {
  it('扫描策略使用存储规则且仅预填，不做清理',async () => {
    const {host,query,preview,apply,workspace} = await session()
    const args = { connectionId:host.id,roots:['/var/log'],logRetentionDays:14 }
    expect((await query('storage.rules',args)).data).toContainEqual(expect.objectContaining({olderThanDays:14}))
    await apply(await preview('storage.policy',args))
    expect(workspace).toHaveBeenCalledWith(expect.objectContaining({page:'storage',policy:expect.objectContaining(args)}))
    await expect(preview('storage.policy',{...args,roots:['/']})).rejects.toThrow()
  })
  it('关系两端都必须在范围内，未授权拓扑不返回',async () => {
    const {host,other,query} = await session()
    const params={connectionId:host.id}
    state.relations.mockResolvedValue([{key:JSON.stringify(['test',host.id,other.id]),entries:[{description:'hidden'}]}])
    state.topology.mockResolvedValue({routes:[{id:'route',connectionId:host.id,valid:true,allowAgent:false}]})
    expect((await query('dependencies.refresh',params)).data).toEqual([])
    expect((await query('topology.refresh',params)).data).toEqual([])
  })
  it('GPU 从 pods 读取，MinIO 元数据、端点不泄露',async () => {
    const {query} = await session(true)
    expect(JSON.stringify(await query('infra.profiles'))).not.toContain('hidden')
    state.read.mockResolvedValue({ rows:[{name:'pod',detail:'申请 GPU × 2',state:'ready'},{name:'x',detail:'hidden',state:'ok'}] })
    expect((await query('infra.read',{profileId:'k',kind:'gpu'})).data).toMatchObject({rows:[{name:'pod'}]})
    expect(state.read).toHaveBeenCalledWith(expect.objectContaining({kind:'pods'}))
    expect(JSON.stringify(await query('infra.read',{profileId:'s3',kind:'metadata',filter:'file'}))).not.toContain('hidden')
  })
  it('巡检部分失败不报告正常，记录不回显 SQL 行',async () => {
    const {query,host}=await session()
    state.run.mockResolvedValue({failureCount:1,successCount:0,items:[{connectionId:host.id,ok:false,query:{rows:['hidden']}}]})
    const result=await query('inspection.run',{templateId:'ssh-host-metrics',connectionIds:[host.id]})
    expect(result.ok).toBe(false)
    expect(JSON.stringify(result)).not.toContain('hidden')
  })
  it('创建、编辑、启停与删除工作台计划，保留原调度器校验',async () => {
    const {host,preview,apply,query}=await session()
    const task={name:'每日检查',connectionIds:[host.id],templateId:'ssh-host-metrics',cron:'0 9 * * *',enabled:false}
    await expect(preview('scheduled.save',{...task,cron:'bad'})).rejects.toThrow()
    const saved=await apply(await preview('scheduled.save',task))
    expect(saved).toMatchObject({verified:true,result:{enabled:false,workspaceOnly:true}})
    const {id}=saved.result as Args
    expect(await apply(await preview('scheduled.save',{...task,id,name:'更新'}))).toMatchObject({verified:true,result:{name:'更新'}})
    for (const action of ['enable','disable','remove'])
      expect(await apply(await preview('scheduled.'+action,{id}))).toMatchObject({verified:true})
    expect((await query('scheduled.list')).data).toEqual([])
  })
  it('编辑既有普通任务保留原执行方式、并发和重试',async () => {
    const {host,preview,apply}=await session()
    const input={name:'原计划',templateId:'ssh-host-metrics',cron:'30 8 * * *',connectionIds:[host.id],enabled:false}
    const old = await saveScheduledTask({...input,maxRetries:2,concurrency:2,aiAnalysis:false,autoFault:false})
    const plan = await preview('scheduled.save',{...input,id:old.id,name:'改名'})
    expect(await apply(plan)).toMatchObject({verified:true,result:{workspaceOnly:false,concurrency:2,maxRetries:2}})
  })
  it('手册只读草稿发布、版本和删除',async () => {
    const {preview,apply,query}=await session(true)
    const data={name:'检查',template:'service',unit:'demo.service'}
    const saved=await apply(await preview('runbooks.save',data))
    expect(saved).toMatchObject({verified:true,result:{version:1}})
    const {id}=saved.result as Args
    await apply(await preview('runbooks.save',{...data,id}))
    expect((await query('runbooks.versions',{id})).data).toHaveLength(2)
    expect(await apply(await preview('runbooks.remove',{id}))).toMatchObject({verified:true})
  })
  it('编排续跑待核验，不能将提交视为完成',async () => {
    const {host,preview,apply,query}=await session()
    expect((await query('workflow.draft',{sshId:host.id,mode:'release',project:'demo'})).data).toMatchObject({steps:expect.arrayContaining(['deployment'])})
    const run={id:'r',targets:[host],status:'failed',steps:[]}
    state.workflow.mockResolvedValue([run])
    state.resume.mockImplementation(async () => {run.status='running';return run})
    const result=await apply(await preview('workflow.resume',{id:'r'}))
    expect(result).toMatchObject({status:'submitted',verified:false})
    expect(acpToolFailure('ops_module_apply',result)).toContain('查询')
  })
  it('发布应用、工单撤回和冻结窗口复用原仓储，Webhook 只读不创建密钥',async () => {
    const {host,preview,apply,query}=await session(true)
    const created=await apply(await preview('releases.create',{connectionId:host.id,name:'api',project:'demo',image:'example/app'}))
    expect(created).toMatchObject({verified:true})
    const {id}=created.result as Args
    expect(await apply(await preview('releases.edit',{id,autoRollback:true}))).toMatchObject({verified:true})
    const t=await apply(await preview('releases.ticket',{applicationId:id,imageTag:'v1',reason:'发布验证'}))
    expect(t).toMatchObject({verified:true,result:{status:'pending'}})
    expect(await apply(await preview('releases.cancelTicket',{id:(t.result as Args).ticketId}))).toMatchObject({verified:true})
    const freeze = await apply(await preview('releases.freeze',{env:'prod',weekdays:[1],startTime:'10:00',endTime:'11:00',enabled:true,reason:'维护'}))
    expect(freeze).toMatchObject({verified:true})
    expect(await apply(await preview('releases.unfreeze',{id:(freeze.result as Args).id}))).toMatchObject({verified:true})
    expect((await query('releases.webhook')).data).not.toHaveProperty('token')
    await expect(preview('releases.webhookLocal',{port:80,enabled:true})).rejects.toThrow()
  })
  it('专项容量检查能保存报告，取消本地选择不会误报',async () => {
    const {preview,apply}=await session(true)
    expect(await apply(await preview('maintenance.capacity'))).toMatchObject({result:{kind:'capacity'}})
    state.import.mockResolvedValue({canceled:true})
    expect(await apply(await preview('maintenance.certificates'))).toMatchObject({verified:false})
  })
})
