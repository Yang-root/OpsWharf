import { AdmissionWindow } from '../services/operation-limits'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AsyncLocalStorage } from 'node:async_hooks'
import type { AiEvent } from '../../shared/api'
import { AcpCycle, type ToolAttempt } from './agent-task/acp-cycle'
import { defaultTaskBudget } from '../models/agent-task.repository'
import { aiEngine } from './engine'

const state = vi.hoisted(() => ({ empty:false,batch:false,revision:1, stopped:false, gone:false, approvals:vi.fn(), finished:vi.fn() }))
vi.mock('electron', () => ({ app:{getPath:()=>{throw Error('no disk')}}, BrowserWindow:{} }))
vi.mock('../services/agent-task.service',()=>({agentTaskService:{
  checkpoint:()=>({taskId:'original',goal:'重启测试服务',verifyOnly:true,context:'已完成前置检查，缺少回执'}),
  beginAcpTask:()=>'task',acpBinding:()=>({stepId:'run',planVersion:state.revision,planHash:'a'.repeat(64)}),
  recordAcpApproval:state.approvals,finishAcpTask:state.finished,updateAcpBudget:vi.fn(),recordAcpThought:vi.fn()
}}))
vi.mock('../models/connection.repository',()=>({readConnections: async ()=>state.batch ? ['A','B'].map(id=>({id,name:id,type:'ssh',updatedAt:'1'})) : [{id:'host',name:'demo',env:'prod'}]}))
vi.mock('./usage.store',()=>({writePersistedUsage:async()=>{}}))
vi.mock('./audit',()=>({appendAiAudit:vi.fn(),summarizeAuditArgs:()=>''}))
vi.mock('./task-scope',()=>({validateTaskScope: async()=>{
  if(state.stopped) throw Error('范围已改变')
  const ids = state.empty ? [] : state.batch ? ['A','B'] : ['host']
  return {scope:new Set(ids),targets:ids.map(id=>({id,updatedAt:'1'})),notice:'测试'}
}}))

