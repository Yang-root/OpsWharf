import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest'
import { mkdtemp,writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createOpsTools } from '../tools'
import { saveConnection } from '../../../services/connection.service'
import { searchKnowledge } from '../../../services/knowledge.service'
import { writeNotifications } from '../../../models/alert.repository'
import { defaultPreferences } from '../../../../shared/preferences'
import { analyzeAgentIntent } from '../../cross-module'
import type { Fields } from './contract'
import { readKnowledgeDocuments,writeKnowledgeDocuments } from '../../../models/knowledge.repository'

const mock = vi.hoisted(() => ({
  dir:'',dialog:vi.fn(),state:vi.fn(),send:vi.fn(),save:vi.fn(),runs:vi.fn(),insights:vi.fn(),
  preferences:vi.fn(),backup:vi.fn(),draft:vi.fn(),logs:vi.fn(),models:vi.fn(),limits:vi.fn(),restore:vi.fn(),activate:vi.fn(),event:vi.fn(),stop:vi.fn(),policies:vi.fn()
}))
vi.mock('electron',()=>new Proxy({
  app:{getPath:()=>mock.dir},BrowserWindow:{getAllWindows:()=>[],getFocusedWindow:()=>null},
  dialog:{showOpenDialog:mock.dialog}
},{get:(t,k)=>Reflect.get(t,k) ?? {}}))
vi.mock('../../../services/feishu.service',()=>({feishu:{state:mock.state,test:mock.send,save:mock.save}}))
vi.mock('../../../services/scheduler.service',async original=>({
  ...await original<typeof import('../../../services/scheduler.service')>(),listScheduledRuns:mock.runs
}))
vi.mock('../../../services/insights.service',()=>({collectLogs:mock.logs,insightsService:{state:mock.insights,draft:mock.draft}}))
vi.mock('../../../services/fault.service',async original=>({
  ...await original<typeof import('../../../services/fault.service')>(),
  getFaultEventDetail:mock.event,stopFaultEvent:mock.stop,listFaultPolicies:mock.policies
}))
vi.mock('../../../services/preferences.service',()=>({restorePreferences:mock.restore,preferenceRequest:mock.preferences,backupPreferences:mock.backup}))
vi.mock('../../../services/ai-model-settings.service',()=>({aiModelSettingsService:{getView:mock.models,activate:mock.activate,updateLimits:mock.limits}}))

async function session(admin=false) {
  const host = await saveConnection({type:'ssh',name:'A',host:'test.invalid',env:'test',username:'ops',port:22,database:'',readonly:true})
  const connectionId = host.id
  const signal = new AbortController().signal
  const approval = vi.fn(async()=>true)
  const publish = vi.fn()
  const audit = vi.fn()
  const tools = createOpsTools({scope:()=>new Set([connectionId]),scopeRevision:()=>host.updatedAt,moduleAdmin:()=>admin,
    requestApproval:approval,taskSignal:()=>signal,publishWorkspace:publish,audit})
  const call = async (key:string,input:Fields)=>await tools.find(t=>t.name==='ops_module_'+key)!.handler(input) as Fields
  const query = (action:string,params:Fields={})=>call('query',{action,params})
  const preview = (action:string,params:Fields={})=>call('preview',{action,params})
  const apply = ({planId,planHash}:Fields)=>call('apply',{planId,planHash})
  const save = async (action:string,params:Fields={})=>apply(await preview(action,params))
  const manual = {connectionId,title:'巡检手册',content:'# 操作\n检查磁盘使用率',version:'1',maintainer:'值班组'}
  const rule = {name:'磁盘',templateId:'ssh-host-metrics',connectionIds:[connectionId],metric:'diskPercent',
    operator:'gte',threshold:89.5,severity:'critical',enabled:true,cooldownMinutes:5}
  const alarm = {id:'a',ruleId:'rule',ruleName:'password=hidden',metric:'diskPercent' as const,operator:'gte' as const,
    threshold:90,value:98,connectionId,templateId:'ssh-host-metrics',templateName:'指标',createdAt:new Date().toISOString(),
    severity:'critical' as const,read:false,message:'hidden'}
  return {query,preview,save,apply,approval,publish,connectionId,call,audit,manual,rule,alarm}
}
const channel = {revision:'v1',enabled:true,configured:true,minimum:'warning',alert:true,recovery:true,inspection:false,
  fault:false,diagnosis:false,independent:false,mutedUntil:0,preview:'hidden',history:[{kind:'test',status:'sent',id:'previous',source:'hidden'}]}
