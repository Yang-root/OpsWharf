import { randomUUID } from 'node:crypto'
import type { Environment } from '../../shared/api'
import type { KubectlRunner } from '../connectors/kubectl-runner'
import { readConnections } from '../models/connection.repository'
import { readLb, saveLb, type LbChange, type LbRun } from '../models/lb.repository'
import { withDeploymentLock } from './deployment-lock'
import { ensure } from './infra.model'
import { withSshGraph } from './k8s-graph-targets'
import { digest } from './kube-workload'
import { backendInputs, makeSpec, tune, type Binding } from './load-balancer.model'
import { installKube, previewKube, restoreKube, verifyKube } from './lb-kube'
import { proxyRequest, renderProxy } from './lb-proxy'

export type LbAction='plan'|'precheck'|'apply'|'status'|'verify'|'adjust'|'rollback'
export interface LbAuth {
  signal:AbortSignal
  revision:(id:string)=>string
  approve:(detail:string,env:Environment,approvalId:string)=>Promise<boolean>
}
type Plan={planId:string;expiresAt:number;change:LbChange;topology:unknown}
const plans=new Map<string,Plan>()

/** 纯只读窥视负载均衡私有计划池：不消费、不续期。 */
export function peekLbPlan(planId: string, planHash: string): {
  planId: string
  planHash: string
  action: 'apply' | 'adjust'
  connectionIds: string[]
  env: Environment
  summary: string
  expiresAt: number
  kind: string
} | null {
  const entry = plans.get(planId)
  if (!entry || entry.expiresAt <= Date.now() || digest(entry) !== planHash) return null
  return {
    planId: entry.planId,
    planHash,
    action: entry.change.parent ? 'adjust' : 'apply',
    connectionIds: entry.change.bindings.map((b) => b.id),
    env: entry.change.bindings[0]?.env ?? 'local',
    summary: summary(entry.change),
    expiresAt: entry.expiresAt,
    kind: entry.change.spec.kind
  }
}
async function resolve(ids:string[],auth:LbAuth) {
  const inventory=await readConnections()
  return ids.map(id=>{
    const revision=auth.revision(id)
    const c=inventory.find(x=>x.id===id)
    ensure(c && c.type==='ssh' && revision && c.updatedAt===revision,'目标不在授权范围或连接已变更')
    return {id,revision,env:c.env,host:c.host}
  })
}
function check(bindings:Binding[],auth:LbAuth) {
  auth.signal.throwIfAborted()
  for(const b of bindings) ensure(auth.revision(b.id)===b.revision,'连接授权已变化')
}
async function validate(c:LbChange,owner:string,auth:LbAuth) {
  ensure(c.bindings[0].id===owner && digest(await resolve(c.bindings.map(b=>b.id),auth))===digest(c.bindings),'连接、环境或目标已变化')
  check(c.bindings,auth)
}

