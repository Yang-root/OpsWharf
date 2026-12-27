import type { ScheduledTask, ScheduledTaskInput } from '../../../shared/api'
import { readConnections } from '../../models/connection.repository'
import { readScheduledTasks } from '../../models/scheduled-task.repository'
import { findInspectionTemplate, listInspectionTemplates } from '../../services/inspection-templates'
import { normalizeTaskInput, previewCronExpression } from '../../services/scheduled-task.model'
import { buildToolPreviewSummary } from '../../services/change-preview.service'
import { computeChangePlanHash, PreApprovalBlockedError, sha256Hex } from '../../services/change-preview.model'
import { redactParamsForHash } from '../../services/change-preview.adapters'
import type { OpsToolOptions } from './tools/context'

export type PlanGuard = { revisions: Record<string,string>; check: () => Promise<void> }
export type SavePlan = (input: ScheduledTaskInput, guard: PlanGuard) => Promise<ScheduledTask>

export const planSchema = {
  type: 'object', additionalProperties: false,
  required: ['name','templateId','connectionIds','frequency','time','delivery'],
  properties: {
    name: { type:'string' },
    templateId: { type:'string', enum:listInspectionTemplates().map(t => t.id) },
    connectionIds: { type:'array', items:{type:'string'}, minItems:1, maxItems:10, uniqueItems:true },
    frequency: { type:'string', enum:['daily','weekdays','weekly'] },
    weekday: { type:'integer', minimum:1, maximum:7, description:'每周必填，周一到周日对应 1 到 7' },
    time: { type:'string', description:'本机时间 HH:mm' },
    delivery: { type:'string', enum:['workspace'] }
  }
}

