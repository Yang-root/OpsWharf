import type { AlertNotification } from '../../shared/api'
import type { TraceIncident, TraceRequest } from '../../shared/alert-trace'
import { findIncident, IncidentError, persist, transaction, type StoredIncident } from '../models/incident.repository'
import { identity, notificationEvidence, notificationRef, type Resource } from './incident.model'

const denied = () => new IncidentError('事件不存在、来源失效或目标不匹配，请核对环境与连接。')
const status = { open: '待处理', claimed: '处理中', closed: '已关闭' }

function describe(item: StoredIncident, manual: boolean): TraceIncident {
  return { id: item.id, version: item.version, source: item.source, manual,
    label: [item.source === 'local' ? '站内事件' : '外部监控事件', item.env, status[item.status],
      new Date(item.startsAt).toISOString()].join(' · ') }
}

/** 仅查已存索引。不可为补索引调用 indexNotifications，它会触发自动诊断。 */
export function notificationLink(n: AlertNotification, target: Resource | undefined, input: TraceRequest) {
  const ref = notificationRef(n)
  return transaction((db, settings) => {
    function resolve(id: string) {
      const event = findIncident(db, id)
      if (!target || event.binding !== identity(target) || (event.env && event.env !== target.env) ||
          (event.source === 'external' && (!event.origin || event.origin !== settings.origin))) throw denied()
      return event
    }
    const saved = db.prepare('SELECT incident,manual FROM notification_links WHERE ref=?').get(ref)
    let id = saved ? String(saved.incident) : ''
    let manual = !!saved?.manual
    if (!saved && target) {
      // 老版本没有关系表。只接受一条完全相同的站内证据，不解析前缀、名称或时间窗口。
      const rows = db.prepare(`SELECT id FROM events WHERE json_extract(data,'$.source')='local'
        AND json_extract(data,'$.fingerprint')=? AND json_extract(data,'$.instance')=?
        AND EXISTS(SELECT 1 FROM json_each(events.data,'$.evidence') WHERE value=?) LIMIT 2`)
        .all(n.ruleId, target.id, notificationEvidence(n))
      if (rows.length > 1) throw new IncidentError('历史证据存在冲突，无法唯一定位。')
      if (rows.length) id = String(rows[0].id)
    }
    let item = id ? resolve(id) : undefined
    let candidate: TraceIncident | undefined
    if (input.action !== 'view') {
      const next = resolve(input.incidentId!)
      const unlink = input.action === 'unlink'
      if (unlink ? !manual || next.id !== id : !!id || next.status === 'closed') {
        throw new IncidentError('事件状态或关联已变化，请刷新。')
      }
      if (input.action === 'check') candidate = describe(next, true)
      else {
        if (input.version !== next.version) throw new IncidentError('事件已改变，请再次核对。')
        if (unlink) db.prepare('DELETE FROM notification_links WHERE ref=? AND manual=1').run(ref)
        else db.prepare('INSERT INTO notification_links VALUES(?,?,1)').run(ref, next.id)
        next.timeline.push(new Date().toISOString() + (unlink ? ' · 解除通知关联 ' : ' · 人工关联通知 ') + n.id)
        persist(db, next)
        manual = !unlink
        item = unlink ? undefined : next
      }
    }
    return { item, incident: item && describe(item, manual), candidate,
      incomplete: settings.gap || !!settings.localError,
      stale: item?.source === 'external' && (!!settings.error || Date.now() - settings.lastSuccess > 120000) }
  })
}
