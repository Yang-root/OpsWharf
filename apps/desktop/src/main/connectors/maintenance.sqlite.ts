import { DatabaseSync } from 'node:sqlite'

export interface SnapshotSummary {
  tables: number
  indexes: number
  views: number
  userVersion: number
  foreignKeyViolation: boolean
}

// 仅在一次性 worker 内运行，固定语句且不回传数据库内容。
export function verifySqliteFile(path: string): SnapshotSummary {
  const db = new DatabaseSync(path, { readOnly: true, allowExtension: false, timeout: 1500 })
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON')
    const integrity = db.prepare('PRAGMA integrity_check(1)').get()
    if (integrity?.integrity_check !== 'ok') throw new Error('integrity')
    const objects = db.prepare(
      "SELECT type, count(*) AS n FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' GROUP BY type"
    ).all()
    const count = (type: string) => Number(objects.find(row => row.type === type)?.n ?? 0)
    return {
      tables: count('table'), indexes: count('index'), views: count('view'),
      userVersion: Number(db.prepare('PRAGMA user_version').get()?.user_version),
      foreignKeyViolation: !!db.prepare('PRAGMA foreign_key_check').get()
    }
  } finally {
    db.close()
  }
}
