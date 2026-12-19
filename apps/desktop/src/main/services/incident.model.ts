import { createHash, randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { AlertNotification } from '../../shared/api'
import type { Incident, IncidentUpdate, MonitorAlert } from '../../shared/incidents'
import { ALERT_METRIC_META, describeAlertCondition, formatAlertValue } from '../../shared/alert-meta'
import type { StoredConnection } from '../models/connection.repository'
import { IncidentError, persist, records, summaries, findIncident, type IncidentSettings, type StoredIncident } from '../models/incident.repository'

export type Resource = Pick<StoredConnection, 'id' | 'env' | 'host' | 'port' | 'updatedAt' | 'name'>
function hash(...values: unknown[]) {
  return createHash('sha256').update(JSON.stringify(values)).digest('hex')
}
export function identity(c: Resource) {
  return hash(c.id, c.env, c.host, c.port, c.updatedAt)
}
function mappingKey(item: StoredIncident) {
  return hash(item.origin, item.instance, item.env)
}
function base(): Pick<StoredIncident, 'id'|'version'|'owner'|'status'|'evidence'|'timeline'|'binding'|'resource'|'connectionId'> {
  return { id: randomUUID(), version: 0, owner: '', status: 'open', evidence: [], timeline: [],
    binding: '', resource: '', connectionId: '' }
}
export function project(item: StoredIncident, resources: Resource[]): Incident {
  const { key: _key, origin: _origin, binding, linkedFaultId: _fault, lastCheck: _last, lastInvestigation: _report, attemptedAt: _attempt, ...view } = item
  const match = binding ? resources.find(c => identity(c) === binding) : undefined
  return { ...view, resource: match?.name ?? '', connectionId: match?.id ?? '' }
}

export function notificationEvidence(n: AlertNotification) {
  return n.createdAt + ' · ' + describeAlertCondition(n.metric, n.operator, n.threshold)
    + ' · 实测 ' + formatAlertValue(n.metric, n.value) + ' · 通知 ' + n.id + (n.runId ? ' · 运行 ' + n.runId : '')
}

export function notificationRef(n: AlertNotification) {
  return hash(n.id, n.ruleId, n.taskId, n.runId, n.connectionId, n.createdAt, n.metric, n.operator, n.threshold, n.value)
}

export function indexLocal(db: DatabaseSync, s: IncidentSettings, all: AlertNotification[], resources: Resource[], created?: StoredIncident[]) {
  const rows = all.filter(n => Date.parse(n.createdAt) >= s.since)
    .sort((a,b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
  const seen = new Set(s.seen)
  if (rows.length >= 200 && !rows.some(n => seen.has(n.id))) s.gap = true
  for (const n of rows) {
    if (seen.has(n.id)) continue
    const time = Date.parse(n.createdAt)
    const target = resources.find(c => c.id === n.connectionId)
    const binding = target && Date.parse(target.updatedAt) <= time ? identity(target) : ''
    const key = hash('local', n.ruleId, n.taskId, n.connectionId, binding)
    let item = records(db, key)[0]
    if (!item || item.status === 'closed' || time - item.lastAt > 900000 || time < item.lastAt) {
      item = { ...base(), source: 'local', key, origin: '', binding, startsAt: time, lastAt: time,
        title: ALERT_METRIC_META[n.metric].label, severity: n.severity, fingerprint: n.ruleId,
        observation: 'threshold', instance: n.connectionId ?? '', env: target?.env ?? '' }
      created?.push(item)
    }
    item.lastAt = time
    item.severity = n.severity
    item.evidence.push(notificationEvidence(n))
    persist(db, item)
    db.prepare('INSERT OR IGNORE INTO notification_links VALUES(?,?,0)').run(notificationRef(n), item.id)
    seen.add(n.id)
  }
  s.seen = rows.map(n => n.id)
  s.localError = ''
}

export function snapshot(db: DatabaseSync, s: IncidentSettings, alerts: MonitorAlert[], resources: Resource[], at: number, created?: StoredIncident[]) {
  const current = new Set<string>()
  let added = 0, updated = 0, unmapped = 0
  const existing = new Map(summaries(db).filter(i => i.source === 'external' && i.origin === s.origin).map(i => [i.key,i]))
  for (const alert of alerts) {
    const key = hash(s.origin, alert.fingerprint, alert.startsAt, alert.instance, alert.env)
    if (current.has(key)) continue
    current.add(key)
    const row = existing.get(key)
    let item = row && findIncident(db, row.id)
    if (!item) {
      item = { ...base(), ...alert, key, origin: s.origin, source: 'external', lastAt: at }
      const saved = db.prepare('SELECT binding FROM mapping WHERE key=?').get(mappingKey(item))
      const matches = resources.filter(c => c.env === alert.env && c.host &&
        (c.host === alert.instance || c.host + ':' + c.port === alert.instance))
      if (saved) item.binding = String(saved.binding)
      else if (matches.length === 1) item.binding = identity(matches[0])
      created?.push(item)
      added++
    } else {
      updated++
    }
    if (!item.version || item.observation !== alert.observation || item.severity !== alert.severity) {
      item.evidence.push(new Date(at).toISOString() + ' · ' + alert.observation + ' · ' + alert.severity + ' · ' + alert.fingerprint)
    }
    if (!project(item, resources).connectionId) unmapped++
    const changed = item.observation !== alert.observation || item.severity !== alert.severity
    Object.assign(item, alert, { lastAt: at })
    // 仅观察时间变化时不使正在填写的认领表单失效。
    if (item.version && !changed) db.prepare('UPDATE events SET data=? WHERE id=?').run(JSON.stringify(item), item.id)
    else persist(db, item)
  }
  for (const summary of existing.values()) {
    if (current.has(summary.key) || summary.observation === 'missing') continue
    const item = findIncident(db, summary.id)
    item.observation = 'missing'
    item.evidence.push(new Date(at).toISOString() + ' · 完整快照未观察到，需核实')
    persist(db, item)
    updated++
  }
  s.lastSuccess = at
  s.error = ''
  return { at, added, updated, unmapped }
}

export function change(db: DatabaseSync, s: IncidentSettings, item: StoredIncident, input: IncidentUpdate, resources: Resource[]) {
  if (item.version !== input.version) throw new IncidentError('事件已变更，请刷新后再操作')
  if (item.status === 'closed') throw new IncidentError('事件已经关闭')
  const value = typeof input.value === 'string' ? input.value.trim() : ''
  if (input.action !== 'unbind' && (!value || value.length > 500)) throw new IncidentError('请填写有效内容，最多 500 字')
  let text: string
  switch (input.action) {
    case 'claim':
      if (value.length > 50) throw new IncidentError('负责人最多 50 字')
      item.owner = value
      item.status = 'claimed'
      text = '认领 · ' + value
      break
    case 'note': text = '备注 · ' + value; break
    case 'close': item.status = 'closed'; text = '关闭 · ' + value; break
    case 'bind':
    case 'unbind': {
      delete item.lastCheck
      delete item.lastInvestigation
      const c = resources.find(r => r.id === value)
      if (input.action === 'bind') {
        if (!c || (item.env && c.env !== item.env)) throw new IncidentError('连接不存在或环境不符')
        item.binding = identity(c)
        text = '绑定 · ' + c.name + ' · ' + c.id
      } else {
        text = '解除绑定'
        item.binding = ''
      }
      if (item.source === 'external' && item.origin === s.origin && item.instance && item.env) {
        db.prepare('INSERT OR REPLACE INTO mapping VALUES(?,?)').run(mappingKey(item), item.binding)
      }
      if (item.linkedFaultId) {
        text += ' · 已解除故障关联 ' + item.linkedFaultId
        delete item.linkedFaultId
      }
      break
    }
    default: throw new IncidentError('未知操作')
  }
  item.timeline.push(new Date().toISOString() + ' · ' + text)
  persist(db, item)
}
