import { setTimeout as sleep } from 'node:timers/promises'
import type { ProjectRequest,ProjectReport,ProjectSpec } from '../../shared/contracts/project-release'
import type { InfraAction } from '../../shared/infra'
import type { KubectlRunner } from '../connectors/kubectl-runner'
import { assertTicketUsable,assertImageTag } from './release.model'
import { listReleaseTickets,consumeReleaseTicket,createReleaseTicket,assertReleaseNotFrozen } from './release.service'
import { digest } from './kube-workload'
import { prepareDeployment,readCluster,verifyDeploymentImage } from './infra.kube'
import { ensure,validateTarget,type InfraTarget } from './infra.model'
import { clearGraphCache,infraRunner,infraTargets,withSshGraph } from './k8s-graph-targets'
import type { Prepared,ProjectAuth } from './project-release.model'
import { VerifiedFailure } from './project-release.model'

type Target=Extract<InfraTarget,{type:'k8s'}>
async function access<T>(spec:ProjectSpec,auth:ProjectAuth,work:(t:Target,run:KubectlRunner)=>Promise<T>) {
  auth.check(spec)
  auth.signal.throwIfAborted()
  if (spec.connectionId) {
    return withSshGraph(spec.connectionId,spec.revision,auth.signal,(t,store,run)=>{
      ensure(t.id===spec.targetId && t.namespace===spec.namespace && t.env===spec.env,'集群引用已变化')
      return work({...store.ref,type:'k8s',id:t.id},run)
    })
  }
  ensure(auth.origin==='ui','Agent 不可访问本机集群')
  const target=(await infraTargets()).find(t=>t.id===spec.targetId)
  ensure(target?.type==='k8s' && target.scope===spec.namespace && target.env===spec.env,'本机集群范围已变化')
  return work(target,infraRunner(target.id))
}
export function checkCluster(report:ProjectReport,auth:ProjectAuth) {
  return access(report.spec,auth,async(t,run)=>{
    const input=action(report.request)
    validateTarget([t],input)
    ensure(report.generation,'缺少已验证代次')
    const ok=await verifyDeploymentImage(t,input,report.generation,run)
    return {ok,summary:ok?'当前 UID、代次、镜像及可用副本均匹配，未复验业务入口':'未确认全部副本可用'}
  })
}
export function projectWorkloads(spec:ProjectSpec,auth:ProjectAuth) {
  ensure(spec.method==='k8s','请选择集群')
  return access(spec,auth,async(t,run)=>{
    const result=await readCluster(t,{profileId:t.id,kind:'deployments'},run)
    return result.rows.flatMap(row=>row.uid ? (row.containers??[]).map(c=>({
      deployment:row.name,uid:row.uid!,container:c.name,image:c.image
    })) : [])
  })
}
function action(request:ProjectRequest):InfraAction {
  return {profileId:request.targetId,action:'image',name:request.deployment!,container:request.container!,
    uid:request.uid!,image:request.version}
}
function identity(spec:ProjectSpec,request:ProjectRequest) {
  const id='k8s-'+digest([spec,action(request)])
  const tag=request.version.includes('@sha256:') ? request.version.split('@sha256:')[1] : request.version.split(':').at(-1)!
  return {id,tag:assertImageTag(tag)}
}
export async function clusterTicket(spec:ProjectSpec,request:ProjectRequest,reason:string,auth:ProjectAuth) {
  ensure(spec.method==='k8s' && spec.env==='prod','仅接受生产集群目标')
  await access(spec,auth,async target=>{validateTarget([target],action(request))})
  const {id,tag}=identity(spec,request)
  const name=[spec.targetName,spec.namespace,request.deployment,request.container].join(' / ')
  const ticket=await createReleaseTicket({applicationId:id,imageTag:tag,reason:request.version+' · '+reason},
    {id,name,env:spec.env,connectionId:spec.connectionId??spec.targetId,tagPatterns:[]})
  return ticket.id
}
async function ticketCheck(spec:ProjectSpec,request:ProjectRequest) {
  if (spec.env!=='prod') return
  const {id,tag}=identity(spec,request)
  const ticket=(await listReleaseTickets(id)).find(t=>t.id===request.ticketId)
  assertTicketUsable(ticket??null,id,tag)
}
export async function prepareCluster(spec:ProjectSpec,request:ProjectRequest,auth:ProjectAuth,prior?:ProjectReport):Promise<Prepared> {
  const input=action(request)
  async function inspect(t:Target,run:KubectlRunner) {
    validateTarget([t],input)
    const plan=await prepareDeployment(t,input,undefined,run)
    if (prior) ensure(prior.generation && prior.generation===plan.initialGeneration &&
      plan.change.before===prior.request.version,'Deployment 已发生变化，禁止覆盖')
    return {plan,key:digest([t,plan.patch])}
  }
  if (!prior) await ticketCheck(spec,request)
  const {plan,key}=await access(spec,auth,inspect)
  return {
    binding:key,expiresAt:Date.now()+120000,windowSec:60,
    precheck:'已核对命名空间、写权限、Deployment UID 和资源版本',
    artifacts:[request.deployment+' / '+request.container,plan.change.before+' → '+plan.change.after],
    previous:prior?undefined:{version:plan.change.before},autoRollback:false,
    async apply(ctx) {
      return access(spec,ctx.auth,async(t,run)=>{
        const fresh=await inspect(t,run)
        ensure(key===fresh.key,'审批后集群资源已变化，请重新规划')
        await assertReleaseNotFrozen(spec.env)
        if (!prior) await ticketCheck(spec,request)
        ctx.check()
        if (spec.env==='prod' && !prior) await consumeReleaseTicket({ticketId:request.ticketId!,id:ctx.report.runId})
        ctx.check()
        try {
          ensure(Date.now()<ctx.report.expiresAt,'集群计划已过期')
          await fresh.plan.apply(generation=>ctx.phase('health','已提交条件补丁，核对代次与副本可用状态',{generation}))
          const receipt={generation:fresh.plan.generation,samples:0}
          const deadline=Date.now()+60000
          for (;;) {
            ctx.check()
            if (!await fresh.plan.verify()) throw new VerifiedFailure('观察窗口内副本未保持就绪')
            receipt.samples++
            await ctx.phase('observe','Deployment 第 '+receipt.generation+' 代，就绪采样 '+receipt.samples+' 次',receipt)
            const remaining=deadline-Date.now()
            if (remaining<=0 && receipt.samples>=2) break
            await sleep(Math.max(1,Math.min(10000,remaining)),undefined,{signal:ctx.auth.signal})
          }
          return receipt
        } finally { clearGraphCache() }
      })
    }
  }
}
