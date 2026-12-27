import { randomUUID } from 'node:crypto'
import type { Phase,ProjectPlan,ProjectReceipt,ProjectReport,ProjectRequest,ProjectSpec } from '../../shared/contracts/project-release'
import { readConnections } from '../models/connection.repository'
import { projectHistory,saveProject } from '../models/project-release.repository'
import { appendAiAudit } from '../ai/audit'
import { listReleaseApplications,assertReleaseNotFrozen } from './release.service'
import { assertImageTag } from './release.model'
import { ensure,InfraError } from './infra.model'
import { digest } from './kube-workload'
import { withDeploymentLock,DeploymentBusyError } from './deployment-lock'
import { projectClusters } from './k8s-graph-targets'
import { prepareCompose } from './project-compose'
import { prepareCluster,clusterTicket,projectWorkloads,checkCluster } from './project-kube'
import { verifyDeployment } from './deployment-plan.service'
import { steps,VerifiedFailure,type Prepared,type ProjectAuth,type Runtime } from './project-release.model'

export async function projectTargets():Promise<ProjectSpec[]> {
  const [apps,hosts,clusters]=await Promise.all([listReleaseApplications(),readConnections(),projectClusters()])
  const targets:ProjectSpec[]=[]
  for (const app of apps) {
    const host=hosts.find(h=>h.id===app.connectionId && h.type==='ssh' && h.env===app.env)
    if (host) targets.push({targetId:app.id,method:'compose',name:app.name,env:app.env,revision:host.updatedAt,
      connectionId:host.id,targetName:host.name})
  }
  for (const c of clusters) {
    const host=hosts.find(h=>h.id===c.connectionId && h.type==='ssh')
    if (c.connectionId && (!host || host.updatedAt!==c.revision || host.env!==c.env)) continue
    targets.push({targetId:c.id,method:'k8s',name:c.name,env:c.env,revision:c.revision??c.id,
      ...(host && {connectionId:host.id}),targetName:host?.name??c.name,namespace:c.namespace})
  }
  return targets
}

async function resolve(request:Pick<ProjectRequest,'targetId'|'revision'|'env'>,auth:ProjectAuth) {
  const matches=(await projectTargets()).filter(s=>s.targetId===request?.targetId && s.revision===request.revision && s.env===request.env)
  ensure(matches.length===1,'项目目标或环境不存在、重复或已变更，请重新选择')
  const spec=matches[0]
  auth.signal.throwIfAborted()
  auth.check(spec)
  return spec
}
export async function projectContainers(spec:ProjectSpec,auth:ProjectAuth) {
  try { return await projectWorkloads(await resolve(spec,auth),auth) }
  catch { throw new InfraError('无法读取 Deployment，请检查连接与权限') }
}
function validate(request:ProjectRequest,spec:ProjectSpec) {
  const allowed=['targetId','env','revision','version','ticketId']
  if (spec.method==='k8s') allowed.push('deployment','container','uid')
  ensure(Object.entries(request).every(([k,v])=>allowed.includes(k) && typeof v==='string' &&
    v.length<=320 && !!v.trim() && !/[\x00-\x1f\x7f]/.test(v)),'项目发布参数不合法')
  ensure(!request.ticketId || /^[a-zA-Z0-9-]{1,100}$/.test(request.ticketId),'工单编号不合法')
  ensure(!request.uid || /^[\w.-]{1,128}$/.test(request.uid),'资源 UID 不合法')
  if (spec.method==='compose') ensure(assertImageTag(request.version)===request.version,'版本不合法')
  else ensure(request.version && request.container && request.deployment && request.uid,'缺少 Deployment、UID、容器或镜像')
}
export async function requestClusterTicket(input:ProjectRequest,reason:string,auth:ProjectAuth) {
  const spec=await resolve(input,auth)
  validate(input,spec)
  ensure(typeof reason==='string' && reason.trim(),'请填写变更原因')
  return clusterTicket(spec,input,reason.trim(),auth)
}
const lock=(spec:ProjectSpec)=>spec.connectionId??spec.targetId
const pending=new Map<string,{plan:ProjectPlan; prepared:Prepared;owner:string;origin:ProjectAuth['origin']}>()

