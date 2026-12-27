import { beforeEach,expect,it,vi } from 'vitest'
import { createToolContext } from './tools/context'
import { createGraphTools } from './tools/k8s-graph.tools'
import { assertKubectl } from '../../connectors/kubectl-runner'
import type { KubeStore } from '../../models/kube.repository'

const mock=vi.hoisted(()=>({connect:vi.fn(),save:vi.fn(async()=>{}),clear:vi.fn()}))
vi.mock('electron',()=>({app:{getPath:()=>'.'}}))
vi.mock('../../services/k8s-graph-targets',()=>({withSshGraph:mock.connect,clearGraphCache:mock.clear}))
vi.mock('../../models/kube.repository',()=>({saveCluster:mock.save}))
const id='ssh/c/id'
const base={connectionId:'c',clusterId:id}
const scale={...base,name:'app',uid:'uid',replicas:3}
const approve=vi.fn(async()=>true)
const audit=vi.fn()
const signal=new AbortController().signal
let revision='r', store:KubeStore, fail=false, patches=0
const metadata={name:'app',namespace:'ns',uid:'uid',generation:1,resourceVersion:'1'}
const container={name:'api',image:'repo:v1'}
const spec={replicas:1,template:{spec:{containers:[container]}}}
function resource(){
  const n=spec.replicas
  return {metadata,spec,status:{observedGeneration:metadata.generation,replicas:n,readyReplicas:n,availableReplicas:n,updatedReplicas:n}}
}
async function scoped(a:string[]) {
  if (a[0]==='top') throw Error('unavailable')
  if (a[0]==='version') return '{"serverVersion":{"gitVersion":"v1"}}'
  if (a[0]==='logs') return 'token=never-log-me\nexample'
  if (a[1]==='nodes') return '{"items":[{"metadata":{"name":"n","uid":"x"}}]}'
  if (a[1]==='deployments') return JSON.stringify({items:[resource()]})
  if (a[1]!=='deployment') return '{"items":[]}'
  if (a[0]==='patch') {
    patches++
    if(fail) throw Error('never-log-me')
    const p=JSON.parse(a[5])
    expect(p.slice(0,3).map((v:{op:string})=>v.op)).toEqual(['test','test','test'])
    if (p[3].path==='/spec/replicas') spec.replicas=p[3].value
    else container.image=p[3].value
    metadata.resourceVersion=String(++metadata.generation)
  }
  return JSON.stringify(resource())
}
async function run(a:string[]) {
  assertKubectl(a)
  return a[0]==='config'?'https://api':scoped(a.slice(4))
}
function call(op:string,args:Record<string,unknown>,blocked=false) {
  const ctx=createToolContext({scope:()=>new Set(['c']),scopeRevision:()=>revision,taskSignal:()=>signal,
    requestApproval:approve,audit,taskWriteBlock:()=>blocked?'只读任务':null})
  return createGraphTools(ctx).find(t=>t.name==='ops_k8s_'+op)!.handler(args)
}
beforeEach(()=>{
  vi.clearAllMocks()
  approve.mockResolvedValue(true)
  revision='r';fail=false;patches=0
  metadata.uid='uid';metadata.resourceVersion='1';metadata.generation=1;spec.replicas=1;container.image='repo:v1'
  store={ref:{connectionId:'c',revision,scope:'ns',env:'prod',context:'ctx',endpoint:'https://api',
    writable:true,k3s:false,fingerprint:'fake'},runs:[]}
  mock.connect.mockImplementation((_id,_revision,_signal,work)=>work({id,name:'demo',env:'prod',namespace:'ns'},store,run,scoped))
})
it('returns live evidence and only actually observed workload and node references',async()=>{
  expect(await call('graph_overview',{connectionId:'c'})).toMatchObject({source:'live',clusterId:id,metricsAvailable:false})
  expect(await call('graph_cluster',base)).toMatchObject({nodes:[{name:'n',id:id+'/x'}]})
  expect(await call('graph_node',{...base,nodeId:id+'/x'})).toMatchObject({nodeId:id+'/x',node:{ready:'Unknown'}})
  expect(await call('graph_events',base)).toMatchObject({events:[]})
  expect(await call('workloads',{...base,kind:'deployments'})).toMatchObject({rows:[{uid:'uid',replicas:1}]})
  expect(JSON.stringify(await call('workload_logs',{...base,pod:'app-1'}))).not.toContain('never-log-me')
  await expect(call('graph_node',{...base,nodeId:'unknown'})).rejects.toThrow()
  await expect(call('workloads',{...base,kind:'secrets'})).rejects.toThrow()
  await expect(call('workload_logs',{...base,pod:'--help'})).rejects.toThrow()
})
it('rejects wrong task scope, unrecognized options, read-only targets and wrong cluster',async()=>{
  await expect(call('scale_deployment',{...scale,connectionId:'other'})).rejects.toThrow()
  await expect(call('scale_deployment',{...scale,patch:'never-log-me'})).rejects.toThrow()
  await expect(call('scale_deployment',scale,true)).rejects.toThrow()
  expect(mock.connect).not.toHaveBeenCalled()
  await expect(call('scale_deployment',{...scale,clusterId:'other'})).rejects.toThrow()
  store.ref.writable=false
  await expect(call('scale_deployment',scale)).rejects.toThrow('只读')
  expect(approve).not.toHaveBeenCalled()
  expect(JSON.stringify(audit.mock.calls)).not.toContain('never-log-me')
})
it.each(['denied','uid','revision','resourceVersion','credential'])('blocks approval drift or refusal %s',async reason=>{
  approve.mockImplementationOnce(async()=>{
    if(reason==='uid') metadata.uid='changed'
    if(reason==='resourceVersion') metadata.resourceVersion='new'
    if(reason==='revision') revision='changed'
    if(reason==='credential') store.ref.fingerprint='changed'
    return reason!=='denied'
  })
  await expect(call('scale_deployment',scale)).rejects.toThrow()
  expect(approve).toHaveBeenCalledOnce()
  expect(patches).toBe(0)
})
it('separately approves and verifies scale, image and latest field rollback',async()=>{
  const first=await call('scale_deployment',scale) as {runId:string}
  expect(first).toMatchObject({status:'succeeded',planHash:expect.any(String)})
  expect(spec.replicas).toBe(3)
  const result=await call('update_image',{...base,name:'app',uid:'uid',container:'api',image:'repo:v2'}) as {runId:string}
  expect(container.image).toBe('repo:v2')
  await expect(call('rollback_deployment',{...base,name:'app',runId:first.runId})).rejects.toThrow()
  await call('rollback_deployment',{...base,name:'app',runId:result.runId})
  expect(container.image).toBe('repo:v1')
  expect(approve).toHaveBeenCalledTimes(3)
  expect(approve).toHaveBeenCalledWith(expect.objectContaining({deploymentEnv:'prod',detail:expect.stringContaining('Deployment/app')}))
  expect(mock.save).toHaveBeenCalledTimes(6)
  expect(mock.clear).toHaveBeenCalledTimes(3)
  expect(JSON.stringify(audit.mock.calls)).not.toContain('repo:v2')
})
it('rejects an expired approval and avoids sending a patch',async()=>{
  vi.useFakeTimers()
  try {
    approve.mockImplementationOnce(async()=>{vi.advanceTimersByTime(300001);return true})
    await expect(call('scale_deployment',scale)).rejects.toThrow('过期')
    expect(patches).toBe(0)
  } finally { vi.useRealTimers() }
})
it('refuses rollback when the approved field has since been modified externally',async()=>{
  const first=await call('scale_deployment',scale) as {runId:string}
  spec.replicas=5
  await expect(call('rollback_deployment',{...base,name:'app',runId:first.runId})).rejects.toThrow('不符')
  expect(approve).toHaveBeenCalledOnce()
  expect(patches).toBe(1)
})
it('does not retry or mark unknown writes as success',async()=>{
  fail=true
  expect(await call('scale_deployment',scale)).toMatchObject({status:'manual_takeover'})
  expect(patches).toBe(1)
  expect(audit).toHaveBeenCalledWith(expect.objectContaining({status:'error'}))
  expect(JSON.stringify(audit.mock.calls)).not.toContain('never-log-me')
})