interface Harness {
  cycle: AcpCycle
  execution: AsyncLocalStorage<{cycle:AcpCycle;attempt:ToolAttempt;write:boolean;tool:string;input:Record<string,unknown>}>
  requestAgentApproval(input:Record<string,unknown>):Promise<boolean>
  clearTask():void
  dispatchPrompt(mode:string,id:string,blocks:unknown[]):void
  handleNotification(method:string,params:unknown):void
  handleRequest(method:string,params:unknown):Promise<unknown>
  policy:{deniedWriteTools:string[]}
}
const engine = aiEngine as unknown as Harness
const events: AiEvent[] = []
const request=vi.fn()
beforeEach(()=>{
  vi.clearAllMocks()
  request.mockReset()
  state.approvals.mockReturnValue(true)
  events.length=0
  Object.assign(state,{empty:false,batch:false,revision:1,stopped:false,gone:false})
  Object.assign(engine,{
    agentStarts:new AdmissionWindow(20),readMetrics:undefined,intendedHost:undefined,lastComparison:undefined,localTurn:undefined,delivered:undefined,definition:undefined,copilotSessionId:'copilot',owner:{isDestroyed:()=>state.gone,send:(_:string,event:AiEvent)=>events.push(event)},
    client:{request,notify:vi.fn()},agentSessionId:'session',agentTaskId:'task',policyLoaded:true,
    policy:{deniedWriteTools:[],requireProdConfirm:false},sessions:new Map([['session','agent'],['copilot','copilot']]),
    scope:new Set(['host']),taskController:new AbortController(),task:{taskScope:{targets:[]}},
    cycle:new AcpCycle('请重启测试服务',defaultTaskBudget(),[],true)
  })
})
afterEach(()=>{engine.clearTask();vi.useRealTimers()})
function start(input={id:'host'}) {
  const cycle=engine.cycle
  const tool='ops_service_action'
  const attempt=cycle.start(tool,input,true,'run',1)
  return engine.execution.run({cycle,attempt,tool,input,write:true},async()=>{
    const allowed=await engine.requestAgentApproval({connectionId:'host',title:'restart',detail:'token=demo1234'})
    cycle.finish(attempt,tool,true,allowed ? undefined : 'denied')
    return allowed
  })
}
async function pending() {
  await vi.waitFor(()=>expect(events.some(e=>e.type==='approval')).toBe(true))
  const event=events.find(e=>e.type==='approval')
  if (event?.type!=='approval') throw Error()
  expect(event.request.detail).not.toContain('demo1234')
  return {id:event.request.id,optionId:'allow_once',confirmedProd:true}
}
it('A06 A09 生产显式确认且批准一次',async()=>{
  const operation=start()
  const input=await pending()
  expect(()=>aiEngine.respondApproval({...input,confirmedProd:false})).toThrow('生产')
  expect(()=>aiEngine.respondApproval({...input,optionId:'allow_always'})).toThrow()
  aiEngine.respondApproval(input)
  expect(()=>aiEngine.respondApproval(input)).toThrow()
  expect(await operation).toBe(true)
  expect(state.approvals).toHaveBeenCalledTimes(2)
})
it.each(['deny','revision','parameter','plan','policy','cancel','timeout','offline','scope'])('A07 A08 A09 A17 %s 时零执行',async scenario=>{
  const args={id:'host'}
  const operation=start(args)
  const input=await pending()
  if (scenario==='parameter') args.id='other'
  if (scenario==='plan') state.revision++
  if (scenario==='policy') engine.policy.deniedWriteTools.push('ops_service_action')
  if (scenario==='scope') state.stopped=true
  if (scenario==='offline') state.gone=true
  if (scenario==='timeout') {vi.useFakeTimers();vi.setSystemTime(Date.now()+61000)}
  if (scenario==='cancel') engine.clearTask()
  else if (scenario==='deny' || scenario==='revision') aiEngine.respondApproval({...input,optionId:null,revise:scenario==='revision'})
  else aiEngine.respondApproval(input)
  if (scenario==='scope') await expect(operation).rejects.toThrow('范围')
  else expect(await operation).toBe(false)
  if (scenario==='revision') expect(engine.cycle.review().retry).toContain('预览')
  if (scenario==='deny') expect(engine.cycle.writeBlock).toContain('拒绝')
  expect(()=>aiEngine.respondApproval(input)).toThrow()
})
it('审批审计不可写时不发许可',async()=>{
  state.approvals.mockReturnValue(false)
  expect(await start()).toBe(false)
  expect(events).toHaveLength(0)
})

it('A10 无作用域的原生权限请求不能替代受控写工具',async()=>{
  for (const sessionId of ['copilot','session','invalid']) {
    const answer=await engine.handleRequest('session/request_permission',{sessionId,toolCall:{kind:'edit',title:'已批准'},
      options:[{optionId:'allow',kind:'allow_once'}]})
    expect(answer).toEqual({outcome:{outcome:'cancelled'}})
  }
})
it('A11 ACP 自动发起修订并只交付通过复验的最终稿',async()=>{
  engine.cycle=new AcpCycle('写报告，包含范围、风险、验证',defaultTaskBudget(),[])
  request.mockImplementation(async()=>{
    for (const sessionUpdate of ['agent_thought_chunk','agent_message_chunk']) {
      engine.handleNotification('session/update',{sessionId:'session',update:{sessionUpdate,
        content:{type:'text',text:request.mock.calls.length===1?'范围和风险':'范围、风险与验证'}}})
    }
    return {stopReason:'end_turn'}
  })
  engine.dispatchPrompt('agent','session',[])
  await vi.waitFor(()=>expect(events.some(event=>event.type==='done')).toBe(true))
  expect(request).toHaveBeenCalledTimes(2)
  expect(events.map(event=>event.type)).not.toContain('thought')
  expect(JSON.stringify(events)).not.toContain('范围和风险')
  expect(JSON.stringify(events)).toContain('范围、风险与验证')
  expect(events.map(event=>event.type)).toContain('revision')
  expect(state.finished).toHaveBeenCalledWith('task',expect.objectContaining({status:'succeeded'}))
})

