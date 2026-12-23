import { expect,it,vi } from 'vitest'
import type { K8sClusterTarget } from '../../shared/contracts/k8s-graph'
import { assertKubectl, type KubectlRunner } from '../connectors/kubectl-runner'
import { collectGraph,graphBatch } from './k8s-graph.service'
import { graphSnapshot,clearGraphCache } from './k8s-graph-targets'

const mocks = vi.hoisted(() => ({run:vi.fn()}))
vi.mock('../connectors/kubectl-runner',async original => ({
  ...await original<typeof import('../connectors/kubectl-runner')>(),localKubectl:mocks.run
}))
vi.mock('../models/k8s-graph-config',()=>({loadImports:async()=>[]}))
vi.mock('../models/connection.repository',()=>({readConnections:async()=>[]}))
vi.mock('./kube.service',()=>({}))
vi.mock('./ssh.service',()=>({}))
vi.mock('electron',()=>({app:{}}))
const target:K8sClusterTarget = {id:'c',name:'test',source:'infra',namespace:'ns',env:'test',readOnly:true}
const resource = (name:string) => ({metadata:{name,namespace:'ns',uid:name}})
const ready = {type:'Ready',status:'True'}
const items:Record<string,unknown[]> = {
  nodes:[{metadata:{name:'a',uid:'1',labels:{'node-role.kubernetes.io/master':''}},status:{conditions:[ready],capacity:{pods:'100'}}},
    {metadata:{name:'b',uid:'2'},status:{conditions:[{type:'Ready',status:'False'},{type:'DiskPressure',status:'True'}]}}],
  pods:[{...resource('sample'),spec:{nodeName:'a',env:['hidden']},status:{phase:'Running',conditions:[ready]}}],
  deployments:[{...resource('app'),spec:{replicas:1},status:{readyReplicas:1}}],
  events:[{...resource('event'),type:'Warning',message:'hidden',reason:'Failed',involvedObject:{kind:'Pod',name:'sample'}}],
  services:[resource('api')]
}
const fixture:KubectlRunner = async args => {
  assertKubectl(['--context=test','--namespace=ns','--server=https://test','--request-timeout=12s',...args])
  if(args[0] === 'version') return '{"serverVersion":{"gitVersion":"v1.31.0"}}'
  if(args[0] === 'top') return 'a 100m 5% 20Mi 10%\nb 99m 35% 90Mi 40%'
  return JSON.stringify({items:items[args[1]]})
}
it('maps role, pressure, namespace, usage and events without object content',async()=>{
  const c = await collectGraph(target,fixture)
  expect(c).toMatchObject({nodesTotal:2,nodesReady:1,controlPlane:1,workers:1,podsReady:1,cpu:20,mem:25,
    version:'v1.31.0',services:['api'],events:[{nodeId:'c/1',reason:'Failed'}],deployments:[{name:'app',state:'1/1'}]})
  expect(c.servers[0]).toMatchObject({id:'c/2',roleKnown:false,ready:'NotReady',conditions:['DiskPressure']})
  expect(c.servers[1]).toMatchObject({podCount:1,podCapacity:100,pods:[{name:'sample',ready:true}]})
  expect(JSON.stringify(c)).not.toContain('hidden')
})
it('keeps unknown metrics and denied or out-of-scope collections distinct from zero',async()=>{
  const c = await collectGraph(target,async a=>{
    if(a[0]==='top') throw Error('hidden')
    if(a[1]==='pods') return '{"items":[{"metadata":{"name":"hidden","namespace":"other"}}]}'
    if(a[1]==='events') return 'malformed'
    return fixture(a)
  })
  expect(c).toMatchObject({status:'degraded',cpu:null,mem:null,metricsAvailable:false,podsTotal:null})
  expect(c.servers[0]).toMatchObject({load:null,podCount:null})
  expect(c.issues.sort()).toEqual(['指标不可用','Pod不可用','事件不可用'].sort())
  expect(JSON.stringify(c)).not.toContain('hidden')
})
it('bounds samples and keeps counts',async()=>{
  const c = await collectGraph(target,async a=>a[1]==='pods' ? JSON.stringify({items:Array(99).fill(items.pods[0])}) : fixture(a))
  expect(c.servers[1].pods).toHaveLength(12)
  expect(c.podsTotal).toBe(99)
})
it('limits concurrent clusters and isolates failures',async()=>{
  let n=0, peak=0
  const snap = await graphBatch(Array.from({length:7},(_,i)=>({...target,id:String(i)})),async t=>{
    peak=Math.max(peak,++n)
    await Promise.resolve()
    n--
    if(t.id==='1') throw Error('hidden')
    return collectGraph(t,fixture)
  })
  expect(peak).toBe(3)
  expect(snap.partial).toBe(true)
  expect(snap.clusters[1].status).toBe('offline')
  expect(snap.clusters[6].nodesTotal).toBe(2)
  expect(JSON.stringify(snap)).not.toContain('hidden')
})
it('coalesces snapshots, verifies the endpoint and supports refresh and invalidation',async()=>{
  for(const key of Object.keys(process.env)) if(key.startsWith('OPSWHARF_K8S_')) vi.stubEnv(key,undefined)
  for(const [k,v] of Object.entries({ENDPOINT:'https://test',CONTEXT:'test',NAMESPACE:'ns',ENV:'test'})) vi.stubEnv('OPSWHARF_K8S_FIX_'+k,v)
  try {
    mocks.run.mockImplementation((a:string[])=> a[0]==='config' ? 'https://test' : fixture(a.slice(4)))
    const [a,b] = await Promise.all([graphSnapshot(),graphSnapshot()])
    expect(a).toBe(b)
    expect(a.clusters[0].nodesTotal).toBe(2)
    expect(await graphSnapshot()).toBe(a)
    vi.useFakeTimers()
    vi.setSystemTime(a.syncedAt+12001)
    const expired=await graphSnapshot()
    expect(expired).not.toBe(a)
    expect(await graphSnapshot(true)).not.toBe(expired)
    clearGraphCache()
    mocks.run.mockResolvedValue('https://other')
    expect((await graphSnapshot()).clusters[0].status).toBe('offline')
  } finally {vi.useRealTimers();vi.unstubAllEnvs();clearGraphCache()}
})
