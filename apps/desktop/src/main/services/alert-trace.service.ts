import { investigationEvidence } from './investigation-evidence'
import type { IncidentAnalysis } from '../../shared/incidents'
import type { AlertNotification, ScheduledRunRecord } from '../../shared/api'
import type { AlertTrace, TraceRequest } from '../../shared/alert-trace'
import { describeAlertCondition, formatAlertValue } from '../../shared/alert-meta'
import { readNotifications, withAlertLock } from '../models/alert.repository'
import { readConnections } from '../models/connection.repository'
import { listFaultEvents } from '../models/fault.repository'
import { listPostmortemDrafts, readPostmortemKnowledge } from '../models/postmortem.repository'
import { IncidentError, type StoredIncident } from '../models/incident.repository'
import { readScheduledRuns, readScheduledTasks } from '../models/scheduled-task.repository'
import { notificationLink } from './notification-link'
import { identity, type Resource } from './incident.model'
import { verificationPassed } from './postmortem.model'

const valid = (id: unknown): id is string => typeof id === 'string' && /^[\w.:-]{1,128}$/.test(id)
const denied = () => new IncidentError('运行引用、环境或连接修订不匹配，未展开历史。')
const stamp = (at: number) => new Date(at).toISOString()
const states = { success:'成功', partial:'部分失败', failed:'失败', skipped:'跳过' }
const faultStates = { open:'待诊断', diagnosing:'诊断中', 'waiting-confirm':'待确认', recovering:'恢复中',
  verifying:'验证中', recovered:'已恢复', failed:'失败', stopped:'已停止', interrupted:'已中断' }

function addRun(out: AlertTrace, run: ScheduledRunRecord, n: AlertNotification, target?: Resource) {
  if ((n.taskId && run.taskId !== n.taskId) || (run.templateId && n.templateId && run.templateId !== n.templateId)) {
    throw denied()
  }
  out.facts.push('运行 ' + run.id + ' · ' + states[run.status] + ' · ' + run.startedAt,
    '仅有摘要 · 整批成功 ' + run.successCount + '，失败 ' + run.failureCount + '，尝试 ' + run.attempts + ' 次')
  if (!target) return
  const matches = run.items.filter(i => i.connectionId === target.id)
  if (matches.length !== 1) throw denied()
  const result = matches[0]
  out.evidence.push('目标巡检' + (result.ok ? '成功' : '失败') + ' · ' + result.durationMs + ' ms')
  if (!result.hostSample && !result.containerSample) out.gaps.push('本次运行未保留主机或容器采样信息。')
  for (const sample of [result.hostSample, result.containerSample]) {
    if (!sample) continue
    if (sample.targetRevision !== target.updatedAt) throw denied()
    out.evidence.push(sample.source + ' · ' + sample.collectedAt + ' · 连接修订 ' + sample.targetRevision)
    if (sample.missing) out.gaps.push(sample.missing)
  }
}

function addInvestigation(out: AlertTrace, item: StoredIncident, connectionId: string) {
  out.facts.push(out.incident!.label + ' · 事件 ' + item.id)
  if (item.status === 'closed') out.facts.push('事件已人工关闭，恢复情况需单独验证。')
  else out.next.push('在事件中心核对未完成处置及关单依据。')
  if (item.lastCheck) {
    const label = { ok:'未达诊断阈值', warning:'警告', critical:'严重', partial:'数据不完整', failed:'采集失败' }
    out.evidence.push('事件诊断 · ' + stamp(item.lastCheck.at) + ' · ' + label[item.lastCheck.status])
    if (item.lastCheck.at < item.lastAt || Date.now() - item.lastCheck.at > 900000 || item.lastCheck.at > Date.now()) {
      out.gaps.push('诊断采样已过期或时间无效，仅供历史参考。')
    }
  }
  const report = item.lastInvestigation
  if (!report) return
  const summary: IncidentAnalysis = { incidentId:item.id, generatedAt:Date.now(), facts:[], hypotheses:[], gaps:[], references:[] }
  const checked = investigationEvidence({ investigation:report, start:item.startsAt, latest:item.lastAt },
    summary, new Set([connectionId]), connectionId)
  if (!checked.length) out.gaps.push('取证数据缺失或不在该通知范围内。')
  else if (report.steps.some(step => step?.connectionId !== connectionId)) {
    out.gaps.push('其他资源的取证与联合推测已隐藏。')
  }
  out.evidence.push(...summary.facts)
  out.gaps.push(...summary.gaps)
  if (report.finishedAt >= item.lastAt) {
    out.hypotheses.push(...summary.hypotheses.map(h => h.cause + ' · 核实方式 ' + h.verify))
  }
}

