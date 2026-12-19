import type { DatabaseSync } from 'node:sqlite'
import type { ImpactReport, TopologyRoute } from '../../shared/incidents'
import { IncidentError } from './incident.repository'

export type Sample = NonNullable<ImpactReport['items'][number]['health']>

function decode(raw: string, attempted: number): Sample | undefined {
  try {
    const {at,status,total,unhealthy} = JSON.parse(raw)
    if (at !== attempted || !Number.isSafeInteger(at)) return
    if (status === 'timeout' || status === 'missing') return {at,status}
    if (![total,unhealthy].every(n => Number.isSafeInteger(n) && n >= 0) || unhealthy > total) return
    if (status !== (!total ? 'empty' : unhealthy ? 'abnormal' : 'clear')) return
    return {at,status,total,unhealthy}
  } catch { return undefined }
}

export function readHealth(db: DatabaseSync, route: TopologyRoute) {
  const row = db.prepare('SELECT attempted,revision,sample FROM service_health WHERE id=?').get(route.id)
  const health: Sample | undefined = row?.revision === route.revision && row.sample
    ? decode(String(row.sample),Number(row.attempted)) : undefined
  return { retryAt:row ? Number(row.attempted)+60000 : 0, health }
}

export function reserveHealth(db: DatabaseSync, route: TopologyRoute) {
  const at = Date.now()
  if (readHealth(db,route).retryAt > at) throw new IncidentError('服务检查处于 60 秒冷却期')
  db.prepare('INSERT OR REPLACE INTO service_health(id,revision,attempted) VALUES(?,?,?)')
    .run(route.id,route.revision,at)
  return at
}

export function storeHealth(db: DatabaseSync, route: TopologyRoute, sample: Sample) {
  const saved = db.prepare('UPDATE service_health SET sample=? WHERE id=? AND revision=? AND attempted=?')
    .run(JSON.stringify(sample),route.id,route.revision,sample.at)
  if (!saved.changes) throw new IncidentError('检查已失效，请刷新')
}
