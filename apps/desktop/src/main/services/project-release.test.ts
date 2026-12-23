import {beforeEach,expect,it,vi} from 'vitest'
import type { DeployDetail,ReleaseApplication } from '../../shared/api'
import type { ProjectAuth } from './project-release.model'
import type { ProjectRequest,ProjectPlan,ProjectReport } from '../../shared/contracts/project-release'
import { projectHistory } from '../models/project-release.repository'
import { getReleaseRecord,readReleaseRecords } from '../models/release.repository'
import { planProject,executeProject,verifyProject,projectTargets,requestClusterTicket } from './project-release.service'
import { saveReleaseApplication,approveReleaseTicket,listReleaseTickets,createReleaseTicket,saveReleaseFreezeWindow } from './release.service'
import { createProjectTools } from '../ai/mcp/tools/project.tools'
import { createToolContext } from '../ai/mcp/tools/context'
import { withDeploymentLock } from './deployment-lock'

const state=vi.hoisted(()=>({
  db:new Map<string,unknown>(),deploys:[] as DeployDetail[],hosts:[{id:'h',name:'host',type:'ssh',env:'test',updatedAt:'r'}],
  mode:'ok',gate:'allow',observed:[] as string[],audit:vi.fn(),run:vi.fn(),now:0
}))
vi.mock('electron',()=>({app:{getPath:()=>'.'}}))
vi.mock('../models/json-file',()=>({
  readJsonFile:async(p:string,d:unknown)=>structuredClone(state.db.get(p)??d),
  writeJsonFile:async(p:string,v:unknown)=>state.db.set(p,JSON.parse(JSON.stringify(v)))
}))
vi.mock('../ai/audit',()=>({appendAiAudit:state.audit,summarizeAuditArgs:JSON.stringify}))
vi.mock('../models/connection.repository',()=>({readConnections:async()=>structuredClone(state.hosts)}))
vi.mock('./deployment-plan.service',()=>({verifyDeployment:async()=>({ok:true,summary:'live'})}))
vi.mock('../models/deploy.repository',()=>({listDeployRecords:async()=>state.deploys}))
vi.mock('../models/secret.store',()=>({removeSecret:async()=>{}}))
vi.mock('./release.precheck',()=>({
  runReleasePrecheck:async()=>({gate:state.gate,items:[{label:'磁盘',status:state.gate==='allow'?'pass':'blocked'}]}),
  buildRecoveryPrecheck:()=>({gate:'allow',items:[]})
}))
vi.mock('./release.artifact',()=>({registrySecretId:()=>'',verifyReleaseImages:async()=>[],assertImageDigestsUnchanged:async()=>{}}))
vi.mock('./deploy.service',()=>({
  prepareDeploy:async(input:import('../../shared/api').ComposeDeployInput)=>({previewId:'d',connectionId:'h',connectionName:'host',env:state.hosts[0].env,project:'shop',
    version:state.deploys.length+1,expiresAt:new Date(Date.now()+60000).toISOString(),ports:[],warnings:[],
    images:['app:'+(state.mode==='wrong-tag'?'old':input.env.find(v=>v.key==='IMAGE_TAG')?.value)],contentHash:'hash'}),
  executeDeploy:async(_input:unknown,binding:{planHash:string})=>{
    const id='deploy-'+state.deploys.length
    const fail=state.mode==='health'||state.mode==='double'
    state.deploys.unshift({id,connectionId:'h',project:'shop',version:state.deploys.length+1,targetRevision:'r',
      status:fail?'failed':'succeeded',healthStatus:fail?'failed':'passed',healthFailureConfirmed:fail,
      expectedServices:['api'],planHash:binding.planHash,contentHash:'hash'} as DeployDetail)
    if (state.mode==='health') state.mode='ok'
    return {deployId:id}
  },
  getDeployComposeVersion:async()=> 'archive',
  getDeployDetail:async(id:string)=>state.deploys.find(d=>d.id===id),
  waitForDeploy:async()=>{}
}))
vi.mock('./release.observation',async original=>{
  const actual=await original<typeof import('./release.observation')>()
  return {...actual,startReleaseObservation:(id:string,app:ReleaseApplication,deps:import('./release.observation').ObservationDeps)=>
    actual.startReleaseObservation(id,app,{...deps,now:()=>state.now,sleep:async ms=>{state.now+=ms},
      connect:async()=>({end:()=>{}} as import('ssh2').Client),
      listComposePs:async()=>{
        state.observed.push((await getReleaseRecord(id)).status)
        if (state.mode==='disconnect') throw Error('credential-should-be-hidden')
        return [{service:state.mode==='missing'?'other':'api',image:'app:v1',state:'running',health:'healthy',exitCode:0}]
      },
      listContainers:async()=>[{project:'shop',id:'sample',name:'api'}] as import('../../shared/api').DockerContainerInfo[],
      readLogs:async()=>state.mode==='logs'?'ERROR credential-should-be-hidden':'ok'
    })}
})
vi.mock('./k8s-graph-targets',()=>({
  clearGraphCache:vi.fn(),
  projectClusters:async()=>[{id:'file/K',source:'kubeconfig',name:'kube',env:state.hosts[0].env,namespace:'ns'}],
  infraTargets:async()=>[{type:'k8s',id:'file/K',context:'ctx',scope:'ns',endpoint:'https://test',writable:true,env:state.hosts[0].env}],
  infraRunner:()=>state.run
}))
vi.mock('node:timers/promises',()=>({setTimeout:async(ms:number)=>{state.now+=ms}}))
let request:ProjectRequest
const approve=vi.fn(async()=>true)
const auth:ProjectAuth={origin:'ui',owner:'1',signal:new AbortController().signal,check:()=>{},approve}
const plan=()=>planProject(request,auth)
const apply=(p:ProjectPlan)=>executeProject(p.planId,p.planHash,auth)
const release=async(version:string)=>{
  request.version=version
  return apply(await plan())
}
async function setup(env:'prod'|'test'='test') {
  state.hosts[0].env=env
  const app=await saveReleaseApplication({name:'商城',description:'',connectionId:'h',env,project:'shop',
    composeContent:'services:\n  api:\n    image: app:${IMAGE_TAG}\n',envVars:[{key:'VALUE',value:'never-export'}],
    health:{type:'compose',windowMs:60000,intervalMs:3000},artifactEnvKey:'IMAGE_TAG',autoRollback:true,
    webhookProd:false,tagPatterns:[],registry:null,verifyImages:false})
  request={targetId:app.id,version:'v1',env,revision:'r'}
}
beforeEach(async()=>{
  vi.restoreAllMocks()
  vi.clearAllMocks()
  approve.mockResolvedValue(true)
  state.db.clear();state.deploys=[];state.mode='ok';state.gate='allow';state.observed=[]
  state.hosts[0].updatedAt='r'
  state.now=Date.now()
  await setup()
})
it('stores a linked receipt only after the whole observation window and never includes raw config',async()=>{
  const p=await plan()
  expect(p.steps.find(s=>s.id==='observe')?.dependsOn).toEqual(['health'])
  const r=await apply(p)
  expect(r).toMatchObject({status:'succeeded',samples:7,deployId:'deploy-0'})
  expect(new Set(state.observed)).toEqual(new Set(['running']))
  expect(await getReleaseRecord(r.releaseId!)).toMatchObject({status:'succeeded',projectRunId:r.runId,observation:{status:'passed'}})
  expect(await verifyProject(r.runId,auth)).toMatchObject({planHash:p.planHash,status:'succeeded',recheck:{ok:true}})
  expect(JSON.stringify([p,await projectHistory(),state.audit.mock.calls])).not.toContain('never-export')
  await expect(apply(p)).rejects.toThrow()
})
it('restores a confirmed failure once and observes recovery separately',async()=>{
  await release('v1')
  state.mode='health'
  const r=await release('v2')
  expect(r).toMatchObject({status:'rolled_back',recovery:{deployId:'deploy-2',samples:7}})
  expect((await getReleaseRecord(r.releaseId!)).status).toBe('failed')
  expect((await getReleaseRecord(r.recovery!.releaseId!)).autoRollback).toBe(true)
  expect((await readReleaseRecords())).toHaveLength(3)
})
it('does not recursively retry a failed recovery',async()=>{
  await release('v1')
  state.mode='double'
  expect((await release('v2')).status).toBe('manual_takeover')
  expect(state.deploys).toHaveLength(3)
})
it.each(['missing','logs'])('fails the release for %s even when deployment passed',async mode=>{
  state.mode=mode
  const r=await release('v1')
  expect(r.status).toBe('manual_takeover')
  expect((await getReleaseRecord(r.releaseId!)).status).toBe('failed')
  expect(JSON.stringify([r,await readReleaseRecords()])).not.toContain('credential-should-be-hidden')
})
it('previews a separate manual recovery of the actual predecessor, blocks stale rollback',async()=>{
  await release('v1')
  const r=await release('v2')
  const recovery=await planProject(r.runId,auth)
  expect(recovery.request.version).toBe('v1')
  expect((await apply(recovery)).status).toBe('succeeded')
  await expect(planProject(r.runId,auth)).rejects.toThrow()
  expect(approve).toHaveBeenCalledTimes(3)
})
it('requires an explicit environment and an approved production ticket',async()=>{
  await setup('prod')
  await expect(planProject({...request,env:'test'},auth)).rejects.toThrow()
  await expect(plan()).rejects.toThrow()
  const ticket=await createReleaseTicket({applicationId:request.targetId,imageTag:'v1',reason:'test'})
  await approveReleaseTicket({ticketId:ticket.id,approver:'tester'})
  request.ticketId=ticket.id
  expect((await release('v1')).status).toBe('succeeded')
  expect((await listReleaseTickets())[0].status).toBe('used')
})
it('blocks precheck failures, tampered hashes, mismatched owners and refusal',async()=>{
  state.gate='stop'
  await expect(plan()).rejects.toThrow()
  state.gate='allow'
  const p=await plan()
  await expect(executeProject(p.planId,p.planHash,{...auth,owner:'2'})).rejects.toThrow()
  await expect(apply({...p,planHash:'bad'})).rejects.toThrow()
  approve.mockResolvedValue(false)
  expect((await apply(p)).status).toBe('rejected')
  expect(state.deploys).toHaveLength(0)
})
it('does not auto-rollback on lost observation access even with a previous version',async()=>{
  await release('v1')
  state.mode='disconnect'
  const r=await release('v2')
  expect(r.status).toBe('manual_takeover')
  expect(state.deploys).toHaveLength(2)
  expect(JSON.stringify(await readReleaseRecords())).not.toContain('credential-should-be-hidden')
})
it('checks freeze windows again after approval',async()=>{
  const p=await plan()
  approve.mockImplementationOnce(async()=>{
    const base={weekdays:[0,1,2,3,4,5,6],env:'test' as const,reason:'test',enabled:true}
    await saveReleaseFreezeWindow({...base,startTime:'00:00',endTime:'12:00'})
    await saveReleaseFreezeWindow({...base,startTime:'12:00',endTime:'00:00'})
    return true
  })
  expect((await apply(p)).status).toBe('blocked')
  expect(state.deploys).toHaveLength(0)
})
it('rejects a requested tag that did not resolve into a Compose image',async()=>{
  state.mode='wrong-tag'
  await expect(plan()).rejects.toThrow('请求版本')
})
it('refuses simultaneous use of the deployment lock',async()=>{
  const p=await plan()
  await withDeploymentLock('h',async()=>{
    const result=await apply(p)
    expect(result.status).toBe('blocked')
  })
  expect(approve).not.toHaveBeenCalled()
})
it.each(['revision','expired'])('rechecks %s after approval',async mode=>{
  const p=await plan()
  approve.mockImplementationOnce(async()=>{
    if (mode==='revision') state.hosts[0].updatedAt='r2'
    else vi.spyOn(Date,'now').mockReturnValue(p.expiresAt+1)
    return true
  })
  expect((await apply(p)).status).toBe('blocked')
  expect(state.deploys).toHaveLength(0)
})
it('Agent tools require scope and task permission and bind to connection revision',async()=>{
  const signal=auth.signal
  let blocked=true
  const tools=createProjectTools(createToolContext({scope:()=>new Set(['h']),scopeRevision:()=> 'r',taskSignal:()=>signal,
    requestApproval:approve,audit:vi.fn(),taskWriteBlock:()=>blocked?'只读':null}))
  const call=(name:string,args:Record<string,unknown>)=>tools.find(t=>t.name.endsWith(name))!.handler({connectionId:'h',...args})
  await expect(call('plan',{...request,connectionId:'not-h'})).rejects.toThrow()
  const p=await call('plan',{targetId:request.targetId,env:'test',version:'v1'}) as ProjectPlan
  const binding={planId:p.planId,planHash:p.planHash}
  await expect(call('execute',binding)).rejects.toThrow('只读')
  blocked=false
  const r=await call('execute',binding) as ProjectReport
  expect(await call('verify',{runId:r.runId})).toMatchObject({status:'succeeded'})
})
function kube(env:'prod'|'test'='test'):ProjectRequest {
  return {targetId:'file/K',revision:'file/K',env,version:'app:v2',deployment:'app',uid:'uid',container:'api'}
}
function kubectl(){
  let generation=1
  let image='app:v1'
  let patches=0
  state.run.mockImplementation(async(a:string[])=>{
    if (a[0]==='config') return 'https://test'
    if (a[4]==='patch') {
      patches++
      image=JSON.parse(a[9])[3].value
      generation++
    }
    return JSON.stringify({metadata:{name:'app',namespace:'ns',uid:'uid',generation,resourceVersion:String(generation)},
      spec:{replicas:1,template:{spec:{containers:[{name:'api',image}]}}},
      status:{observedGeneration:generation,replicas:1,updatedReplicas:1,readyReplicas:1,availableReplicas:1}})
  })
  vi.spyOn(Date,'now').mockImplementation(()=>state.now)
  return {drift(){generation++},patches:()=>patches}
}
it('binds local cluster image changes to UID and generation and observes the restored image',async()=>{
  const k=kubectl()
  expect(await projectTargets()).toHaveLength(2)
  const r=await apply(await planProject(kube(),auth))
  expect(r).toMatchObject({generation:2,status:'succeeded',samples:7})
  expect((await verifyProject(r.runId,auth)).recheck?.ok).toBe(true)
  expect((await apply(await planProject(r.runId,auth))).generation).toBe(3)
  expect((await verifyProject(r.runId,auth)).recheck?.ok).toBe(false)
  expect(k.patches()).toBe(2)
})
it('blocks a resource change during Kubernetes approval',async()=>{
  const k=kubectl()
  const p=await planProject(kube(),auth)
  approve.mockImplementationOnce(async()=>{k.drift();return true})
  expect((await apply(p)).status).not.toBe('succeeded')
  expect(k.patches()).toBe(0)
})
it('production Kubernetes ticket binds to image and UID',async()=>{
  await setup('prod')
  kubectl()
  const input=kube('prod')
  input.ticketId=await requestClusterTicket(input,'change',auth)
  await approveReleaseTicket({ticketId:input.ticketId,approver:'tester'})
  await expect(planProject({...input,uid:'other'},auth)).rejects.toThrow()
  expect((await apply(await planProject(input,auth))).status).toBe('succeeded')
  expect((await listReleaseTickets())[0].status).toBe('used')
})