async function addFaults(out: AlertTrace, target: Resource, ids: Set<string>) {
  if (!ids.size) return
  const faults = await listFaultEvents({ connectionId:target.id, includeAllActive:true, limit:Number.MAX_SAFE_INTEGER })
    .catch(() => { out.gaps.push('故障记录读取失败。'); return [] })
  const drafts = await listPostmortemDrafts().catch(() => {
    out.gaps.push('复盘记录读取失败。')
    return []
  })
  const knowledge = await readPostmortemKnowledge().catch(() => [])
  for (const id of ids) {
    const fault = faults.find(f => f.id === id)
    if (!fault || fault.connectionId !== target.id || fault.env !== target.env ||
      !(Date.parse(fault.createdAt) >= Date.parse(target.updatedAt))) continue
    const label = '容器故障 · ' + faultStates[fault.status] + ' · ' + fault.updatedAt
    out.faults.push({ id, label })
    out.receipts.push(label + ' · ' + id, '审批编号 ' + (fault.approvalId || '未记录') +
      ' · 容器验证' + (verificationPassed(fault) ? '通过' : '未确认通过') +
      (fault.verification?.lastProbeAt ? ' · ' + fault.verification.lastProbeAt : ''))
    for (const e of fault.evidence.slice(-6)) {
      out.evidence.push(e.source + ' · ' + (e.collectedAt || '无采集时间') + ' · ' +
        { ok:'已采集', failed:'采集失败', denied:'无权限', skipped:'已跳过' }[e.status] +
        (e.hostCheck ? ' · 主机检查 ' + e.hostCheck.steps.length + ' 步' : '') +
        (e.logAnalysis ? ' · 已有日志分析' : ''))
    }
    const draft = drafts.find(d => d.eventId === id && d.connectionId === target.id && d.env === target.env)
    if (draft) out.receipts.push('复盘 ' + draft.id + ' · ' + { draft:'待审核', approved:'已审核通过', rejected:'已驳回' }[draft.status])
    if (draft?.status === 'approved') {
      const entry = knowledge.find(k => k.id === draft.review?.entryId && k.eventId === id &&
        k.draftId === draft.id && k.connectionId === target.id && k.env === target.env)
      if (entry) out.receipts.push('知识条目 ' + entry.id + (entry.status === 'active' ? ' · 已发布' : ' · 已被替代'))
      else out.gaps.push('未核实复盘 ' + draft.id + ' 对应的知识条目。')
    }
    if (!verificationPassed(fault)) out.next.push('核对故障 ' + id + ' 的处置结果与验证记录。')
    if (draft?.status !== 'approved') out.next.push('在故障处理页核对 ' + id + ' 的复盘，发布前须审核。')
  }
  if (!out.faults.length) out.gaps.push('没有可核对的同目标故障回执。')
}

