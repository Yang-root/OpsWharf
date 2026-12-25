import { randomUUID } from 'node:crypto'
import { listConnections } from '../../../services/connection.service'
import { findDeniedWriteTools } from '../../governance.model'
import { buildToolPreviewSummary, type PlanPeekerRegistry } from '../../../services/change-preview.service'
import type { OpsToolOptions } from '../tools/context'
import type { ModulePage } from '../../../../shared/api'
import { BridgeError, describe, hash, parameters, requireValid, visible, type Bound, type Capability, type Fields } from './contract'
import { resources } from './resources'
import { automation } from './automation'
import { management } from './management'

import { observability, trendScope } from './observability'
import { alerts } from './alerts'
import { operations } from './operations'
import { knowledge } from './knowledge'
import { settings } from './settings'

export const capabilities = [...resources,...automation,...management,...observability,...alerts,...operations,...knowledge,...settings]
export const pages = [...new Set(capabilities.map(c => c.page))]
const catalog = new Map(capabilities.map(c => [c.action,c]))
if (catalog.size !== capabilities.length) throw Error('模块操作重复')
const busy = new Set<ModulePage>()
const applyTool = 'ops_module_apply'

export async function protect<T>(fn: () => Promise<T>) {
  try { return await fn() }
  catch (e) {
    if (e instanceof BridgeError) throw e
    throw Error('模块调用未完成，请核对目标范围、参数、连接和原页面记录。不要自动重试。')
  }
}

function authority(options:OpsToolOptions, op:Capability, write = false) {
  const signal = options.taskSignal?.()
  const allowed = [...(options.scope() ?? [])].sort()
  const revisions = allowed.map(id => [id,options.scopeRevision?.(id)])
  const check = () => {
    requireValid(signal && !signal.aborted && signal === options.taskSignal?.(), '本轮任务已取消或切换')
    requireValid(!op.admin || options.moduleAdmin?.() === true,'请在任务范围中授权模块管理')
    requireValid(revisions.every(([id,v]) => id && v && options.scope()?.has(id) && options.scopeRevision?.(id) === v)
      && (options.scope()?.size ?? 0) === allowed.length,'任务范围或修订已变化')
    if (write) {
      const policy = options.getPolicy?.()
      requireValid(!options.taskWriteBlock?.() && findDeniedWriteTools(policy, applyTool, undefined, { moduleAction: op.action }).length === 0, '模块写入已被任务或治理策略拒绝')
    }
  }
  check()
  return { check,signal,revisions,allowed }
}

async function bind(options:OpsToolOptions, op:Capability, write = false) {
  const auth = authority(options,op,write)
  const connections = auth.allowed.length ? await listConnections() : []
  auth.check()
  const targets = auth.allowed.map(id => {
    const item = connections.find(c => c.id === id)
    requireValid(item && item.updatedAt === options.scopeRevision?.(id),'连接已更新，请重新选择目标')
    return item
  })
  const ctx:Bound = { targets,check:auth.check,target(id) {
    const c = targets.find(t => t.id === id)
    requireValid(c,'目标不在本轮授权范围内')
    return c
  } }
  return { ...auth,ctx }
}

