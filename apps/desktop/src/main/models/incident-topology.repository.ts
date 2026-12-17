import type { DatabaseSync } from 'node:sqlite'
import type { TopologyFields } from '../../shared/incidents'
import { IncidentError } from './incident.repository'

export interface StoredRoute extends TopologyFields {
  reviewedAt?: string
  id: string
  revision: string
  binding: string
}

export function routes(db: DatabaseSync): StoredRoute[] {
  return db.prepare('SELECT id,revision,data FROM service_topology ORDER BY rowid').all()
    .map(row => ({ ...JSON.parse(String(row.data)), id: row.id, revision: row.revision }))
}

export function putRoute(db: DatabaseSync, route: StoredRoute) {
  const { id, revision, ...data } = route
  db.prepare('INSERT INTO service_topology VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,data=excluded.data')
    .run(id, revision, JSON.stringify(data))
}

export function removeRoute(db: DatabaseSync, id: string) {
  db.prepare('DELETE FROM service_topology WHERE id=?').run(id)
}

export function assertRouteCurrent(db: DatabaseSync, id: string, revision: string) {
  if (!db.prepare('SELECT 1 FROM service_topology WHERE id=? AND revision=?').get(id,revision))
    throw new IncidentError('服务拓扑已变更，请重新确认范围')
}
