import {beforeEach,afterEach,expect,it,vi} from 'vitest'
import {createOpsTools} from './tools'
import {logPlaybooks} from '../../services/log-diagnostics.playbooks'

const mock=vi.hoisted(()=>({read:vi.fn(),connect:vi.fn(),revision:'v1'}))
vi.mock('electron',()=>new Proxy({app:{getPath:()=>'.'}},{get:(t,k)=>Reflect.get(t,k)??{}}))
vi.mock('../../connectors/log-diagnostics.connector',()=>({readLogProbe:mock.read}))
vi.mock('../../services/ssh.service',()=>({resolveSshTarget:mock.connect}))
vi.mock('../../models/connection.repository',()=>({
  readConnections:async()=>['host','other'].map(id=>({id,updatedAt:mock.revision}))
}))
vi.mock('../../services/learning.service',()=>({
  learningContext:async()=>({refs:['experience@1']}),
  learnedRunbooks:async()=>[{id:'learning:ok',version:2,steps:[{tool:'service.status',params:{unit:'no-copy'}}]}]
}))
const input={connectionId:'host',source:'unit',name:'nginx.service',topic:'nginx',keyword:'timeout',pageSize:1}
const raw={lines:['2026-01-01T00:00:00Z timeout one','2026-01-01T00:00:01Z TIMEOUT two','timeout token=private'],
  truncated:false,observedAt:1800000000000,metrics:{},config:{ActiveState:'active'}}
function setup(){
  const ctrl=new AbortController()
  const context={id:'task',scope:new Set(['host','other'])}
  const audit=vi.fn(),requestApproval=vi.fn(async()=>false)
  const tools=createOpsTools({audit,requestApproval,scope:()=>context.scope,scopeRevision:()=> 'v1',
    taskId:()=>context.id,taskSignal:()=>ctrl.signal,taskWriteBlock:()=> '只读'})
  const tool=tools.find(t=>t.name==='ops_log_diagnose')!
  return {tool,audit,requestApproval,ctrl,context,tools}
}
beforeEach(()=>{
  mock.revision='v1'
  mock.read.mockReset().mockResolvedValue(raw)
  mock.connect.mockReset().mockResolvedValue({target:{}})
})
afterEach(()=>vi.useRealTimers())

it('使用已注册只读工具和同范围经验，分页不重复 SSH，审计只留引用',async()=>{
  const {tool,tools,audit,requestApproval}=setup()
  expect(tool.write).toBeFalsy()
  const names=tools.filter(t=>!t.write).map(t=>t.name)
  for (const name of Object.values(logPlaybooks).flat().join(' ').match(/ops_[a-z_0-9]+/g)??[])
    expect(names).toContain(name)
  const first=await tool.handler(input) as {nextCursor:string;evidenceRef:string}
  expect(first).toMatchObject({untrusted:true,readOnly:true,offset:0,logs:[{line:2}],timeline:[{line:2}],
    learning:{refs:['experience@1'],templates:[{id:'learning:ok',checks:['service.status']}]}})
  expect(JSON.stringify(first)).not.toMatch(/private|no-copy/)
  const next={connectionId:'host',cursor:first.nextCursor}
  await expect(tool.handler(next)).resolves.toMatchObject({nextCursor:null,offset:1,logs:[{line:1}],evidenceRef:first.evidenceRef})
  await expect(tool.handler(next)).rejects.toThrow('游标')
  expect(mock.connect).toHaveBeenCalledWith('host','v1')
  expect(mock.read).toHaveBeenCalledTimes(1)
  expect(requestApproval).not.toHaveBeenCalled()
  expect(audit.mock.calls[0][0].args).toContain(first.evidenceRef)
  expect(JSON.stringify(audit.mock.calls)).not.toMatch(/nginx|timeout|private|TIMEOUT/)
})
it.each(['expired','task','connection','scope','revision','cancel'])('游标跨边界 %s 被拒绝',async key=>{
  vi.useFakeTimers()
  const {tool,ctrl,context}=setup()
  const first=await tool.handler(input) as {nextCursor:string}
  if(key==='expired') vi.advanceTimersByTime(120001)
  if(key==='task') context.id='new-task'
  if(key==='scope') context.scope.clear()
  if(key==='revision') mock.revision='v2'
  if(key==='cancel') ctrl.abort()
  await expect(tool.handler({connectionId:key==='connection'?'other':'host',cursor:first.nextCursor})).rejects.toThrow()
  expect(mock.read).toHaveBeenCalledTimes(1)
})
it('目标授权前或采集后修订变化不返回任何片段',async()=>{
  const {tool,audit}=setup()
  await expect(tool.handler({...input,connectionId:'unknown'})).rejects.toThrow('范围')
  await expect(tool.handler({...input,script:'private'})).rejects.toThrow()
  expect(mock.connect).not.toHaveBeenCalled()
  mock.read.mockImplementationOnce(async()=>{mock.revision='v2';return raw})
  await expect(tool.handler(input)).rejects.toThrow('修订')
  expect(JSON.stringify(audit.mock.calls)).not.toMatch(/private|timeout/)
})
it('同连接并发和分钟预算限流',async()=>{
  const {tool}=setup()
  const first=tool.handler(input)
  await expect(tool.handler(input)).rejects.toThrow('限流')
  await first
  for(let i=0;i<11;i++) await tool.handler(input)
  await expect(tool.handler(input)).rejects.toThrow('限流')
  expect(mock.read).toHaveBeenCalledTimes(12)
})
