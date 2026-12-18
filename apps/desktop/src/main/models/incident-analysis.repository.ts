import { app } from 'electron'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { CheckResult, InvestigationReport } from '../../shared/incidents'

export function analysisSnapshot(id: string) {
  const db = new DatabaseSync(join(app.getPath('userData'),'incidents-v1.sqlite'), { readOnly:true })
  try {
    const row = db.prepare(`SELECT json_extract(e.data,'$.version') AS version,
      json_extract(e.data,'$.binding') AS binding, json_extract(e.data,'$.env') AS env,
      json_extract(e.data,'$.startsAt') AS start, json_extract(e.data,'$.lastAt') AS latest,
      json_extract(e.data,'$.status') AS status, json_extract(e.data,'$.observation') AS observation,
      json_extract(e.data,'$.lastCheck.at') AS sampled, json_extract(e.data,'$.lastCheck.status') AS result,
      json_extract(e.data,'$.lastCheck.metrics') AS metrics, json_extract(e.data,'$.lastInvestigation') AS investigation,
      json_extract(e.data,'$.source') AS source, json_extract(e.data,'$.origin') = json_extract(c.data,'$.origin') AS current,
      json_extract(c.data,'$.lastSuccess') AS synced, json_extract(c.data,'$.error') != '' AS failed,
      json_extract(c.data,'$.gap') OR json_extract(c.data,'$.localError') != '' AS incomplete
      FROM events e JOIN config c ON c.id=1 WHERE e.id=?`).get(id)
    if (!row) return null
    let investigation: InvestigationReport | undefined
    try {
      investigation = row.investigation ? JSON.parse(String(row.investigation)) as InvestigationReport : undefined
    } catch { investigation = undefined }
    return { ...row, start:Number(row.start), latest:Number(row.latest), sampled:Number(row.sampled),
      metrics: row.metrics ? JSON.parse(String(row.metrics)) as CheckResult['metrics'] : undefined,
      investigation,
      binding:String(row.binding), env:String(row.env), version:Number(row.version), status:String(row.status),
      observation:String(row.observation), result:String(row.result), source:String(row.source),
      current:!!row.current, synced:Number(row.synced), failed:!!row.failed, incomplete:!!row.incomplete }
  } finally { db.close() }
}