async function trace(input: TraceRequest): Promise<AlertTrace> {
  if (!valid(input?.notificationId) || !['view','check','link','unlink'].includes(input.action) ||
      (input.action !== 'view' && !valid(input.incidentId))) throw new IncidentError('告警引用无效')
  const notifications = (await readNotifications()).filter(n => n.id === input.notificationId)
  if (notifications.length !== 1) throw new IncidentError('通知不存在、重复或已清理。')
  const n = notifications[0]
  const currentTarget = async () => {
    const rows = (await readConnections()).filter(c => c.id === n.connectionId)
    if (rows.length !== 1) throw denied()
    return rows[0]
  }
  const target = n.connectionId ? await currentTarget() : undefined
  if (n.connectionId && (!target || !(Date.parse(target.updatedAt) <= Date.parse(n.createdAt)))) throw denied()
  if (!target && (input.action !== 'view' || n.metric !== 'runFailureCount')) throw denied()
  const out: AlertTrace = {
    id: n.id, runId: n.runId, canLink: false, faults: [], evidence: [], hypotheses: [], receipts: [], gaps: [], next: [],
    facts: ['站内通知 ' + n.id + ' · ' + n.createdAt,
      target ? [target.name, target.env, target.id].join(' · ') : '整批告警，仅显示统计',
      describeAlertCondition(n.metric, n.operator, n.threshold) + ' · 触发值 ' + formatAlertValue(n.metric, n.value)],
    handover: ''
  }
  let run: ScheduledRunRecord | undefined
  if (n.runId) {
    const rows = (await readScheduledRuns(true)).filter(row => row.id === n.runId)
    if (rows.length > 1) throw new IncidentError('运行编号重复，无法唯一定位。')
    run = rows[0]
    if (run) addRun(out, run, n, target)
    else out.gaps.push('运行 ' + n.runId + ' 不存在或已清理，原结果不可用。')
  } else out.gaps.push('通知未记录运行编号，无法定位原结果。')
  const taskId = n.taskId ?? run?.taskId
  if (taskId) {
    const task = (await readScheduledTasks()).find(t => t.id === taskId)
    out.facts.push('原计划编号 ' + taskId)
    if (task && (!target || (task.connectionIds.includes(target.id) &&
      (!task.localRevisions || task.localRevisions[target.id] === target.updatedAt))) && task.templateId === n.templateId) {
      out.facts.push('当前计划 · ' + task.name + ' · ' + task.cron + (task.enabled ? ' · 启用' : ' · 暂停'))
    } else out.gaps.push('当前计划已清理或范围发生变化。')
  }
  if (target) {
    if (identity(await currentTarget()) !== identity(target)) throw denied()
    const link = notificationLink(n, target, input)
    out.incident = link.incident
    out.candidate = link.candidate
    out.canLink = !link.incident
    if (link.incomplete) out.gaps.push('站内索引存在缺口。')
    if (link.stale) out.gaps.push('外部监控快照过期或同步失败。')
    if (link.item) addInvestigation(out, link.item, target.id)
    else out.gaps.push('暂无可靠事件关联，需人工核对。')
    const ids = new Set(run?.faults?.eventIds ?? [])
    if (link.item?.linkedFaultId) ids.add(link.item.linkedFaultId)
    await addFaults(out, target, ids)
    if (ids.size && identity(await currentTarget()) !== identity(target)) throw denied()
  }
  if (!out.receipts.length) out.receipts.push('未记录可核实的审批与处置回执。')
  if (!out.hypotheses.length) out.hypotheses.push('尚无可引用的原因推测。')
  out.gaps.push('业务恢复尚无独立验收证据。')
  out.next.push('核实最新业务状态。补查前在原页面核对目标和授权。')
  const sections: [string, string[]][] = [['已确认事实',out.facts],['历史证据',out.evidence],['未证实推测',out.hypotheses],
    ['审批与回执',out.receipts],['未完成与缺口',out.gaps],['下一步',out.next]]
  out.handover = sections.map(([title, rows]) => [title, ...rows].join('\n')).join('\n\n')
  return out
}

export function traceAlert(input: TraceRequest) {
  return input?.action === 'view' ? trace(input) : withAlertLock(() => trace(input))
}
