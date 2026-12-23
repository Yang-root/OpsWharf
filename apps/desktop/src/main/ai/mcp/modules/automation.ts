import type { ScheduledTask, WorkflowRun, ScheduledTaskInput, RunbookStep } from '../../../../shared/api'
import { getInspectionTemplates, runInspection } from '../../../services/inspection.service'
import { listScheduledTasks, listScheduledRuns, previewScheduledCron, saveScheduledTask, removeScheduledTask,
  setScheduledTaskEnabled, runScheduledTaskNow } from '../../../services/scheduler.service'
import { normalizeTaskInput } from '../../../services/scheduled-task.model'
import { normalizeWorkflow, stepKinds } from '../../../services/workflow.engine'
import { workflows } from '../../../services/workflow.service'
import { listRunbooks, getRunbook, saveRunbook, removeRunbook, listRunbookRuns } from '../../../services/runbook.service'
import { readCustomRunbooks } from '../../../models/runbook.repository'
import { validateRunbookInput } from '../../../services/runbook.model'
import { requireValid, verified, visible, type Bound, type Capability } from './contract'

const allowed = (ctx:Bound, ids:string[]) => ids.length > 0 && ids.every(id => ctx.targets.some(c => c.id === id))
function taskInfo(t:ScheduledTask) {
  const {id,templateId,connectionIds,cron,enabled,workspaceOnly,updatedAt,aiAnalysis,autoFault,catchUp,maxRetries,concurrency} = t
  return { id,name:visible(t.name),templateId,connectionIds,cron,enabled,workspaceOnly,updatedAt,aiAnalysis,autoFault,catchUp,maxRetries,concurrency }
}
async function task(ctx:Bound, id:string) {
  const found = (await listScheduledTasks()).find(t => t.id === id)
  requireValid(found && allowed(ctx,found.connectionIds), '未找到范围内的完整计划，请核对所有连接')
  return found
}
function workflowInfo(r: WorkflowRun) {
  return { id:r.id,mode:r.mode,status:r.status,updatedAt:r.updatedAt,
    steps:r.steps.map(({kind,status,attempts}) => ({kind,status,attempts})) }
}
const steps:Record<string,RunbookStep[]> = {
  host:[{ id:'host', title:'主机指标', tool:'ssh.metrics', params:{} }],
  docker:[{ id:'containers', title:'容器状态', tool:'docker.ps', params:{} }]
}
export const automation: Capability[] = [
  { page:'inspection', action:'inspection.templates',params:'', description:'可用巡检模板和适用连接类型',
    read:async () => getInspectionTemplates() },
  { page:'inspection', action:'inspection.run',params:'templateId connectionIds',description:'立即只读巡检，返回逐个目标的状态和指标，不返回数据库行',
    read:async (p,ctx) => {
      const revisions = Object.fromEntries(p.connectionIds.map(id => [id,ctx.target(id).updatedAt]))
      const r = await runInspection({ connectionIds:p.connectionIds,templateId:p.templateId },revisions)
      return { ok:r.failureCount === 0 && r.items.length === p.connectionIds.length, startedAt:r.startedAt,
        successCount:r.successCount, failureCount:r.failureCount,
        items:r.items.map(i => ({ connectionId:i.connectionId,ok:i.ok,durationMs:i.durationMs,metrics:i.metrics,
          rowCount:i.query?.rowCount,containers:i.containers?.length, unhealthy:i.containers?.filter(c => c.health === 'unhealthy').length })) }
    } },
  { page:'scheduled',action:'scheduled.list',params:'id?',description:'列出授权范围完整的任务及下次执行时间，可按任务 id 查询',
    read:async (p,ctx) => (await listScheduledTasks()).filter(t => allowed(ctx,t.connectionIds) && (!p.id || p.id === t.id))
      .map(t => ({ ...taskInfo(t), nextRunAt:t.nextRunAt,running:t.running })) },
  { page:'scheduled',action:'scheduled.records',params:'id',description:'按任务 id 查看最近运行、失败数和重试次数',
    read:async (p,ctx) => {
      await task(ctx,p.id)
      return (await listScheduledRuns({ taskId:p.id,limit:30 })).filter(r => r.items.every(i => allowed(ctx,[i.connectionId])))
        .map(r => ({ id:r.id,status:r.status,startedAt:r.startedAt,attempts:r.attempts,successCount:r.successCount,failureCount:r.failureCount }))
    } },
  { page:'scheduled',action:'scheduled.cron',params:'cron',description:'检查五段 cron 及下次触发时间',
    read:async p => previewScheduledCron(p.cron) },
  { page:'scheduled',action:'scheduled.save',params:'id? name connectionIds templateId cron enabled',
    description:'新建工作台只读计划。编辑保留原调度方式、并发及重试，不开启分析、自动处置和补跑',
    prepare:async (p,ctx) => {
      const old = p.id ? await task(ctx,p.id) : undefined
      if (old) requireValid(!old.running && !old.autoFault && !old.aiAnalysis && !old.catchUp,'请在原页面管理运行中或启用分析、自动处置和补跑的计划')
      const input:ScheduledTaskInput = { id:p.id,name:p.name,templateId:p.templateId,connectionIds:p.connectionIds,
        cron:p.cron, enabled:p.enabled,concurrency:old?.concurrency ?? 1,maxRetries:old?.maxRetries ?? 0,aiAnalysis:false,autoFault:false,catchUp:false }
      const valid = normalizeTaskInput(input)
      const template = getInspectionTemplates().find(t => t.id === valid.templateId)
      requireValid(template && input.connectionIds.every(id => ctx.target(id).type === template.type))
      const ids = [...new Set([...input.connectionIds,...(old?.connectionIds ?? [])])]
      const revisions = Object.fromEntries(ids.map(id => [id,ctx.target(id).updatedAt]))
      return { before:old ? taskInfo(old) : null, after:{...valid,workspaceOnly:old?.workspaceOnly ?? true}, ids, commit:async () => {
        const saved = await saveScheduledTask(input,{ revisions, expectedUpdatedAt:old?.updatedAt,check:async () => ctx.check() })
        const current = await task(ctx,saved.id)
        requireValid(current.updatedAt === saved.updatedAt && current.workspaceOnly === (old?.workspaceOnly ?? true) && current.enabled === input.enabled &&
          current.templateId === valid.templateId && current.cron === valid.cron && !current.aiAnalysis && !current.autoFault &&
          current.connectionIds.length === input.connectionIds.length && current.connectionIds.every(id => input.connectionIds.includes(id)))
        return verified({ ...taskInfo(current),nextRunAt:current.nextRunAt },current.id)
      } }
    } },
  ...(['enable','disable','run','remove'] as const).map((action):Capability => ({
    page:'scheduled',action:'scheduled.' + action,params:'id',
    description:action === 'remove' ? '删除空闲任务及运行记录，不可恢复' : '启用、停用或立即提交一次巡检，提交后查 records',
    prepare:async (p,ctx) => {
      const old = await task(ctx,p.id)
      if (action === 'enable' || action === 'run')
        requireValid(!old.aiAnalysis && !old.autoFault && !old.catchUp,'含分析、自动处置或补跑的任务请在原页面管理')
      return { before:taskInfo(old), after:action, ids:old.connectionIds, commit:async () => {
        if (action === 'remove') {
          await removeScheduledTask(old.id,old.updatedAt)
          requireValid(!(await listScheduledTasks()).some(t => t.id === old.id))
          return verified({ removed:old.id })
        }
        if (action === 'run') {
          const r = await runScheduledTaskNow(old.id,old.updatedAt)
          return { pending:r.accepted,verified:false,result:{ taskId:old.id,accepted:r.accepted,runId:r.runId } }
        }
        const enabled = action === 'enable'
        await setScheduledTaskEnabled({ id:old.id,enabled },old.updatedAt)
        const current = await task(ctx,old.id)
        requireValid(current.enabled === enabled)
        return verified(taskInfo(current),old.id)
      } }
    }
  })),
  { page:'runbooks',action:'runbooks.records',params:'connectionId',description:'查看手册版本、执行状态和待复核记录',
    read:async (p,ctx) => {
      const c = ctx.target(p.connectionId)
      return (await listRunbookRuns(100)).filter(r => r.connectionId === c.id).map(r =>
        ({ id:r.id,runbookId:r.runbookId,version:r.runbookVersion,status:r.status,startedAt:r.startedAt }))
    } },
  { page:'runbooks',action:'runbooks.versions',admin:true,params:'id',description:'自定义手册的已发布版本',
    read:async p => (await readCustomRunbooks()).filter(r => r.id === p.id)
      .map(r => ({ id:r.id,version:r.version,updatedAt:r.updatedAt,steps:r.steps.map(s => s.tool) })) },
  { page:'runbooks',action:'runbooks.save',admin:true,params:'id? name template unit?',description:'按 host/docker/service 模板生成只读手册草稿，service 需要 unit。审批后保存为新版本，已有版本保留',
    prepare:async p => {
      const old = p.id ? await getRunbook(p.id) : undefined
      requireValid(!old?.builtin && (!old || !old.steps.some(s => s.tool === 'service.action')))
      requireValid(['host','docker','service'].includes(p.template) && (p.template === 'service') === !!p.unit)
      if (p.unit) requireValid(/^[a-zA-Z0-9][\w.@-]{0,95}$/.test(p.unit))
      const input = validateRunbookInput({ id:p.id,name:p.name,description:'只读维护检查',parameters:[],
        steps:p.unit ? [{ id:'state',title:'查看服务',tool:'service.status',params:{unit:p.unit} },
          { id:'logs',title:'检查服务日志',tool:'service.logs',params:{unit:p.unit,lines:50} }] : steps[p.template] })
      return { before:old ? { version:old.version,steps:old.steps.map(s => s.tool) } : null,after:input,commit:async () => {
        const saved = await saveRunbook(input)
        requireValid((await getRunbook(saved.id)).version === saved.version && saved.version === (old?.version ?? 0) + 1)
        return verified({ id:saved.id,version:saved.version },saved.id)
      } }
    } },
  { page:'runbooks',action:'runbooks.remove',admin:true,params:'id',description:'删除指定自定义手册全部版本，不影响内置手册',
    prepare:async p => {
      const old = await getRunbook(p.id)
      requireValid(!old.builtin)
      return { before:{ id:old.id,name:visible(old.name),version:old.version },after:null,commit:async () => {
        await removeRunbook(old.id)
        requireValid(!(await listRunbooks()).some(r => r.id === old.id))
        return verified({ removed:old.id })
      } }
    } },
  { page:'workflow',action:'workflow.draft',params:'sshId dbId? mode project?',description:'生成 check 或 release 步骤草稿，确认后用 ops_workflow_start，发布步骤等待真实部署回执',
    read:async (p,ctx) => {
      const input = normalizeWorkflow({ mode:p.mode as 'check'|'release',sshId:p.sshId,dbId:p.dbId,project:p.project })
      const ssh = ctx.target(input.sshId)
      requireValid(ssh.type === 'ssh' && (!input.dbId || ctx.target(input.dbId).env === ssh.env))
      return { input,steps:stepKinds(input) }
    } },
  ...(['cancel','resume','reconcile'] as const).map((action):Capability => ({
    page:'workflow',action:'workflow.' + action,params:action === 'reconcile' ? 'id deployId' : 'id',
    description:'取消后续步骤、续跑失败或中断步骤，或用真实部署编号核对等待中的发布。不能替代部署审批',
    prepare:async (p,ctx) => {
      const run = (await workflows.list()).find(r => r.id === p.id)
      requireValid(run && run.targets.length && run.targets.every(t => ctx.target(t.id).updatedAt === t.updatedAt))
      requireValid(action === 'resume' ? ['interrupted','failed'].includes(run.status) :
        action === 'reconcile' ? run.status === 'waiting' : !['succeeded','cancelled'].includes(run.status))
      return { before:workflowInfo(run),after:{ action,deployId:p.deployId },ids:run.targets.map(t => t.id),commit:async () => {
        const saved = action === 'reconcile' ? await workflows.reconcile(run.id,p.deployId) : await workflows[action](run.id)
        const current = (await workflows.list()).find(r => r.id === saved.id)
        requireValid(current)
        return { verified:current.status === (action === 'cancel' ? 'cancelled' : 'succeeded'),
          pending:current.status === 'running' || current.status === 'waiting',id:current.id,result:workflowInfo(current) }
      } }
    }
  }))
]