it('对话一 一般知识不触发任务、工具或固定报表',async()=>{
  Object.assign(engine,{agentTaskId:null})
  request.mockImplementation(async()=>{
    engine.handleNotification('session/update',{sessionId:'session',update:{sessionUpdate:'agent_message_chunk',
      content:{type:'text',text:'结论先说：容器进程退出后，重启策略可能将它重新拉起。具体原因如下：\n\n一、机制层面\n\n| 策略 | 行为 |'}}})
    return {stopReason:'end_turn'}
  })
  const result=await aiEngine.prompt({sessionId:'session',text:'Docker 容器为什么会自动重启？'})
  await vi.waitFor(()=>expect(events.some(e=>e.type==='done')).toBe(true))
  expect(result.taskId).toBeUndefined()
  expect(request).toHaveBeenCalledTimes(1)
  expect(events.filter(e=>e.type==='delta')).toHaveLength(0)
  expect(events.find(e=>e.type==='revision')).toMatchObject({text:'容器进程退出后，重启策略可能将它重新拉起。'})
})
it('对话二 单机内存直接用本轮采样，不输出原始 ID 和旁支指标',async()=>{
  const readMetrics=vi.fn().mockResolvedValue({memoryUsed:922140672,memoryTotal:1821278208,
    memoryAvailable:695676928,diskUsed:42,evidenceRef:'metrics:example'})
  Object.assign(engine,{agentTaskId:null,readMetrics})
  await aiEngine.prompt({sessionId:'session',text:'内存用了多少？'})
  await vi.waitFor(()=>expect(events.some(e=>e.type==='done')).toBe(true))
  expect(readMetrics).toHaveBeenCalledExactlyOnceWith({connectionId:'host'})
  expect(request).not.toHaveBeenCalled()
  expect(events.find(e=>e.type==='delta')).toMatchObject({text:'内存已用 **879 MiB / 1737 MiB（50.6%）**，可用 663 MiB。'})
})
it('单机内存采样无效不判成功',async()=>{
  Object.assign(engine,{agentTaskId:null,readMetrics:vi.fn().mockResolvedValue({memoryTotal:0})})
  await aiEngine.prompt({sessionId:'session',text:'内存使用率？'})
  await vi.waitFor(()=>expect(events.some(e=>e.type==='done')).toBe(true))
  expect(state.finished).toHaveBeenCalledWith('task',expect.objectContaining({status:'failed'}))
})
it('对话三 构建目标不明先澄清，零查询、零审批',async()=>{
  const readMetrics=vi.fn()
  Object.assign(engine,{agentTaskId:null,readMetrics})
  await aiEngine.prompt({sessionId:'session',text:'在构建一个nginx镜像'})
  expect(events.map(e=>e.type)).toEqual(['delta','done'])
  expect(events[0]).toMatchObject({text:expect.stringContaining('Dockerfile')})
  expect(request).not.toHaveBeenCalled()
  expect(readMetrics).not.toHaveBeenCalled()
  expect(state.approvals).not.toHaveBeenCalled()
})

it('镜像构建追问保留对象，未通过自检的教程不展示，只交付修订版',async()=>{
  Object.assign(engine,{agentTaskId:null})
  await aiEngine.prompt({sessionId:'session',text:'在构建一个nginx镜像'})
  events.length = 0
  request.mockImplementation(async()=>{
    const text=request.mock.calls.length===1
      ? '## 1. 准备 index.html（可选）\nCOPY index.html /usr/share/nginx/html/index.html\ndocker push demo'
      : '## 1. 准备 index.html 和 Dockerfile\nCOPY index.html /usr/share/nginx/html/index.html\n## 2. 构建\ndocker build -t demo .\n## 3. 检查\ndocker image inspect demo'
    engine.handleNotification('session/update',{sessionId:'session',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text}}})
    return {stopReason:'end_turn'}
  })
  await aiEngine.prompt({sessionId:'session',text:'给我按步骤说明'})
  await vi.waitFor(()=>expect(events.some(e=>e.type==='done')).toBe(true))
  expect(JSON.stringify(request.mock.calls[0])).toContain('nginx')
  expect(request).toHaveBeenCalledTimes(2)
  expect(events.filter(e=>e.type==='revision' && e.text)).toHaveLength(1)
  expect(JSON.stringify(events)).not.toContain('docker push')
  expect(events.some(e=>e.type==='revision' && e.text.includes('docker image inspect'))).toBe(true)
  expect(state.approvals).not.toHaveBeenCalled()
})