beforeEach(async()=>{
  vi.resetAllMocks()
  mock.dir = await mkdtemp(join(tmpdir(),'ops111-'))
  mock.runs.mockResolvedValue([])
  mock.state.mockResolvedValue({ok:true,state:channel})
  mock.preferences.mockResolvedValue(defaultPreferences)
})
afterEach(()=>{vi.useRealTimers()})

describe('取证、通知及变更',()=>{
  it('无采样不能判断健康，采集失败只返回其余来源',async()=>{
    const {query}=await session()
    expect(await query('dashboard.health')).toMatchObject({data:[{status:'unknown'}]})
    mock.runs.mockRejectedValue(Error('hidden'))
    expect(await query('trends.report')).toMatchObject({ok:false,data:{runs:null,alerts:{total:0}}})
  })
  it('趋势忽略跨范围批次和告警，图表定位授权目标',async()=>{
    const {query,call,connectionId,alarm,publish}=await session()
    await writeNotifications([alarm,{...alarm,id:'b',connectionId:'other'}])
    mock.runs.mockResolvedValue([{startedAt:alarm.createdAt,status:'failed',items:[{connectionId},{connectionId:'other'}]}])
    expect(await query('trends.report',{days:14})).toMatchObject({data:{runs:{total:0},alerts:{critical:1},abnormalDays:[expect.any(String)]}})
    await call('open',{page:'trends',id:connectionId,days:14})
    expect(publish).toHaveBeenCalledWith({kind:'module',page:'trends',trend:{days:14,connectionIds:[connectionId]}})
    await expect(call('open',{page:'trends',id:'other'})).rejects.toThrow()
    await expect(query('trends.report',{days:28})).rejects.toThrow()
  })
  it('分析证据仅按目标和环境返回，诊断目录沿用原剧本',async()=>{
    const {query,connectionId}=await session()
    mock.insights.mockResolvedValue({reports:[{at:'t',checklistId:'l',targets:[{connectionId,env:'test',results:[],context:'hidden'},
      {connectionId:'other',env:'test',results:[{detail:'hidden'}]}]}]})
    expect(await query('insights.evidence',{connectionId})).toMatchObject({data:[{connectionId,at:'t',results:[]}]})
    expect((await query('diagnosis.templates')).data).toBeTruthy()
  })
  it('单条通知读写与深链不越界，原文不进审批或审计',async()=>{
    const {query,call,approval,audit,alarm,save}=await session()
    await writeNotifications([alarm,{...alarm,id:'b',connectionId:'other'}])
    await expect(call('open',{page:'alerts',id:'b'})).rejects.toThrow()
    expect(await save('alerts.ack',{id:'a'})).toMatchObject({verified:true})
    const items=await query('alerts.list')
    expect(items.data).toMatchObject([{id:'a',read:true}])
    expect(JSON.stringify([items,approval.mock.calls,audit.mock.calls])).not.toContain('hidden')
  })
  it('规则创建、更新、删除均核验回读，禁止通配规则',async()=>{
    const {rule,query,save,preview}=await session()
    await expect(preview('alerts.ruleSave',{...rule,connectionIds:[]})).rejects.toThrow()
    const {resourceId:id}=await save('alerts.ruleSave',rule)
    expect(id).toBeTruthy()
    expect(await save('alerts.ruleSave',{...rule,id,enabled:false})).toMatchObject({result:{enabled:false}})
    expect(await save('alerts.ruleRemove',{id})).toMatchObject({verified:true})
    expect((await query('alerts.rules')).data).toEqual([])
  })
  it('管理权限、字段和静默时长校验',async()=>{
    const {query}=await session()
    await expect(query('alerts.channel')).rejects.toThrow('模块管理')
    const admin=await session(true)
    expect(JSON.stringify(await admin.query('alerts.channel'))).not.toContain('hidden')
    for (const args of [{url:'hidden'},{secret:'hidden'},{muteMinutes:2},{enabled:'yes'}]) {
      await expect(admin.preview('alerts.channelSave',args)).rejects.toThrow()
    }
  })
  it('审批拒绝不发送，旧成功记录不能冒充本次投递',async()=>{
    const {approval,save}=await session(true)
    approval.mockResolvedValueOnce(false)
    await expect(save('alerts.channelTest')).rejects.toThrow('拒绝')
    expect(mock.send).not.toHaveBeenCalled()
    mock.send.mockResolvedValue({ok:true,state:channel})
    expect(await save('alerts.channelTest')).toMatchObject({ok:false,status:'manual_takeover'})
  })
  it.each(['sent','limited','failed'])('按本次通知编号验证 %s',async status=>{
    const {save}=await session(true)
    mock.send.mockImplementation(async(_,record)=>{
      record('new')
      return {ok:true,state:{...channel,history:[...channel.history,{kind:'test',id:'new',status}]}}
    })
    expect(await save('alerts.channelTest')).toMatchObject({verified:status==='sent',result:{id:'new',status}})
  })
  it('渠道审批等待期间配置变动则终止',async()=>{
    const {approval,save}=await session(true)
    approval.mockImplementationOnce(async()=>{mock.state.mockResolvedValue({ok:true,state:{...channel,revision:'v2'}});return true})
    await expect(save('alerts.channelSave',{muteMinutes:15})).rejects.toThrow('变化')
    expect(mock.save).not.toHaveBeenCalled()
  })
  it('全局静默审批及回执不含签名和历史',async()=>{
    const {approval,save}=await session(true)
    mock.save.mockImplementation(async()=>{
      const next={ok:true,state:{...channel,revision:'next',mutedUntil:Date.now()+900000}}
      mock.state.mockResolvedValue(next)
      return next
    })
    const result=await save('alerts.channelSave',{muteMinutes:15})
    expect(result.verified).toBe(true)
    expect(JSON.stringify([result,approval.mock.calls,mock.save.mock.calls])).not.toContain('hidden')
  })
})