export async function createInspectionPlan(raw: Record<string,unknown>, options: OpsToolOptions,
  mark: (value: 'allowed'|'denied') => void) {
  const { name, templateId, connectionIds, time, frequency, weekday } = raw
  if (raw.delivery !== 'workspace') throw new Error('当前仅支持工作台留存，不能外发')
  if (Object.keys(raw).some(k => !Object.hasOwn(planSchema.properties,k)) ||
      typeof name !== 'string' || /[\x00-\x1f]/.test(name) || typeof templateId !== 'string' ||
      !Array.isArray(connectionIds) || connectionIds.some(id => typeof id !== 'string' || !id.trim()) ||
      typeof time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error('请核对计划参数及本机时间')
  const template = findInspectionTemplate(templateId)
  if (!template) throw new Error('未知巡检模板')
  const weekly = frequency === 'weekly'
  if (weekly ? typeof weekday !== 'number' || !Number.isInteger(weekday) || weekday < 1 || weekday > 7
    : weekday !== undefined || (frequency !== 'daily' && frequency !== 'weekdays')) throw new Error('请明确巡检频率与星期')
  const [hour,minute] = time.split(':').map(Number)
  const days = weekly ? Number(weekday) % 7 : frequency === 'daily' ? '*' : '1-5'
  const task = normalizeTaskInput({ name, templateId, connectionIds, cron: [minute,hour,'*','*',days].join(' '),
    enabled:true, aiAnalysis:false, autoFault:false, catchUp:false, concurrency:1, maxRetries:0 })
  const scope = options.scope()
  const current = options.planContext?.()
  if (!scope || !current) throw new Error('请在 Agent 任务中选择巡检范围')
  const connections = await readConnections()
  const targets = task.connectionIds.map(id => {
    const c = connections.find(row => row.id === id)
    if (!scope.has(id) || !c?.updatedAt || c.type !== template.type) throw new Error('连接未授权、已变化或类型不匹配')
    return c
  })
  if (new Set(targets.map(t => t.env)).size !== 1) throw new Error('不同环境请分别创建计划')
  const revisions = Object.fromEntries(targets.map(t => [t.id,t.updatedAt]))
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const next = previewCronExpression(task.cron).nextRuns[0]
  const expires = Math.min(Date.now() + 300000, Date.parse(next))
  const check = async () => {
    await current.validate()
    if (options.scope() !== scope || targets.some(t => !scope.has(t.id)) ||
        Date.now() >= expires || Intl.DateTimeFormat().resolvedOptions().timeZone !== zone) {
      throw new Error('任务范围已变化或预览已过期，请重新确认')
    }
  }
  await check()
  // 135 幂等与同名冲突检查：同名同配置已启用直接 noop 短路；同名不同配置阻断
  const existingTasks = await readScheduledTasks().catch(() => [])
  const sameName = existingTasks.find((item) => item.name.trim() === task.name.trim())
  const sortedIds = [...task.connectionIds].sort().join(',')
  if (sameName) {
    const exactSame =
      sameName.templateId === task.templateId &&
      sameName.cron === task.cron &&
      sameName.enabled === true &&
      [...sameName.connectionIds].sort().join(',') === sortedIds
    if (exactSame) {
      const hash = sha256Hex(['ops_create_inspection_plan', task.name, task.templateId, task.cron, sortedIds])
      return {
        status: 'unchanged', alreadySatisfied: true, noop: true, ok: true, verified: true,
        tool: 'ops_create_inspection_plan', connectionId: targets[0].id, target: task.name,
        taskId: sameName.id, name: sameName.name,
        evidenceRef: `scheduled:${sameName.id}`, planHash: hash, previewHash: hash,
        message: `同名同配置定时巡检计划「${sameName.name}」已启用，本次未重复创建。`,
        idempotency: { checked: true, alreadySatisfied: true, confidence: 'exact', reason: '同名同配置巡检计划已启用', evidenceRef: `scheduled:${sameName.id}` }
      }
    }
    throw new PreApprovalBlockedError('conflict', `[name_conflict] 已存在同名巡检计划「${sameName.name}」，但模板、目标或周期不一致，请更换名称或核查既有计划`)
  }
  const period = weekly ? '每周' + '一二三四五六日'[Number(weekday)-1] : frequency === 'daily' ? '每天' : '周一至周五'
  const planHash = computeChangePlanHash({
    tool: 'ops_create_inspection_plan',
    connectionId: targets[0].id,
    fullTargetRevision: targets.map((t) => `${t.id}:${t.updatedAt}`).join('|'),
    normalizedParams: redactParamsForHash(raw),
    observedBaselineDigest: sha256Hex('absent'),
    expectedStateDigest: sha256Hex([task.name, task.cron, task.templateId, sortedIds]),
    domainPlanHash: null
  })
  const summary = buildToolPreviewSummary({
    tool: 'ops_create_inspection_plan',
    planHash,
    connectionId: targets[0].id,
    connectionName: targets[0].name,
    env: targets[0].env,
    resourceType: 'inspection_plan',
    resourceId: task.name,
    intentSummary: `创建并启用定时巡检计划「${task.name}」（${period} ${time}）`,
    changes: [`模板：${template.name}，Cron：${task.cron}，下次运行：${new Date(next).toLocaleString()}`, `目标连接数：${targets.length}，仅留工作台不外发`],
    diffs: [{ kind: 'schedule', target: task.name, operation: 'create', contentPreview: `${task.cron}  # ${template.id}`, truncated: false, untrusted: true }],
    rollbackSummary: '创建后可在定时任务页随时停用或删除该计划',
    rollbackSupported: true,
    expiresAt: expires
  })
  const allowed = await options.requestApproval({
    title:'创建并启用巡检计划', connectionId:targets[0].id, kind:'execute',
    planHash, preview: summary,
    detail:[task.name + ' · ' + template.name, period + ' ' + time + ' · 本机时区 ' + zone,
      '下次运行 ' + new Date(next).toLocaleString(), '仅保存到工作台定时任务历史，不评估告警、不外发、不调用 AI、不补跑或修复。',
      ...targets.map(t => JSON.stringify([t.env,t.name,t.id]))].join('\n')
  })
  mark(allowed ? 'allowed' : 'denied')
  if (!allowed) throw new Error('已取消创建巡检计划')
  await check()
  const saved = await current.save(task, { revisions, check })
  return {taskId:saved.id, name:saved.name, nextRunAt:saved.nextRunAt, delivery:'workspace',
    note:'计划已启用，未立即执行。使用 ops_task_history 按 taskId 查询结果。'}
}
