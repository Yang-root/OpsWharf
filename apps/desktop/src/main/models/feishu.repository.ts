import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { app } from 'electron'
import type { FeishuOptions, Delivery } from '../../shared/feishu'

export interface FeishuStore {
  revision: string
  encrypted: string
  options: FeishuOptions
  mutedUntil: number
  history: Delivery[]
  recent: string[]
  active: Record<string, number>
  attempts: number[]
}

export function defaults(): FeishuStore {
  return {
    revision: 'initial', encrypted: '', mutedUntil: 0,
    options: {
      enabled: false, alert: true, recovery: true, inspection: false,
      fault: false, diagnosis: false, independent: false, minimum: 'critical'
    },
    history: [], recent: [], active: {}, attempts: []
  }
}

// 工作台与独立节点交接时仍可能有投递在途，使用短事务避免互相覆盖。
export function withFeishuStore<T>(operation: (store: FeishuStore) => T, write = false): T {
  const path = join(app.getPath('userData'), 'feishu-v1.sqlite')
  if (!write && !existsSync(path)) return operation(defaults())
  const db = new DatabaseSync(path)
  try {
    db.exec('PRAGMA busy_timeout=200')
    if (write) {
      db.exec('PRAGMA secure_delete=ON; BEGIN IMMEDIATE; CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY, data TEXT NOT NULL)')
    }
    const row = db.prepare('SELECT data FROM settings WHERE id=1').get()
    const store: FeishuStore = row ? JSON.parse(String(row.data)) : defaults()
    store.options.diagnosis = store.options.diagnosis === true
    const result = operation(store)
    if (write) {
      db.prepare('INSERT OR REPLACE INTO settings VALUES(1, ?)').run(JSON.stringify(store))
      db.exec('COMMIT')
    }
    return result
  } finally {
    db.close()
  }
}