export function moduleGateway(options:OpsToolOptions, peekers?: PlanPeekerRegistry) {
  const refs = new Map<string,AbortSignal | undefined>()
  const evidence = () => {
    const ref = 'module:' + randomUUID()
    if (refs.size >= 128) refs.delete(refs.keys().next().value!)
    refs.set(ref,options.taskSignal?.())
    return ref
  }
  const open = (page:ModulePage,id?:string) => {
    requireValid(options.publishWorkspace, '当前没有可用工作区')
    options.publishWorkspace({ kind:'module',page,id })
    return { page, id, evidenceRef:evidence() }
  }
  function select(input:Fields) {
    const op = catalog.get(String(input.action))
    requireValid(op,'未知模块操作，请查阅 ops_module_catalog')
    return op
  }
  async function prepare(input:Fields, write = false, deadline?:number) {
    const op = select(input)
    requireValid(op.prepare,'只读操作请使用 ops_module_query')
    const p = parameters(op,input.params)
    const { ctx,check,signal,revisions } = await bind(options,op,write)
    ctx.check = () => {
      check()
      if (deadline) requireValid(Date.now() < deadline,'等待本地确认超时，请重新预览')
    }
    if (p.evidenceRef) requireValid(signal && refs.get(p.evidenceRef) === signal,'只能引用本轮已返回的模块证据')
    const change = await op.prepare(p,ctx)
    check()
    const selected = (change.ids ?? []).map(id => ctx.target(id))
    requireValid(selected.length || op.admin)
    const primary = selected.find(c => c.env === 'prod') ?? selected[0]
    const env = primary?.env ?? change.env ?? 'local'
    const detail = { ...describe(op), env, targets:selected.map(c => ({id:c.id,name:visible(c.name),env:c.env})),
      before:change.before,after:change.after }
    return { op, change, detail, check, signal, primary, fingerprint:hash([detail,p,revisions]) }
  }
  type Ticket = { input:Fields; hash:string; expiresAt:number; signal?:AbortSignal; fingerprint:string; summary?: { action: string; env: import('../../../../shared/api').Environment; targetIds: string[]; adminRequired: boolean; before: unknown; after: unknown; description: string } }
  const plans = new Map<string,Ticket>()
  if (peekers) {
    // M135-4：注册模块计划只读窥视器，不消费、不续期
    peekers.peekModulePlan = (planId, planHash) => {
      const ticket = plans.get(planId)
      if (!ticket || ticket.hash !== planHash || ticket.expiresAt <= Date.now() || ticket.signal?.aborted) return null
      return {
        planId,
        planHash,
        connectionId: ticket.summary?.targetIds[0],
        connectionIds: ticket.summary?.targetIds,
        env: ticket.summary?.env,
        expiresAt: ticket.expiresAt,
        moduleAction: ticket.summary?.action,
        adminRequired: ticket.summary?.adminRequired,
        before: ticket.summary?.before,
        after: ticket.summary?.after,
        impact: ticket.summary?.description
      }
    }
  }
  return {
    catalog(input:Fields) {
      if (input.page !== undefined) requireValid(pages.includes(input.page as ModulePage))
      return { moduleAdmin:options.moduleAdmin?.() === true, pages, operations:capabilities.filter(c =>
        !input.page || input.page === c.page).map(describe),
        note:'params 中 ? 为可选。连接编号必须来自本轮授权。connectionIds、roots、weekdays 为数组。开关为布尔值。端口、天数、副本数、间隔和分钟数为整数。threshold 为数字。禁止传入密钥。' }
    },
    async open(input:Fields) {
      requireValid(pages.includes(input.page as ModulePage))
      const id = input.id
      requireValid(id === undefined || (typeof id === 'string' && /^[\w.-]{1,128}$/.test(id)))
      if (input.page === 'trends') {
        const {ctx} = await bind(options,catalog.get('trends.report')!)
        const trend = trendScope(ctx,input.days as number | undefined,id as string | undefined)
        requireValid(options.publishWorkspace)
        options.publishWorkspace({kind:'module',page:'trends',trend})
        return {page:'trends',trend,evidenceRef:evidence()}
      }
      requireValid(input.days === undefined)
      if (id && (input.page === 'knowledge' || input.page === 'alerts' || input.page === 'fault')) {
        const op = catalog.get(input.page === 'fault' ? 'fault.verify' : input.page + '.list')!
        const {ctx} = await bind(options,op)
        const rows = await op.read!(parameters(op,{id}),ctx)
        ctx.check()
        requireValid(Array.isArray(rows) ? rows.length === 1 : !!rows)
      } else if ((input.page === 'connections' || input.page === 'dashboard') && id) {
        const {ctx} = await bind(options,catalog.get('connections.list')!)
        const target = ctx.target(String(id))
        if (input.page === 'dashboard') requireValid(target.type === 'ssh')
      } else if (id) requireValid(['workflow','runbooks'].includes(String(input.page)))
      return open(input.page as ModulePage,id as string | undefined)
    },
    async query(input:Fields) {
      const op = select(input)
      requireValid(op.read,'变更请先调用 ops_module_preview 预览')
      const params = parameters(op,input.params)
      const {ctx} = await bind(options,op)
      const data = await op.read(params,ctx)
      ctx.check()
      const ok = !(data && typeof data === 'object' && 'ok' in data && data.ok === false)
      const rows = Array.isArray(data) ? data.slice(0,60) : data
      return { ok,untrusted:true,evidenceRef:evidence(),page:op.page,action:op.action,
        truncated:Array.isArray(data) && data.length > 60,data:rows }
    },
    async preview(input:Fields) {
      const {detail,signal,fingerprint,op} = await prepare(input)
      const expiresAt = Date.now() + 120000
      const planId = randomUUID()
      const planHash = hash([planId,expiresAt,fingerprint])
      for (const [id,plan] of plans) if (plan.signal?.aborted || plan.expiresAt <= Date.now()) plans.delete(id)
      if (plans.size >= 32) plans.delete(plans.keys().next().value!)
      plans.set(planId,{input:structuredClone(input),expiresAt,signal,fingerprint,hash:planHash,summary:{
        action:op.action, env:detail.env, targetIds:detail.targets.map(t => t.id), adminRequired:Boolean(op.admin),
        before:detail.before, after:detail.after, description:op.description
      }})
      return { ...detail,planId,planHash,expiresAt,evidenceRef:evidence(),untrusted:true }
    },
    async apply(input:Fields, mark:(v:'allowed'|'denied') => void) {
      const {planId,planHash} = input
      requireValid(typeof planId === 'string' && typeof planHash === 'string')
      const ticket = plans.get(planId)
      requireValid(ticket && ticket.hash === planHash && ticket.signal === options.taskSignal?.(), '计划不存在、已消费或任务不匹配')
      plans.delete(planId)
      const refresh = async () => {
        requireValid(ticket.expiresAt > Date.now() && ticket.signal === options.taskSignal?.(),'计划已失效，请重新预览')
        const current = await prepare(ticket.input,true,ticket.expiresAt)
        requireValid(ticket.fingerprint === current.fingerprint && ticket.expiresAt > Date.now(),'目标或计划已变化，请重新预览')
        return current
      }
      const { detail, op, primary } = await refresh()
      const approvalId = randomUUID()
      const summary = buildToolPreviewSummary({
        tool: applyTool,
        planHash,
        connectionId: primary?.id,
        connectionName: primary?.name,
        env: detail.env,
        resourceType: 'module_config',
        resourceId: op.action,
        intentSummary: `执行模块变更：${op.action}`,
        changes: [op.description],
        diffs: [{ kind: 'module', target: op.action, operation: 'update', contentPreview: JSON.stringify({ before: detail.before, after: detail.after }, null, 2), truncated: false, untrusted: true }],
        rollbackSummary: '请按原页面记录与变更前快照人工核对恢复',
        expiresAt: ticket.expiresAt
      })
      const approved = await options.requestApproval({
        moduleApproval:true,highRisk:true,kind:'edit',deploymentApprovalId:approvalId,deploymentEnv:detail.env,
        planHash, preview: summary,
        connectionId:primary?.id,title:'模块变更 · ' + op.action + ' · ' + detail.env,
        detail:[op.description,'请核对授权范围、变更前后状态和影响。',JSON.stringify(detail,null,2),'计划哈希 ' + planHash].join('\n')
      })
      mark(approved ? 'allowed' : 'denied')
      requireValid(approved,'审批被拒绝或已过期，未执行')
      requireValid(!busy.has(op.page),'该模块已有变更进行中，请刷新后重试')
      busy.add(op.page)
      const receipt = { planId,planHash,approvalId,action:op.action,page:op.page,evidenceRef:evidence(),
        targetIds:detail.targets.map(t => t.id),env:detail.env }
      try {
        const current = await refresh()
        current.check()
        try {
          const out = await current.change.commit()
          if (ticket.signal?.aborted || ticket.signal !== options.taskSignal?.()) throw Error()
          const status = out.pending ? 'submitted' : out.verified ? 'succeeded' : 'manual_takeover'
          const id = (op.page === 'connections' && op.action !== 'connections.create') ||
            (op.page === 'alerts' && op.action !== 'alerts.ack') || op.action === 'fault.policySave' ? undefined : out.id
          if (out.policy) requireValid(options.publishWorkspace)
          options.publishWorkspace?.({ kind:'module',page:op.page,id,policy:out.policy })
          return { ...receipt,status,ok:status === 'succeeded',verified:out.verified,result:out.result,
            ...(out.id && {resourceId:out.id}),
            note:out.pending ? '已提交，尚未完成。请查询原任务记录，禁止重复提交。' : out.verified ? '已核验操作回执' : '未确认完成，请核对原页面' }
        } catch {
          return { ...receipt,status:'manual_takeover',ok:false,verified:false,recovery:'提交或验证未确认。请核对原页面和运行记录，不要重复提交。' }
        }
      } finally { busy.delete(op.page) }
    }
  }
}
