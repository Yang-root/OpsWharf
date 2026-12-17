import { incidentBrief } from '../../shared/incident-brief'
import { readConnections } from '../models/connection.repository'
import { readIncidentSnapshot } from '../models/incident-brief.repository'
import { identity } from './incident.model'

const allowed = ['source','status','severity','connectionId','incidentId','hours','limit']
const rank = { critical: 0, warning: 1, info: 2 }

export async function queryIncidents(input: Record<string,unknown>, scope: ReadonlySet<string> | null) {
  const { connectionId, incidentId, source, severity, status, hours, limit = 10 } = input
  const invalid = (v: unknown, values: string[]) => v !== undefined && (typeof v !== 'string' || !values.includes(v))
  if (Object.keys(input).some(k => !allowed.includes(k)) ||
    invalid(source,['external','local']) || invalid(status,['open','closed','claimed','all']) ||
    invalid(severity,Object.keys(rank)) ||
    [connectionId,incidentId].some(id => id !== undefined && (typeof id !== 'string' || !/^[\w.-]{1,128}$/.test(id))) ||
    typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 30 ||
    (hours !== undefined && (typeof hours !== 'number' || !Number.isInteger(hours) || hours < 1 || hours > 720))) {
    throw new Error('事件查询条件无效')
  }
  if (typeof connectionId === 'string' && scope && !scope.has(connectionId)) throw new Error('连接不在授权范围')
  try {
    const resources = await readConnections()
    const bindings = new Map(resources.map(c => [identity(c),c.id]))
    const { items, health } = readIncidentSnapshot()
    const now = Date.now()
    const rows = items.filter(row => {
      const target = bindings.get(row.binding)
      if (scope && (!target || !scope.has(target))) return false
      if (connectionId && connectionId !== target) return false
      if (incidentId && incidentId !== row.id) return false
      if (source && row.source !== source || severity && row.severity !== severity) return false
      if (hours && row.lastAt < now - hours * 3600000) return false
      return status ? status === 'all' || row.status === status : !!incidentId || row.status !== 'closed'
    }).sort((a,b) => rank[a.severity] - rank[b.severity] || b.lastAt - a.lastAt || a.id.localeCompare(b.id))
    return {
      total: rows.length, truncated: rows.length > limit, scopeLimited: scope !== null,
      critical: rows.filter(r => r.severity === 'critical').length,
      unassigned: rows.filter(r => !r.assigned && r.status !== 'closed').length,
      items: rows.slice(0,limit).map(row => ({
        ...incidentBrief({ ...row, mapped: bindings.has(row.binding),
          lastCheck: bindings.has(row.binding) && row.checkedAt && row.checkStatus
            ? { at: row.checkedAt, status: row.checkStatus } : undefined }, health, now),
        connectionId: bindings.get(row.binding), version: row.version,
        lastCheck: bindings.has(row.binding) && row.checkedAt ? { at: row.checkedAt, status: row.checkStatus } : undefined
      })),
      note: '仅基于本地事件快照。引用事件编号，说明数据时效。查无匹配记录不能证明系统正常。'
    }
  } catch { throw new Error('本地事件快照暂不可用，请稍后刷新') }
}