/** 纯只读窥视项目发布私有计划池：不消费、不续期。 */
export function peekProjectPlan(planId: string, planHash: string): {
  plan: ProjectPlan
  autoRollback: boolean
} | null {
  const entry = pending.get(planId)
  if (!entry || entry.plan.planHash !== planHash || entry.plan.expiresAt <= Date.now()) return null
  return {
    plan: structuredClone(entry.plan),
    autoRollback: entry.plan.autoRollback
  }
}
function hash(plan:ProjectPlan,prepared:Prepared) {
  return digest([{...plan,planHash:''},prepared.binding])
}
function message(err:unknown) {
  if (err instanceof Error && err.message.startsWith('发布已冻结')) return '当前环境处于发布冻结窗口，已停止执行'
  if (err instanceof Error && /^(工单|生产发布必须关联)/.test(err.message)) return '请核对工单的目标、版本、有效期与审批状态'
  return err instanceof InfraError || err instanceof DeploymentBusyError ? err.message.slice(0,220) :
    '未能确认操作，请核对权限、连接、工单、冻结窗口及制品状态'
}
async function prepare(request:ProjectRequest,auth:ProjectAuth,prior?:ProjectReport) {
  const spec=await resolve(request,auth)
  validate(request,spec)
  if (prior) ensure(digest(spec)===digest(prior.spec),'恢复目标已变化')
  await assertReleaseNotFrozen(spec.env)
  const prepared=await (spec.method==='compose'?prepareCompose:prepareCluster)(spec,request,auth,prior)
  ensure(digest(await resolve(request,auth))===digest(spec) && prepared.expiresAt>Date.now(),'预检已失效')
  const plan:ProjectPlan={planId:randomUUID(),planHash:'',spec,request,expiresAt:prepared.expiresAt,
    artifacts:prepared.artifacts,steps:steps(prepared.precheck),windowSec:prepared.windowSec,
    previous:prepared.previous,autoRollback:prepared.autoRollback,rollbackOf:prior?.runId}
  plan.planHash=hash(plan,prepared)
  return {plan,prepared}
}
function recoveryInput(report:ProjectReport) {
  ensure(!report.rollbackOf && report.previous && ['succeeded','manual_takeover'].includes(report.status),'没有可核对的回滚版本')
  const {ticketId:_ticket,...input}=report.request
  return {...input,version:report.previous.version}
}
export async function planProject(input:ProjectRequest|string,auth:ProjectAuth) {
  try {
    const prior=typeof input==='string'?await getReport(input,auth):undefined
    const request=typeof input==='string'?recoveryInput(prior!):structuredClone(input)
    const spec=await resolve(request,auth)
    return await withDeploymentLock(lock(spec),async()=>{
      const entry=await prepare(request,auth,prior)
      ensure(pending.size<48,'待审批计划过多，请稍后重试')
      pending.set(entry.plan.planId,{...entry,owner:auth.owner,origin:auth.origin})
      setTimeout(()=>pending.delete(entry.plan.planId),entry.plan.expiresAt-Date.now()).unref()
      return structuredClone(entry.plan)
    })
  } catch(err) { throw new InfraError(message(err)) }
}

async function getReport(runId:string,auth:ProjectAuth) {
  const row=(await projectHistory()).find(r=>r.runId===runId)
  ensure(row,'项目发布记录不存在')
  auth.check(row.spec)
  return row
}

export async function verifyProject(runId:string,auth:ProjectAuth):Promise<ProjectReport> {
  const row=await getReport(runId,auth)
  if (row.status!=='succeeded') return row
  const {spec}=row
  let result:{ok:boolean;summary:string}
  try {
    ensure(digest(await resolve(row.request,auth))===digest(spec),'目标已变化')
    result=spec.method==='compose'
      ? await verifyDeployment(spec.connectionId!,row.deployId!,spec.revision,auth.signal,row.origin==='agent')
      : await withDeploymentLock(lock(spec),()=>checkCluster(row,auth))
  } catch {
    result={ok:false,summary:'无法复验当前版本，请核对最新部署、连接或资源代次'}
  }
  auth.check(spec)
  return {...row,recheck:{...result,at:Date.now()},summary:'原记录 '+row.summary+' · 现场复验 '+result.summary}
}

