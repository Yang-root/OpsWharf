import { app } from 'electron'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Incident, MonitorState, CheckResult, PolicyOptions } from '../../shared/incidents'

export interface StoredIncident extends Incident {
  key: string
  origin: string
  binding: string
  linkedFaultId?: string
  attemptedAt?: number
  lastCheck?: CheckResult
  lastInvestigation?: import('../../shared/incidents').InvestigationReport
}
export interface StoredPolicy extends PolicyOptions {
  binding: string
  origin: string
  revision: string
  since: number
  last: string
}
export interface IncidentSettings extends Omit<MonitorState, 'hasToken'> {
  encrypted: string
  origin: string
  seen: string[]
  policyVersion?: number
  policies?: StoredPolicy[]
  attempts?: { id: string; at: number }[]
}
export class IncidentError extends Error {}

export function transaction<T>(operation: (db: DatabaseSync, settings: IncidentSettings) => T): T {
  const db = new DatabaseSync(join(app.getPath('userData'), 'incidents-v1.sqlite'))
  try {
    db.exec(`
      PRAGMA secure_delete=ON;
      BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS config(id INTEGER PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS events(id TEXT PRIMARY KEY, key TEXT NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS event_key ON events(key);
      CREATE TABLE IF NOT EXISTS notification_links(
        ref TEXT PRIMARY KEY, incident TEXT NOT NULL REFERENCES events(id), manual INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS mapping(key TEXT PRIMARY KEY, binding TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS service_topology(id TEXT PRIMARY KEY, revision TEXT NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS service_health(id TEXT PRIMARY KEY REFERENCES service_topology(id) ON DELETE CASCADE,
        revision TEXT NOT NULL, attempted INTEGER NOT NULL, sample TEXT);
    `)
    const row = db.prepare('SELECT data FROM config WHERE id=1').get()
    const settings: IncidentSettings = row ? JSON.parse(String(row.data)) : {
      version: 1, address: '', enabled: false, encrypted: '', origin: '', since: Date.now(),
      lastSuccess: 0, error: '', localError: '', gap: false, seen: []
    }
    const result = operation(db, settings)
    const json = JSON.stringify(settings)
    if (json !== row?.data) db.prepare('INSERT OR REPLACE INTO config VALUES(1,?)').run(json)
    db.exec('COMMIT')
    return result
  } finally {
    db.close()
  }
}

export function summaries(db: DatabaseSync): StoredIncident[] {
  // 列表不载入全部历史证据，避免大批量同步后产生过大的 IPC 响应。
  return db.prepare("SELECT json_set(json_remove(data, '$.lastInvestigation'), '$.timeline', json_array(), '$.evidence', json_array()) AS data FROM events")
    .all().map(row => JSON.parse(String(row.data)))
}

export function records(db: DatabaseSync, key?: string): StoredIncident[] {
  const rows = key ? db.prepare('SELECT data FROM events WHERE key=? ORDER BY rowid DESC LIMIT 1').all(key)
    : db.prepare('SELECT data FROM events').all()
  return rows.map(row => JSON.parse(String(row.data)))
}

export function findIncident(db: DatabaseSync, id: string): StoredIncident {
  const row = db.prepare('SELECT data FROM events WHERE id=?').get(id)
  if (!row) throw new IncidentError('找不到事件，请刷新列表')
  return JSON.parse(String(row.data))
}

export function persist(db: DatabaseSync, item: StoredIncident) {
  if (!item.version && Number(db.prepare('SELECT count(*) AS n FROM events').get()?.n) >= 5000) {
    throw new IncidentError('事件已达 5000 条上限，本次未写入，请核对本机存储')
  }
  if (item.evidence.length > 1000 || item.timeline.length > 500) throw new IncidentError('事件记录达到上限，请核对历史')
  item.version++
  db.prepare('INSERT INTO events VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data')
    .run(item.id, item.key, JSON.stringify(item))
}
