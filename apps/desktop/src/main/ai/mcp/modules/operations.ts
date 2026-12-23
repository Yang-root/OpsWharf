import { getFaultEventDetail, listFaultPolicies, saveFaultPolicy, stopFaultEvent } from '../../../services/fault.service'
import { assertFaultPolicyInput, isTerminalFaultStatus } from '../../../services/fault.model'
import { listNotes, saveNote } from '../../../services/handover-notes.service'
import type { FaultPolicy, HandoverNote } from '../../../../shared/api'
import { hash, requireValid, verified, visible, type Capability, type Bound } from './contract'
import { sshEvidence } from '../../../services/ssh-evidence'

function policy(p:FaultPolicy) {
  return {id:p.id,connectionId:p.connectionId,enabled:p.enabled,autoRecover:p.autoRecover,
    targets:p.targets.map(t => ({containerId:t.containerId,containerName:visible(t.containerName)})),
    type:p.health.type,intervalSec:p.health.intervalSec,failureThreshold:p.health.failureThreshold,updatedAt:p.updatedAt}
}
async function event(id:string,ctx:Bound) {
  const e = await getFaultEventDetail(id)
  requireValid(ctx.target(e.connectionId).env === e.env)
  return e
}
function note(n:HandoverNote) {
  const {id,connectionId,dueAt,updatedAt,confirmedAt,evidenceRef,revision} = n
  return {id,connectionId,dueAt,updatedAt,confirmedAt,evidenceRef,revision,content:sshEvidence(n.content,4000).text}
}
export const operations:Capability[] = [
  {page:'fault',action:'fault.policies',params:'',description:'查看已选目标故障策略，不返回 HTTP 地址',
    read:async (_,ctx) => (await listFaultPolicies()).filter(p => ctx.targets.some(c => c.id === p.connectionId)).map(policy)},
  {page:'fault',action:'fault.policySave',params:'connectionId id? enabled containerId? containerName? intervalSec? failureThreshold?',
    description:'非生产 Compose 监测策略。新建需容器编号和名称，编辑需策略 id 且保留原目标。不启用自动恢复。生产策略须在原页面输入连接名',
    prepare:async (p,ctx) => {
      const c = ctx.target(p.connectionId)
      requireValid(c.type === 'ssh' && c.env !== 'prod','生产策略请在故障页面输入连接名确认')
      const old = (await listFaultPolicies()).find(r => r.connectionId === c.id)
      requireValid(old ? old.id === p.id && !old.autoRecover && old.health.type === 'compose' && !p.containerId && !p.containerName :
        !p.id && p.containerId && p.containerName)
      const input = assertFaultPolicyInput({connectionId:c.id,enabled:p.enabled,autoRecover:false,
        targets:old?.targets ?? [{containerId:p.containerId,containerName:p.containerName}],
        health:{type:'compose',intervalSec:p.intervalSec ?? old?.health.intervalSec ?? 60,
          failureThreshold:p.failureThreshold ?? old?.health.failureThreshold ?? 3,
          windowSec:old?.health.windowSec ?? 60,pollSec:old?.health.pollSec ?? 5},
        cooldownMin:old?.cooldownMin ?? 30,maxPerDay:old?.maxPerDay ?? 1})
      return {ids:[c.id],before:old ? policy(old) : null,after:input,commit:async () => {
        const saved = await saveFaultPolicy(input,{revision:old?.updatedAt,connectionRevision:c.updatedAt,check:ctx.check})
        const actual = (await listFaultPolicies()).find(r => r.id === saved.id)
        requireValid(actual && actual.updatedAt === saved.updatedAt && !actual.autoRecover && actual.enabled === input.enabled)
        return verified(policy(actual),actual.id)
      }}
    }},
  {page:'fault',action:'fault.verify',params:'id',description:'查询事件验证窗口、探测次数及最新结果。恢复执行仍使用 ops_fault_recover',
    read:async (p,ctx) => {
      const e = await event(p.id,ctx)
      const {result,attempts,lastProbeAt,windowMs,intervalMs} = e.verification
      return {id:e.id,connectionId:e.connectionId,status:e.status,updatedAt:e.updatedAt,result,attempts,lastProbeAt,windowMs,intervalMs}
    }},
  {page:'fault',action:'fault.close',params:'id reason',description:'停止活动事件跟踪并转人工。不会撤销远端动作，也不会标记已恢复',
    prepare:async (p,ctx) => {
      const e = await event(p.id,ctx)
      requireValid(!isTerminalFaultStatus(e.status))
      return {ids:[e.connectionId],before:{id:e.id,status:e.status,revision:hash(e)},after:{status:'stopped',reason:p.reason},commit:async () => {
        await stopFaultEvent({eventId:e.id,reason:p.reason},e)
        const actual = await event(e.id,ctx)
        requireValid(actual.status === 'stopped')
        return verified({status:actual.status},e.id)
      }}
    }},
  {page:'handover',action:'handover.notes',params:'connectionId?',description:'交接事项、确认状态与到期提醒，报告另用 ops_handover_report',
    read:async (p,ctx) => {
      if (p.connectionId) ctx.target(p.connectionId)
      return (await listNotes()).filter(n => ctx.targets.some(c => c.id === n.connectionId) &&
        (!p.connectionId || n.connectionId === p.connectionId)).map(n => ({...note(n),
          due:!!n.dueAt && !n.confirmedAt && Date.parse(n.dueAt) <= Date.now()}))
    }},
  ...(['save','confirm'] as const).map((kind):Capability => ({
    page:'handover',action:kind === 'save' ? 'handover.save' : 'handover.confirm',
    params:kind === 'save' ? 'connectionId content id? dueAt? evidenceRef?' : 'id',
    description:kind === 'save' ? '创建或编辑未确认交接事项，dueAt 为带时区的 ISO 时间。可附本轮模块证据编号' : '确认交接事项并结束提醒',
    prepare:async (p,ctx) => {
      const old = p.id ? (await listNotes()).find(n => n.id === p.id) : undefined
      requireValid(!p.id || (old && !old.confirmedAt))
      const connectionId = ctx.target(p.connectionId ?? old?.connectionId).id
      requireValid(!old || old.connectionId === connectionId)
      if (p.dueAt) requireValid(/T.*(Z|[+-]\d\d:\d\d)$/.test(p.dueAt) && Date.parse(p.dueAt) > Date.now())
      const input = {connectionId,content:p.content ?? old?.content,dueAt:p.dueAt ?? old?.dueAt,evidenceRef:p.evidenceRef ?? old?.evidenceRef}
      return {ids:[connectionId],before:old ? note(old) : null,after:{...input,confirmed:kind === 'confirm'},commit:async () => {
        const saved = await saveNote(input,old,kind === 'confirm',ctx.check)
        const actual = (await listNotes()).find(n => n.id === saved.id)
        requireValid(actual && actual.revision === saved.revision)
        return verified(note(actual),saved.id)
      }}
    }
  }))
]