function cluster<T>(c:LbChange,signal:AbortSignal,work:(run:KubectlRunner,key:string)=>Promise<T>) {
  const host=c.bindings[0]
  return withSshGraph(host.id,host.revision,signal,async(t,store,_,run)=>{
    const key=digest(store.ref)
    ensure(!t.readOnly && (!c.kube || c.kube.cluster===key),'集群只读或纳管引用已变更')
    c.spec.target.namespace=t.namespace
    return work(run,key)
  })
}
async function inspect(c:LbChange,auth:LbAuth,initial=false) {
  const {spec,bindings,previous}=c
  check(bindings,auth)
  if(spec.kind==='k8s') {
    return cluster(c,auth.signal,async(run,key)=>{
      const {preview,topology}=await previewKube(run,spec,key)
      if(initial) {
        c.kube=preview
        spec.upstreams=topology.filter(t=>t.address).map(t=>({id:t.name,address:t.address,port:spec.options.targetPort!,
          weight:1,backup:false,disabled:!t.ready}))
      }
      ensure(digest(c.kube)===digest(preview),'集群计划已变化')
      return topology
    })
  }
  const result=await proxyRequest(bindings[0],spec,auth.signal,'inspect','',c.before,c.after,previous)
  ensure(result.ok && /^[a-f0-9]{64}$/.test(result.before) && /^[a-f0-9]{64}$/.test(result.after),'预检未通过')
  if(initial) Object.assign(c,{before:result.before,after:result.after})
  ensure(result.before===c.before && result.after===c.after,'代理配置已漂移')
  if(previous) {
    const latest=await readLb(c.parent!)
    ensure(latest.status==='succeeded' && latest.after===c.before &&
      digest(tune(previous,result.observation,latest.at))===digest(spec),'实测调整建议已变化，请重新预览')
  }
  return result
}
function summary(c:LbChange,restore=false) {
  const {spec,bindings,kube,previous}=c
  const diff=kube?JSON.stringify({replicas:kube.replicas,changes:kube.changes,create:kube.resources}):
    (previous?'旧配置\n'+renderProxy(previous):'新建受管块\n')+'新配置\n'+renderProxy(spec)
  return [restore?'恢复原配置并撤销下列变更':previous?'按连续健康采样调权、摘除或回流':'创建负载均衡入口',
    spec.kind+' · '+bindings[0].env+' · '+bindings[0].host+' · '+(spec.target.namespace??spec.id),
    '影响连接 '+bindings.map(b=>b.id).join(', '),'健康探测 '+spec.healthCheck.type+' '+spec.healthCheck.path,
    kube?'滚动更新可能影响流量。恢复将删除本次创建的入口、HPA 和 PDB，撤销新增字段，恢复原副本数。':
      '监听端口将对外开放，重载可能影响流量。恢复将还原原配置并平滑重载。',
    restore?'恢复失败需人工接管。':'本次审批包含验证失败时的自动恢复，结果未知时人工接管。',diff].join('\n')
}
async function plan(owner:string,input:Record<string,unknown>,auth:LbAuth) {
  let change:LbChange
  if(input.sourceRunId!==undefined) {
    ensure(typeof input.sourceRunId==='string' && Object.keys(input).length===1,'调优只接受原运行编号')
    const prior=await readLb(input.sourceRunId)
    await validate(prior,owner,auth)
    ensure(prior.status==='succeeded' && !prior.kube,'仅支持当前生效的代理，集群由 HPA 自动调节')
    const state=await proxyRequest(prior.bindings[0],prior.spec,auth.signal,'sample','',prior.before,prior.after)
    change={bindings:prior.bindings,spec:tune(prior.spec,state.observation,prior.at),previous:prior.spec,parent:prior.runId,
      before:prior.after,after:''}
  } else {
    const backends=input.kind==='k8s'?[]:backendInputs(input.backends)
    const bindings=await resolve([owner,...backends.map(x=>String(x.connectionId))],auth)
    change={bindings,spec:makeSpec(input,bindings),before:'',after:''}
  }
  const topology=await inspect(change,auth,true)
  check(change.bindings,auth)
  ensure(plans.size<32,'待审批计划过多')
  const p:Plan={planId:randomUUID(),expiresAt:Date.now()+300000,change,topology}
  plans.set(p.planId,p)
  setTimeout(()=>plans.delete(p.planId),300000).unref()
  return {status:'planned',planId:p.planId,planHash:digest(p),expiresAt:p.expiresAt,spec:change.spec,
    action:change.parent?'adjust':'apply',summary:summary(change),topology}
}
async function restore(r:LbRun,signal:AbortSignal,dry=false) {
  if(r.kube) return cluster(r,signal,run=>restoreKube(run,r.spec,r.kube!,r.undo,dry))
  const result=await proxyRequest(r.bindings[0],r.spec,signal,dry?'restoreCheck':'rollback',r.runId,r.before,r.after,r.previous)
  ensure(result.ok && result.status===(dry?'ready':'succeeded'),'代理恢复未确认')
}
async function execute(r:LbRun,auth:LbAuth,rollback:boolean) {
  const {signal}=auth
  const persist=()=>saveLb(r)
  const guard=()=>check(r.bindings,auth)
  guard()
  r.status='pending'
  await persist()
  try {
    guard()
    if(rollback) {
      await restore(r,signal)
      r.status='rolled_back'
    } else if(r.kube) {
      await cluster(r,signal,async run=>{
        await installKube(run,r.spec,r.kube!,r.undo,guard,persist)
        const result=await verifyKube(run,r.spec,r.kube!,r.undo,signal,true)
        r.evidence=result
        ensure(result.ok,'集群未就绪')
      })
      r.status='succeeded'
    } else {
      const result=await proxyRequest(r.bindings[0],r.spec,signal,'apply',r.runId,r.before,r.after,r.previous)
      r.evidence=result
      r.status=result.status==='succeeded' && result.ok && result.after===r.after?'succeeded':
        result.status==='rolled_back'?'rolled_back':'manual_takeover'
    }
  } catch {
    r.status='manual_takeover'
    if(!rollback && r.kube && (r.undo.owned.length || r.undo.patched)) {
      try {
        // A cancelled task must not disable the already approved compensating operation.
        await restore(r,AbortSignal.timeout(180000))
        r.status='rolled_back'
      } catch { /* ambiguous write or drift requires human intervention */ }
    }
  }
  r.at=Date.now()
  const ok=rollback?r.status==='rolled_back':r.status==='succeeded'
  try {
    await persist()
    if(ok && r.parent) {
      const parent=await readLb(r.parent)
      await saveLb({...parent,status:rollback?'succeeded':'superseded',at:r.at})
    }
  } catch { r.status='manual_takeover' }
  const verified=ok && r.status!=='manual_takeover'
  return {ok:verified,verified,runId:r.runId,approvalId:r.approvalId,planHash:r.planHash,
    status:verified?'succeeded':r.status,recovery:r.status==='rolled_back'?'restored':undefined,
    summary:verified?(rollback?'已验证恢复':'发布已验证'):r.status==='rolled_back'?'发布失败，已恢复':'结果未确认，请人工接管'}
}
export async function lbRequest(action:LbAction,owner:string,input:Record<string,unknown>,auth:LbAuth) {
  auth.revision(owner)
  return withDeploymentLock(owner,async()=>{
    if(action==='plan') return plan(owner,input,auth)
    if(action==='status' || action==='verify' || action==='rollback') {
      ensure(typeof input.runId==='string','缺少运行编号')
      const r=await readLb(input.runId)
      await validate(r,owner,auth)
      if(action==='status') return {runId:r.runId,status:r.status==='pending'?'manual_takeover':r.status,spec:r.spec,at:r.at,evidence:r.evidence,parent:r.parent}
      ensure(r.status==='succeeded','仅支持当前成功的运行记录')
      if(action==='verify') return r.kube?
        cluster(r,auth.signal,run=>verifyKube(run,r.spec,r.kube!,r.undo,auth.signal)):
        proxyRequest(r.bindings[0],r.spec,auth.signal,'verify',r.runId,r.before,r.after)
      await restore(r,auth.signal,true)
      check(r.bindings,auth)
      r.approvalId=randomUUID()
      ensure(await auth.approve(summary(r,true),r.bindings[0].env,r.approvalId),'未批准恢复')
      await validate(r,owner,auth)
      return execute(r,auth,true)
    }
    const p=plans.get(String(input.planId))
    ensure(p && p.planId===input.planId && p.expiresAt>Date.now() && digest(p)===input.planHash,'计划过期或哈希不符')
    const c=p.change
    await validate(c,owner,auth)
    if(action==='precheck') return {ok:true,topology:await inspect(c,auth)}
    ensure(action===(c.parent?'adjust':'apply'),'计划类型不符')
    plans.delete(p.planId)
    const topology=await inspect(c,auth)
    const approvalId=randomUUID()
    check(c.bindings,auth)
    ensure(await auth.approve(summary(c)+'\n最新预检 '+JSON.stringify(topology),c.bindings[0].env,approvalId),'未批准负载均衡变更')
    await validate(c,owner,auth)
    ensure(p.expiresAt>Date.now() && digest(p)===input.planHash,'审批期间计划已过期或漂移')
    await inspect(c,auth)
    ensure(p.expiresAt>Date.now(),'复核期间计划已过期')
    return execute({...c,approvalId,planHash:input.planHash,runId:randomUUID(),at:Date.now(),status:'pending',undo:{owned:[]}},auth,false)
  })
}