export async function executeProject(id:string,planHash:string,auth:ProjectAuth):Promise<ProjectReport> {
  const entry=pending.get(id)
  ensure(entry && entry.origin===auth.origin && entry.owner===auth.owner,'计划不存在、已使用或归属已变化')
  const {plan,prepared}=entry
  const {spec}=plan
  auth.check(spec)
  ensure(planHash===plan.planHash && hash(plan,prepared)===planHash,'计划哈希不匹配')
  pending.delete(id)
  const report:ProjectReport={...structuredClone(plan),origin:auth.origin,runId:randomUUID(),approvalId:randomUUID(),startedAt:Date.now(),
    status:'running',summary:'等待审批'}
  let current:Phase='approval'
  let approved=false
  const check=()=>{auth.signal.throwIfAborted();auth.check(spec)}
  const step=(phase:Phase)=>report.steps.find(s=>s.id===phase)!
  async function phase(id:Phase,evidence:string,receipt?:ProjectReceipt) {
    if (id!==current && step(current).status==='running') step(current).status='passed'
    current=id
    const item=step(id)
    ensure(id==='recovery' || item.dependsOn.every(p=>step(p).status==='passed'),'步骤依赖未完成')
    Object.assign(item,{status:'running',evidence,at:Date.now()})
    if (receipt) Object.assign(report,receipt)
    report.summary=evidence
    await saveProject(report)
  }
  const fresh=async()=>{
    ensure(Date.now()<plan.expiresAt,'计划已过期，请重新预检')
    ensure(digest(await resolve(plan.request,auth))===digest(spec),'目标已变化')
    await assertReleaseNotFrozen(spec.env)
    check()
    ensure(Date.now()<plan.expiresAt,'计划已过期，请重新预检')
  }
  try {
    await withDeploymentLock(lock(spec),async owner=>{
      await fresh()
      await phase('approval','等待本次计划审批')
      approved=await auth.approve(structuredClone(plan),report.approvalId)
      if (!approved) {
        report.status='rejected'
        throw new InfraError('用户拒绝或审批超时，未执行')
      }
      await fresh()
      step('approval').evidence='已批准 · '+report.approvalId
      await phase('deploy','执行已核对的版本 '+plan.request.version)
      const runtime:Runtime={owner,report,check,auth,phase,automatic:false}
      try {
        Object.assign(report,await prepared.apply(runtime))
        ensure(step('observe').status==='running','缺少观察证据')
        check()
        step('observe').status='passed'
        report.status='succeeded'
        report.summary=(plan.rollbackOf?'恢复':'发布')+'通过健康检查与观察'
      } catch(err) {
        if (!(err instanceof VerifiedFailure) || !plan.autoRollback || !plan.previous) throw err
        step(current).status='failed'
        step(current).evidence=message(err)
        await phase('recovery','按审批计划恢复 '+plan.previous.version)
        const source={...report,status:'manual_takeover' as const}
        const restore=await prepare(recoveryInput(source),auth,source)
        report.recovery=await restore.prepared.apply({...runtime,automatic:true,phase:async(_id,text,receipt)=>{
          if (receipt) report.recovery={...receipt}
          await phase('recovery','恢复 · '+text)
        }})
        step('recovery').status='passed'
        report.status='rolled_back'
        report.summary='发布失败，上一版本已恢复并通过观察'
      }
    })
  } catch(err) {
    if (report.status!=='rejected') report.status=step('deploy').status==='pending'?'blocked':'manual_takeover'
    report.summary=message(err)
    Object.assign(step(current),{status:'failed',evidence:report.summary,at:Date.now()})
  }
  report.finishedAt=Date.now()
  for (const item of report.steps) if (item.status==='pending') item.status='skipped'
  await saveProject(report)
  await appendAiAudit({source:auth.origin==='agent'?'agent':'user',at:new Date().toISOString(),
    tool:plan.rollbackOf?'ops_project_release_rollback':'ops_project_release_execute',connectionId:spec.connectionId,
    durationMs:report.finishedAt-report.startedAt,status:report.status==='succeeded'?'ok':'error',
    approval:approved?'allowed':'denied',args:JSON.stringify({runId:report.runId,planHash,approvalId:report.approvalId,
      releaseId:report.releaseId,deployId:report.deployId,status:report.status,rollbackOf:plan.rollbackOf})})
  return report
}
