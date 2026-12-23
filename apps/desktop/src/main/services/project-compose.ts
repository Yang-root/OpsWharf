import type { ProjectReport,ProjectRequest,ProjectSpec,ProjectReceipt } from '../../shared/contracts/project-release'
import type { ReleaseApplication,ReleaseRecord } from '../../shared/api'
import { readReleaseRecords,upsertReleaseRecord,getReleaseRecord } from '../models/release.repository'
import { listDeployRecords } from '../models/deploy.repository'
import { cancelDeploy,getDeployDetail,waitForDeploy } from './deploy.service'
import { getApplication,prepareRelease,prepareRollback,startProjectRelease,appendReleaseAudit } from './release.service'
import { startReleaseObservation,waitForObservation } from './release.observation'
import { assertImageDigestsUnchanged } from './release.artifact'
import { runReleasePrecheck } from './release.precheck'
import { digest } from './kube-workload'
import { ensure,InfraError,imageName } from './infra.model'
import { type Prepared,type Runtime,type ProjectAuth,VerifiedFailure } from './project-release.model'

function eligible(row:ReleaseRecord,app:ReleaseApplication) {
  return row.applicationId===app.id && row.project===app.project && row.connectionId===app.connectionId &&
    row.env===app.env && row.status==='succeeded' && row.healthStatus==='passed' &&
    (!row.observation || row.observation.status==='passed')
}
export async function prepareCompose(spec:ProjectSpec,request:ProjectRequest,auth:ProjectAuth,prior?:ProjectReport):Promise<Prepared> {
  const app = await getApplication(spec.targetId)
  ensure(app.connectionId===spec.connectionId && app.env===spec.env,'应用与连接不一致')
  const releases = await readReleaseRecords(true)
  const latest = (await listDeployRecords(200,true)).find(d=>d.connectionId===spec.connectionId && d.project===app.project)
  const last = releases.find(r=>r.deployId===latest?.id && eligible(r,app))
  const source = prior && releases.find(r=>r.id===prior.previous?.releaseId && eligible(r,app))
  if (prior) ensure(source && source.imageTag===request.version && latest && latest.id===prior.deployId &&
    latest.planHash===prior.planHash && latest.targetRevision===spec.revision,'版本已变化，无法恢复指定发布')
  let guard=()=>{ auth.signal.throwIfAborted(); auth.check(spec) }
  const binding = {revision:spec.revision,origin:auth.origin,check:()=>guard()}
  guard()
  const preview = source ? await prepareRollback(app.id,{source,binding,origin:auth.origin}) :
    await prepareRelease({applicationId:app.id,imageTag:request.version,ticketId:request.ticketId},
      {expectedApplication:app,origin:auth.origin,binding})
  const deploy=preview.deployPreview
  ensure(deploy.env===spec.env && deploy.connectionId===spec.connectionId && deploy.project===app.project,'部署目标不匹配')
  ensure(preview.images.length>0 && preview.images.every(ref=>imageName.test(ref)) &&
    preview.images.some(ref=>ref.split('@')[0].endsWith(':'+request.version)),
    'Compose 解析出的镜像与请求版本不匹配，请核对制品变量与 tag')
  if (prior) ensure(deploy.contentHash===prior.previous?.contentHash,'恢复配置、环境变量或目标与归档不一致')
  const check = source ? await runReleasePrecheck({application:app,project:app.project,images:preview.images,ports:preview.ports,revision:spec.revision}) : preview.precheck
  ensure(check?.gate==='allow','预检未通过，需人工处理 ' + (check?.items.filter(c=>['manual','blocked'].includes(c.status)).map(c=>c.label).join('、') || '目标状态'))
  const previous = !prior && last && latest && latest.contentHash && last.imageTag!==request.version ?
    {version:last.imageTag,releaseId:last.id,contentHash:latest.contentHash} : undefined
  const observation = {...app.observation,enabled:true,...(!app.observation.enabled && {windowSec:60,intervalSec:10})}
  const expiresAt = Math.min(Date.parse(preview.expiresAt),Date.parse(deploy.expiresAt))
  const artifacts = preview.images.map(image=>{
    const check=preview.artifactChecks.find(c=>c.image===image)
    return image + (check?.digest?' · '+check.digest:check?.status==='missing'?' · 审批后拉取':'')
  })
  return {
    precheck:[...check.items.map(c=>c.label + (c.status==='warn'?'（警告）':'通过')),
      '项目 '+app.project, '健康检查 '+app.health.type,
      preview.ports.length?'端口 '+preview.ports.join('、'):'无发布端口',
      ...preview.warnings.map(w=>w.slice(0,160))].join(' · '),
    artifacts,windowSec:observation.windowSec,expiresAt,previous,autoRollback:!!(app.autoRollback && previous),
    binding:digest([app,deploy.contentHash,deploy.version,preview.previewId,check]),
    async apply(ctx) {
      guard=ctx.check
      guard()
      if (source) await assertImageDigestsUnchanged({...app,verifyImages:true},source.imageDigests,spec.revision)
      const latestNow=(await listDeployRecords(200,true)).find(d=>d.connectionId===spec.connectionId && d.project===app.project)
      ensure(latest?.id===latestNow?.id,'项目部署已有新版本')
      const {report,owner,automatic}=ctx
      const record=await startProjectRelease({previewId:preview.previewId,confirmedName:spec.targetName,approvalId:report.approvalId},
        !!source,{owner,revision:spec.revision,runId:report.runId,planHash:report.planHash,check:()=>{
          guard()
          ensure(Date.now()<expiresAt,'预览已失效')
        }},automatic)
      return finishCompose(ctx,record,{...app,observation},spec.revision)
    }
  }
}

