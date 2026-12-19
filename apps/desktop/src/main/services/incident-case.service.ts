import type { FaultEventDetail, FaultEventSummary } from '../../shared/api'
import type { CaseFault, IncidentCase, IncidentCaseInput } from '../../shared/incidents'
import { readConnections } from '../models/connection.repository'
import { getFaultEvent, listFaultEvents } from '../models/fault.repository'
import { findIncident, transaction, persist, IncidentError, type StoredIncident } from '../models/incident.repository'
import { listPostmortemDrafts, insertAutomaticDraft } from '../models/postmortem.repository'
import { identity } from './incident.model'
import { isTerminalFaultStatus } from './fault.model'
import { verificationPassed } from './postmortem.model'
import { generatePostmortem } from './postmortem.service'

const day = 86400000
const unavailable = () => new IncidentError('事件已变更或资源不可用，请刷新后重试')
const validId = (value: unknown): value is string => typeof value === 'string' && /^[\w.:-]{1,128}$/.test(value)

function eligible(item: StoredIncident, fault: FaultEventSummary, connectionId: string, env: string) {
  const time = Date.parse(fault.createdAt)
  return validId(fault.id) && fault.connectionId === connectionId && fault.env === env &&
    (!item.env || item.env === env) && time >= item.startsAt - day && time <= item.lastAt + day
}

function summary(fault: FaultEventSummary): CaseFault {
  return {id:fault.id, status:fault.status, createdAt:fault.createdAt, container:fault.targetContainerName}
}

async function hasLink(fault: FaultEventDetail) {
  const target = (await readConnections()).find(c => c.id === fault.connectionId)
  if (!target || target.env !== fault.env) return false
  return transaction(db => {
    const rows = db.prepare("SELECT data FROM events WHERE json_extract(data, '$.linkedFaultId')=?").all(fault.id)
    return rows.some(row => {
      const item: StoredIncident = JSON.parse(String(row.data))
      return item.binding === identity(target) && eligible(item,fault,target.id,target.env)
    })
  })
}

async function generateLinked(faultId: string) {
  const event = await getFaultEvent(faultId)
  if (!event || !isTerminalFaultStatus(event.status) || !await hasLink(event)) return
  if ((await listPostmortemDrafts()).some(d => d.eventId === event.id)) return
  const draft = await generatePostmortem({ eventId:event.id }, {
    scope: new Set([event.connectionId]), deps: { getFaultEvent: async () => event }
  })
  await insertAutomaticDraft(draft, async () => {
    const current = await getFaultEvent(event.id)
    return !!current && current.status === event.status && current.updatedAt === event.updatedAt &&
      current.connectionId === event.connectionId && current.env === event.env && await hasLink(current)
  })
}

const pending = new Map<string,Promise<void>>()
export function onCaseFault(event: Pick<FaultEventSummary,'id'|'status'>): Promise<void> {
  if (!isTerminalFaultStatus(event.status)) return Promise.resolve()
  const active = pending.get(event.id)
  if (active) return active
  // 失败时保留关联，界面可重新生成；不让复盘阻塞处置或触发自动重试。
  const task = generateLinked(event.id).catch(() => {}).finally(() => pending.delete(event.id))
  pending.set(event.id,task)
  return task
}

export async function incidentCase(input: IncidentCaseInput): Promise<IncidentCase> {
  if (!input || !validId(input.incidentId) || !validId(input.connectionId) || !Number.isInteger(input.version) ||
    !['view','link','unlink','retry'].includes(input.action) ||
    (input.action === 'link' ? !validId(input.faultId) : input.faultId !== undefined)) throw new IncidentError('处置关联参数无效')
  const { incidentId, connectionId, version, action, faultId } = input
  const events = await listFaultEvents({ connectionId, limit:500 })
  const target = (await readConnections()).find(c => c.id === connectionId)
  if (!target || target.type !== 'ssh') throw unavailable()
  const binding = identity(target)
  const item = transaction(db => {
    const record = findIncident(db,incidentId)
    if (record.version !== version || record.binding !== binding || record.env && record.env !== target.env) throw unavailable()
    if (action === 'link' || action === 'unlink') {
      if (record.status === 'closed') throw new IncidentError('已关闭事件不能更改关联')
      const at = new Date().toISOString()
      if (action === 'link') {
        const fault = events.find(f => f.id === faultId)
        if (record.linkedFaultId || !fault || !eligible(record,fault,connectionId,target.env)) throw new IncidentError('请选择本事件可关联的故障')
        record.linkedFaultId = fault.id
        record.timeline.push(at + ' · 关联故障 ' + fault.id)
      } else {
        if (!record.linkedFaultId) throw new IncidentError('暂无关联故障')
        record.timeline.push(at + ' · 解除故障关联 ' + record.linkedFaultId)
        delete record.linkedFaultId
      }
      persist(db, record)
    }
    return record
  })
  const candidates = events.filter(f => eligible(item,f,connectionId,target.env))
  const linked = item.linkedFaultId ? candidates.find(f => f.id === item.linkedFaultId) : undefined
  const terminal = !!linked && isTerminalFaultStatus(linked.status)
  if (action === 'retry' && !terminal) throw new IncidentError('关联故障尚未结束或不可用')
  if (linked && terminal && (action === 'link' || action === 'retry')) await onCaseFault(linked)
  const draft = linked && (await listPostmortemDrafts()).find(d => d.eventId === linked.id && d.connectionId === connectionId)
  const current = (await readConnections()).find(c => c.id === connectionId)
  if (!current || identity(current) !== binding || transaction(db => findIncident(db,incidentId).version) !== item.version) throw unavailable()
  const attempts = linked?.verification?.attempts ?? 0
  const verification = linked?.verification?.result ?? null
  return {
    version:item.version, candidates:candidates.map(summary), linked:linked ? summary(linked) : null,
    unavailable:!!item.linkedFaultId && !linked, terminal, attempts, verification,
    verified: !!linked && verificationPassed(linked),
    draft:draft ? {id:draft.id,status:draft.status} : null
  }
}