describe('故障与交接',()=>{
  it('查询验证与停止跟踪分开，停止不代表恢复',async()=>{
    const {connectionId,query,save}=await session()
    const event={id:'e',connectionId,env:'test',status:'verifying',verification:{attempts:2,result:'uncertain',detail:'hidden'}}
    mock.event.mockResolvedValue(event)
    mock.stop.mockImplementation(async()=>mock.event.mockResolvedValue({...event,status:'stopped'}))
    expect(await query('fault.verify',{id:'e'})).toMatchObject({data:{attempts:2,result:'uncertain'}})
    expect(await save('fault.close',{id:'e',reason:'人工处理'})).toMatchObject({result:{status:'stopped'}})
    await expect(save('fault.close',{id:'e',reason:'重复'})).rejects.toThrow()
  })
  it('拒绝越界策略、自动恢复及自定义地址',async()=>{
    const {connectionId,preview}=await session()
    mock.policies.mockResolvedValue([])
    for(const field of [{connectionId:'other'},{autoRecover:true},{url:'hidden'}]) {
      await expect(preview('fault.policySave',{connectionId,enabled:true,...field})).rejects.toThrow()
    }
  })
  it('交接事项可关联本轮证据，编辑后需重新预览确认',async()=>{
    const {connectionId,query,preview,apply,save}=await session()
    const {evidenceRef}=await query('alerts.list')
    await expect(preview('handover.save',{connectionId,content:'记录',evidenceRef:'fake'})).rejects.toThrow('本轮')
    const {resourceId:id}=await save('handover.save',{connectionId,content:'检查',evidenceRef,dueAt:new Date(Date.now()+60000).toISOString()})
    const plan=await preview('handover.confirm',{id})
    await save('handover.save',{connectionId,id,content:'复核'})
    await expect(apply(plan)).rejects.toThrow('变化')
    expect(await save('handover.confirm',{id})).toMatchObject({verified:true})
    expect((await query('handover.notes')).data).toMatchObject([{id,due:false,evidenceRef,content:'复核',confirmedAt:expect.any(String)}])
  })
})