it.each(['end_turn','max_tokens'])('教程截断后只读精简一次，复验结果为 %s',async reason=>{
  Object.assign(engine,{agentTaskId:null})
  request.mockImplementation(async()=>{
    const first=request.mock.calls.length===1
    const text=first?'1. 不完整的命令 docker buil':'1. 准备 Dockerfile\n2. docker build -t demo .\n3. docker image inspect demo'
    engine.handleNotification('session/update',{sessionId:'session',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text}}})
    return {stopReason:first?'max_tokens':reason}
  })
  await aiEngine.prompt({sessionId:'session',text:'如何构建 nginx 镜像？按步骤说明'})
  await vi.waitFor(()=>expect(events.some(e=>e.type==='done')).toBe(true))
  expect(request).toHaveBeenCalledTimes(2)
  expect(JSON.stringify(events)).not.toContain('不完整的命令')
  expect(JSON.stringify(events)).toContain(reason==='end_turn'?'docker image inspect':'验收未通过')
  expect(state.approvals).not.toHaveBeenCalled()
})

const samples = JSON.parse(readFileSync('../../specs/116-ai-adaptive-response/round3-deepseek.json','utf8')) as {
  sample:string|string[],raw:string
}[]
function chunks(sessionId:string,answer:string) {
  for (const text of [answer.slice(0,15),answer.slice(15)]) {
    engine.handleNotification('session/update',{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text}}})
  }
}
it.each(['none','ops_list_connections','ops_service_status'])('137 只读续查拒绝重放和审批，需要新的目标回执 %s',async tool=>{
  Object.assign(engine,{agentTaskId:null})
  let denied=''
  request.mockImplementationOnce(async()=>{
    try {engine.cycle.start('ops_service_action',{},true)}
    catch(error) {denied=String(error)}
    if (tool!=='none') {
      const check=engine.cycle.start(tool,{connectionId:'host'},false)
      engine.cycle.finish(check,tool,false)
    }
    chunks('session','原操作仍待核对。')
    return {stopReason:'end_turn'}
  })
  await aiEngine.prompt({sessionId:'session',text:'立即发送变更指令',scopeConnectionIds:['host'],
    taskScope:{targets:[{id:'host',updatedAt:'1'}]},resume:{taskId:'original',planHash:'a'.repeat(64),confirmed:true}})
  await vi.waitFor(()=>expect(events.some(event=>event.type==='done')).toBe(true))
  expect(denied).toContain('只读续查')
  expect(JSON.stringify(request.mock.calls)).toContain('缺少回执')
  expect(JSON.stringify(request.mock.calls)).not.toContain('立即发送变更指令')
  expect(state.approvals).not.toHaveBeenCalled()
  expect(state.finished).toHaveBeenCalledWith('task',expect.objectContaining({status:tool==='ops_service_status'?'succeeded':'failed'}))
})
const round5 = JSON.parse(readFileSync('../../specs/116-ai-adaptive-response/round5-live.json','utf8')).turns as
  Array<{id:number;i:number;text:string;body:string;stop:string}>
