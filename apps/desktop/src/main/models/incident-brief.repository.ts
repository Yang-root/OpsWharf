import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { app } from 'electron'
import type { CheckResult } from '../../shared/incidents'
import type { BriefItem, ObservationHealth } from '../../shared/incident-brief'

type Row = Omit<BriefItem,'mapped'> & { binding: string; version: number; checkedAt: number | null; checkStatus: CheckResult['status'] | null }

export function readIncidentSnapshot(): { items: Row[]; health: ObservationHealth } {
  const file = join(app.getPath('userData'), 'incidents-v1.sqlite')
  if (!existsSync(file)) return { items: [], health: { lastSuccess: 0, gap: false, error: '', localError: '' } }
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    db.exec('BEGIN')
    const status = db.prepare(`SELECT json_extract(data,'$.lastSuccess') AS lastSuccess,
      json_extract(data,'$.gap') AS gap, json_extract(data,'$.error') != '' AS failed,
      json_extract(data,'$.localError') != '' AS localFailed FROM config WHERE id=1`).get()
    if (!status) throw new Error('事件中心尚未初始化')
    const rows = db.prepare(`SELECT json_extract(e.data,'$.binding') AS binding,
      json_extract(e.data,'$.version') AS version,
      json_extract(e.data,'$.lastCheck.at') AS checkedAt, json_extract(e.data,'$.lastCheck.status') AS checkStatus,
      json_extract(e.data,'$.source') AS source, json_extract(e.data,'$.status') AS status,
      json_extract(e.data,'$.severity') AS severity, json_extract(e.data,'$.observation') AS observation,
      json_extract(e.data,'$.startsAt') AS startsAt, json_extract(e.data,'$.lastAt') AS lastAt,
      json_extract(e.data,'$.owner') != '' AS assigned, json_array_length(e.data,'$.evidence') AS evidenceCount,
      json_extract(e.data,'$.origin') = json_extract(c.data,'$.origin') AS sourceCurrent, e.id
      FROM events e JOIN config c ON c.id=1`).all()
    return {
      items: rows.map(r => ({ ...r, assigned: !!r.assigned, sourceCurrent: !!r.sourceCurrent } as Row)),
      health: { lastSuccess: Number(status.lastSuccess), gap: !!status.gap,
        error: status.failed ? 'failed' : '', localError: status.localFailed ? 'failed' : '' }
    }
  } finally { db.close() }
}