async function finishCompose(ctx:Runtime,record:ReleaseRecord,app:ReleaseApplication,revision:string) {
  const receipt:ProjectReceipt={releaseId:record.id,deployId:record.deployId}
  const {auth,check,phase}=ctx
  let success=false
  try {
    const stop=()=>{void cancelDeploy(record.deployId).catch(()=>{})}
    auth.signal.addEventListener('abort',stop,{once:true})
    try {
      if (auth.signal.aborted) stop()
      try { await phase('deploy','部署 ' + record.deployId,receipt) }
      finally { await waitForDeploy(record.deployId) }
    } finally { auth.signal.removeEventListener('abort',stop) }
    const detail=await getDeployDetail(record.deployId)
    record.healthStatus=detail.healthStatus
    ensure(detail.planHash===ctx.report.planHash && detail.targetRevision===revision,'部署回执不匹配')
    if (detail.healthStatus==='failed' || detail.status==='succeeded') await phase('health','核对持续运行服务与应用探针')
    check()
    if (detail.healthFailureConfirmed && detail.healthStatus==='failed') throw new VerifiedFailure('健康检查确认失败')
    ensure(detail.status==='succeeded' && detail.healthStatus==='passed' && detail.expectedServices?.length,'部署或健康状态未确认')
    check()
    await phase('observe','健康检查已通过，等待 ' + app.observation.windowSec + ' 秒观察')
    record.message='项目发布观察中'
    await upsertReleaseRecord(record)
    startReleaseObservation(record.id,app,{project:{revision,services:detail.expectedServices,check,localSocket:auth.origin==='agent'}})
    await waitForObservation(record.id)
    const observation=(await getReleaseRecord(record.id)).observation
    record.observation=observation
    check()
    ensure(observation,'未取得观察结果')
    Object.assign(receipt,{samples:observation.samples.length,errorRate:observation.errorRatePercent,logHits:observation.errorLogHits})
    await phase('observe','采样记录 ' + receipt.samples + ' 条，日志命中 ' + receipt.logHits + ' 次',receipt)
    if (observation.status==='failed' && observation.recommendation==='rollback') throw new VerifiedFailure('观察发现服务或 HTTP 异常')
    ensure(observation.status==='passed' && observation.samples.length>=2 &&
      Date.parse(observation.finishedAt ?? '')-Date.parse(observation.startedAt ?? '')>=app.observation.windowSec*1000,
      '观察未达标或证据不足')
    success=true
    record.message='健康检查和观察通过'
    return receipt
  } catch(error) {
    record.message=error instanceof InfraError ? error.message : '项目发布未确认，请核对部署与观察'
    throw error
  } finally {
    record.finishedAt=new Date().toISOString()
    record.status=success?'succeeded':'failed'
    await upsertReleaseRecord(record)
    await appendReleaseAudit(record,auth.origin,success)
  }
}