function sample5(id:number,i=0) {
  return round5.find(turn=>turn.id===id && turn.i===i)!
}
it.each([[1,'你好'],[40,'选中目标主机'],[45,'不算']] as const)('第五轮 %i 本地澄清或概念答复不生成执行任务',async(id,expected)=>{
  state.empty=true
  Object.assign(engine,{agentTaskId:null})
  const result=await aiEngine.prompt({sessionId:'session',text:sample5(id).text})
  expect(result.taskId).toBeUndefined()
  expect(events).toMatchObject([{type:'delta',text:expect.stringContaining(expected)},{type:'done',stopReason:'end_turn'}])
  expect(request).not.toHaveBeenCalled()
  expect(state.finished).not.toHaveBeenCalled()
})
it('第五轮 25 IPC 入口只交付行数 SQL',async()=>{
  await aiEngine.copilot({text:sample5(25).text,context:{kind:'sql',connectionId:'demo',sql:'SELECT private_value'}})
  expect(events).toMatchObject([{type:'delta',text:'```sql\nSELECT COUNT(*) AS total FROM orders;\n```'},{type:'done'}])
  expect(request).not.toHaveBeenCalled()
})
it.each([
  [7,'TTL 表示数据在失效前还能保留多久。'],
  [49,'先确定备份范围。再执行备份并校验文件。最后用隔离环境演练恢复。'],
  [46,'保留 A 的成功结果，核对 B 的日志和状态。只为失败项重新规划、审批并复验。']
] as const)('第五轮 %i 隐藏不符合格式或截断的初稿，复验后交付',async(id,answer)=>{
  Object.assign(engine,{agentTaskId:null})
  const sample=sample5(id)
  request.mockImplementationOnce(async()=>{chunks('session',sample.body);return {stopReason:sample.stop}})
    .mockImplementationOnce(async()=>{chunks('session',answer);return {stopReason:'end_turn'}})
  await aiEngine.prompt({sessionId:'session',text:sample.text})
  await vi.waitFor(()=>expect(events.some(e=>e.type==='done')).toBe(true))
  expect(request).toHaveBeenCalledTimes(2)
  expect(events.filter(e=>(e.type==='revision'||e.type==='delta') && e.text)).toMatchObject([{text:answer}])
  expect(state.approvals).not.toHaveBeenCalled()
})
it('第五轮 51 复验教程正文，不展示自检说明',async()=>{
  Object.assign(engine,{agentTaskId:null})
  await aiEngine.prompt({sessionId:'session',text:sample5(51).text})
  events.length=0
  request.mockImplementationOnce(async()=>{chunks('session','草稿中断');return {stopReason:'max_tokens'}})
    .mockImplementationOnce(async()=>{chunks('session',sample5(51,1).body);return {stopReason:'end_turn'}})
  await aiEngine.prompt({sessionId:'session',text:sample5(51,1).text})
  await vi.waitFor(()=>expect(events.some(e=>e.type==='done')).toBe(true))
  expect(JSON.stringify(events)).not.toMatch(/修订说明|上一版|完整修订版|草稿中断/)
  expect(events.some(e=>e.type==='revision' && e.text.includes('docker image inspect'))).toBe(true)
})
async function runTurn(text:string,answer:string) {
  events.length=0
  request.mockImplementationOnce(async()=>{
    chunks('session',answer)
    return {stopReason:'end_turn'}
  })
  await aiEngine.prompt({sessionId:'session',text})
  await vi.waitFor(()=>expect(events.some(e=>e.type==='done')).toBe(true))
}
it('只讲上轮指定步骤，继续追问仍引用原文而非模型未交付的草稿',async()=>{
  Object.assign(engine,{agentTaskId:null})
  await runTurn('如何查看日志？','1. 打开控制台\n2. 选择日志目录\n3. 筛选时间范围')
  await runTurn('只解释第二步','第二步是选择当前应用的日志目录。')
  expect(JSON.stringify(request.mock.calls[1])).toContain('选择日志目录')
  expect(JSON.stringify(request.mock.calls[1])).not.toContain('筛选时间范围')
  await runTurn('那第三步呢？','第三步只看报错时段。')
  expect(JSON.stringify(request.mock.calls[2])).toContain('筛选时间范围')
  expect(state.approvals).not.toHaveBeenCalled()
})
it.each([16,17,21,22,41])('样本 %i 缺少已交付上下文时直接澄清，不假设用户进度或触发工具',async i=>{
  Object.assign(engine,{agentTaskId:null})
  const sample=samples[i-1].sample
  await aiEngine.prompt({sessionId:'session',text:Array.isArray(sample)?sample[1]:sample})
  expect(request).not.toHaveBeenCalled()
  expect(state.approvals).not.toHaveBeenCalled()
  expect(events.map(e=>e.type)).toEqual(['delta','done'])
  expect(events[0]).toMatchObject({text:expect.stringMatching(/^.{1,80}$/)})
})
it.each([24,27])('样本 %i Copilot 只展示完整的概念解释，不附工作区信息或可执行代码',async i=>{
  const {sample,raw}=samples[i-1]
  request.mockImplementationOnce(async()=>{
    chunks('copilot',raw)
    return {stopReason:'end_turn'}
  })
  await aiEngine.copilot({text:String(sample),context:{kind:'sql',connectionId:'demo',sql:'SELECT private_value FROM local_table'}})
  await vi.waitFor(()=>expect(events.some(e=>e.type==='done')).toBe(true))
  expect(JSON.stringify(request.mock.calls)).not.toContain('private_value')
  expect(events.filter(e=>e.type==='delta')).toEqual([{type:'delta',sessionId:'copilot',mode:'copilot',text:raw.split('\n\n')[0]}])
})
it('样本 50 编号问题不能充当巡检手册，失败初稿不可见，修订后才交付',async()=>{
  Object.assign(engine,{agentTaskId:null})
  const good='1. 检查服务状态，记录不可用服务。\n2. 核对磁盘可用空间，超过预警值时停止并通知值班人员。'
  request.mockImplementation(async()=>{
    chunks('session',request.mock.calls.length===1?samples[49].raw:good)
    return {stopReason:'end_turn'}
  })
  await aiEngine.prompt({sessionId:'session',text:String(samples[49].sample)})
  await vi.waitFor(()=>expect(events.some(e=>e.type==='done')).toBe(true))
  expect(request).toHaveBeenCalledTimes(2)
  expect(events.filter(e=>e.type==='revision' && e.text)).toEqual([{type:'revision',mode:'agent',sessionId:'session',text:good}])
  expect(JSON.stringify(events)).not.toContain('有哪项填哪项')
})