describe('连接级知识变更',()=>{
  it('手册停用创建、离线评测、发布、编辑、停用与删除',async()=>{
    const {manual,query,save,call}=await session()
    const {resourceId:id,result}=await save('knowledge.create',manual)
    expect(result).toMatchObject({status:'expired'})
    expect((await searchKnowledge({query:'磁盘'})).hits).toHaveLength(0)
    await call('open',{page:'knowledge',id})
    expect(await query('knowledge.evaluate',{id,query:'磁盘'})).toMatchObject({data:{rank:1}})
    expect(await save('knowledge.publish',{id})).toMatchObject({result:{status:'active'}})
    expect((await searchKnowledge({query:'磁盘'})).hits).toHaveLength(1)
    await expect(save('knowledge.remove',{id})).rejects.toThrow('停用')
    expect(await save('knowledge.edit',{id,version:'2',content:'复核磁盘',condition:'告警时'})).toMatchObject({result:{status:'expired',version:'2'}})
    await save('knowledge.publish',{id})
    await save('knowledge.disable',{id})
    expect(await save('knowledge.remove',{id})).toMatchObject({verified:true})
    expect((await query('knowledge.list')).data).toEqual([])
  })
  it('相同版本去重，活动版本冲突必须先停用',async()=>{
    const {manual,save}=await session()
    const a=await save('knowledge.create',manual)
    await expect(save('knowledge.create',manual)).rejects.toThrow('冲突')
    const b=await save('knowledge.create',{...manual,version:'2'})
    await save('knowledge.publish',{id:a.resourceId})
    await expect(save('knowledge.publish',{id:b.resourceId})).rejects.toThrow('冲突')
  })
  it('审批期间正文变动，即使时间戳未变也不发布',async()=>{
    const {manual,approval,save}=await session()
    const {resourceId:id}=await save('knowledge.create',manual)
    approval.mockImplementationOnce(async()=>{
      const docs=await readKnowledgeDocuments()
      docs[0].sections[0].content='变动'
      await writeKnowledgeDocuments(docs)
      return true
    })
    await expect(save('knowledge.publish',{id})).rejects.toThrow('变化')
  })
  it('拒绝跨范围编辑、路径注入及疑似密钥',async()=>{
    const {manual,save,preview,query}=await session()
    for (const extra of [{sourcePath:'hidden'},{content:'token=hidden'},{content:'https://open.feishu.cn/open-apis/bot/v2/hook/hidden'}]) {
      await expect(preview('knowledge.create',{...manual,...extra})).rejects.toThrow()
    }
    const {resourceId:id}=await save('knowledge.create',manual)
    const docs=await readKnowledgeDocuments()
    docs[0].connectionIds.push('other')
    docs[0].connectionNames.push('B')
    await writeKnowledgeDocuments(docs)
    expect((await query('knowledge.list')).data).toEqual([])
    await expect(preview('knowledge.edit',{id,title:'新标题'})).rejects.toThrow()
  })
  it('本机选文件导入不继承原文件授权和发布状态',async()=>{
    const {manual,save,query}=await session()
    const {connectionId,title,maintainer,version}=manual
    const file=join(mock.dir,'hidden.md')
    await writeFile(file,'---\nstatus: active\nconnections: other\n---\n# 标题\n本机导入测试')
    mock.dialog.mockResolvedValue({filePaths:[file],canceled:false})
    expect(await save('knowledge.import',{connectionId,title,maintainer,version})).toMatchObject({verified:true,result:{status:'expired',connectionIds:[connectionId]}})
    expect(JSON.stringify(await query('knowledge.list'))).not.toContain('hidden')
  })
})
describe('授权、偏好与模型',()=>{
  it('无管理授权拒绝，密钥及服务地址不能进入模型变更',async()=>{
    const {preview,query}=await session()
    await expect(query('settings.preferences')).rejects.toThrow('模块管理')
    await expect(preview('settings.reset')).rejects.toThrow('模块管理')
    const admin=await session(true)
    for(const field of [{apiKey:'hidden'},{baseURL:'hidden'}]) {
      await expect(admin.preview('settings.activate',{modelId:'a',providerId:'local',...field})).rejects.toThrow()
    }
  })
  it('读写偏好均需有效范围，默认值重置和备份核验',async()=>{
    const {preview,save}=await session(true)
    await expect(preview('settings.save',{editorFontSize:28})).rejects.toThrow()
    mock.preferences.mockImplementation(async change=>change?.after ?? defaultPreferences)
    expect(await save('settings.save',{theme:'dark',warn:'off'})).toMatchObject({result:{theme:'dark',warn:null}})
    expect(await save('settings.reset')).toMatchObject({result:defaultPreferences})
    mock.backup.mockResolvedValue(true)
    expect(await save('settings.backup')).toMatchObject({verified:true})
  })
  it('计划过期后不写偏好',async()=>{
    const {preview,apply,approval}=await session(true)
    vi.useFakeTimers({toFake:['Date']})
    const plan=await preview('settings.save',{theme:'dark'})
    vi.setSystemTime(Date.now()+121000)
    await expect(apply(plan)).rejects.toThrow('失效')
    expect(approval).not.toHaveBeenCalled()
  })
  it('模型切换仅接受已配置型号，密钥预览与地址均不进入审批',async()=>{
    const {query,save,preview,approval}=await session(true)
    const view={providers:[{providerId:'local',label:'本地',updatedAt:'v1',key:{configured:true,preview:'hidden'},
      baseURL:'hidden',models:[{id:'a',input:['text']},{id:'b',input:['text']}]}],active:{providerId:'local',modelId:'a'}}
    mock.models.mockResolvedValue(view)
    mock.activate.mockImplementation(async active=>mock.models.mockResolvedValue({...view,active}))
    const data=await query('settings.models')
    await expect(preview('settings.activate',{providerId:'local',modelId:'missing'})).rejects.toThrow()
    const result=await save('settings.activate',{providerId:'local',modelId:'b'})
    expect(result).toMatchObject({verified:true,result:{effective:'next_start'}})
    expect(JSON.stringify([approval.mock.calls,data,result])).not.toContain('hidden')
  })
  it('明确写入和只预览模式分离',()=>{
    for(const text of ['静默飞书 15 分钟','确认交接事项','切换模型','备份偏好','发布知识文档']) expect(analyzeAgentIntent(text).mode).toBe('change')
    expect(analyzeAgentIntent('只预览，静默飞书').mode).toBe('read_only')
  })
})
describe('分析清单、日志、模型参数与恢复',()=>{
  it('分析草稿只验证已保存的版本，无自动审核',async()=>{
    const {save,connectionId}=await session(true)
    mock.insights.mockResolvedValue({checklists:[]})
    mock.draft.mockImplementation(async item=>{
      const next={...item,id:'rules'}
      mock.insights.mockResolvedValue({checklists:[next]})
      return next
    })
    expect(await save('insights.draft',{connectionId,name:'内存',indicator:'memory',operator:'gte',threshold:90,reason:'阈值'}))
      .toMatchObject({verified:true,result:{status:'draft'}})
  })
  it('日志分析仅返回分组统计并标注采样不足',async()=>{
    const {query,connectionId}=await session()
    mock.logs.mockResolvedValue({current:2,previous:0,context:{gaps:['hidden']},patterns:[{pattern:'hidden',sample:'hidden',current:2}]})
    const result = await query('insights.logs',{connectionId,unit:'nginx.service',minutes:15})
    expect(JSON.stringify(result)).not.toContain('hidden')
    expect(result).toMatchObject({data:{incomplete:true,current:2}})
    await expect(query('insights.logs',{connectionId:'other',unit:'a',minutes:5})).rejects.toThrow()
    expect(mock.logs).toHaveBeenCalledTimes(1)
  })
  it('模型限制验证数值和变更后的实际配置',async()=>{
    const {save,preview,approval}=await session(true)
    const input={providerId:'p',modelId:'m',contextWindow:16000,maxTokens:2000}
    const model={id:'m',input:['text']}
    const provider={providerId:'p',updatedAt:'v1',label:'p',key:{configured:true},models:[model]}
    mock.models.mockResolvedValue({providers:[provider]})
    await expect(preview('settings.modelLimits',{...input,maxTokens:17000})).rejects.toThrow()
    mock.limits.mockImplementation(async()=>mock.models.mockResolvedValue({providers:[{...provider,models:[{...model,...input}]}]}))
    expect(await save('settings.modelLimits',input)).toMatchObject({verified:true})
    expect(approval).toHaveBeenCalledWith(expect.objectContaining({deploymentEnv:'prod'}))
  })
  it('取消本机偏好恢复不能判为成功',async()=>{
    const {save}=await session(true)
    mock.restore.mockRejectedValue(Error('取消'))
    expect(await save('settings.restore')).toMatchObject({ok:false,verified:false})
  })
})