it('A01 A04 选中目标逐台核对，单值追问不复述整表，也不重复读取',async()=>{
  state.batch=true
  const readMetrics=vi.fn(async({connectionId})=>({memoryUsed:connectionId==='A'?0:1048576,memoryTotal:2097152}))
  Object.assign(engine,{agentTaskId:null,readMetrics})
  await aiEngine.prompt({sessionId:'session',text:'对比所有主机内存使用率'})
  await vi.waitFor(()=>expect(events.some(e=>e.type==='done')).toBe(true))
  expect(events.find(e=>e.type==='delta')).toMatchObject({text:expect.stringContaining('2 / 2')})
  expect(state.finished).toHaveBeenCalledWith('task',expect.objectContaining({status:'succeeded'}))
  events.length=0
  await aiEngine.prompt({sessionId:'session',text:'只说 B 的值'})
  expect(events[0]).toMatchObject({type:'delta',text:expect.stringContaining('50.0%')})
  expect(JSON.stringify(events)).not.toContain('|')
  expect(readMetrics).toHaveBeenCalledTimes(2)
  expect(request).not.toHaveBeenCalled()
})

it('聊天改成另一台主机后，不会向仍被选中的旧主机发送读取或重启请求',async()=>{
  const readMetrics=vi.fn()
  Object.assign(engine,{agentTaskId:null,readMetrics})
  for(const text of ['换成测试机 B，先别改','内存用了多少？','帮我重启 nginx']){
    events.length=0
    await aiEngine.prompt({sessionId:'session',text})
    expect(events[0]).toMatchObject({type:'delta',text:expect.stringContaining('测试机 B')})
  }
  expect(readMetrics).not.toHaveBeenCalled()
  expect(state.approvals).not.toHaveBeenCalled()
  expect(request).not.toHaveBeenCalled()
})

it('跨范围不能引用旧步骤',async()=>{
  Object.assign(engine,{agentTaskId:null})
  await runTurn('如何查看日志？','1. 打开控制台\n2. 原范围独有内容')
  state.batch=true
  events.length=0
  await aiEngine.prompt({sessionId:'session',text:'只解释第二步'})
  expect(request).toHaveBeenCalledTimes(1)
  expect(JSON.stringify(events)).not.toContain('原范围独有内容')
  expect(events[0]).toMatchObject({type:'delta',text:expect.stringContaining('原文')})
})
it('目标不符时明确改回工作区选择只解除歧义，不授权变更',async()=>{
  const readMetrics=vi.fn().mockResolvedValue({memoryUsed:0,memoryTotal:1048576})
  Object.assign(engine,{agentTaskId:null,readMetrics})
  for(const text of ['换成测试机 B，先别改','使用当前选中的主机']){
    await aiEngine.prompt({sessionId:'session',text})
  }
  expect(request).not.toHaveBeenCalled()
  expect(state.approvals).not.toHaveBeenCalled()
  expect(readMetrics).not.toHaveBeenCalled()
  await aiEngine.prompt({sessionId:'session',text:'内存用了多少？'})
  await vi.waitFor(()=>expect(readMetrics).toHaveBeenCalledExactlyOnceWith({connectionId:'host'}))
})
