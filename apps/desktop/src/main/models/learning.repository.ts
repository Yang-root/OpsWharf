import { existsSync } from 'node:fs'
import type { DatabaseSync } from 'node:sqlite'
import type { LearningEntry } from '../../shared/api'
import { agentTaskDbPath, withAgentTaskDb } from './agent-task.repository'

function entries(db:DatabaseSync) {
  const rows = db.prepare('SELECT data FROM agent_learning WHERE data IS NOT NULL ORDER BY changed_at DESC').all()
  return rows.map(row=>JSON.parse(String(row.data)) as LearningEntry)
}
export const readLearning = () => existsSync(agentTaskDbPath()) ? withAgentTaskDb(entries) : []
export function updateLearning<T>(fn:(rows:LearningEntry[],save:(row:LearningEntry,remove?:boolean)=>void)=>T) {
  return withAgentTaskDb(db=>fn(entries(db),(row,remove=false)=>{
    const result = db.prepare('UPDATE agent_learning SET data=?,changed_at=? WHERE task_id=?').run(
      remove ? null : JSON.stringify(row),row.updatedAt,row.reflection.taskId)
    if (!result.changes) throw Error('复盘记录已变化')
  }))
}
const SETTINGS_TABLE = 'CREATE TABLE IF NOT EXISTS agent_learning_settings(key TEXT PRIMARY KEY, value TEXT NOT NULL)'
/** 自动学习默认开启；无数据库文件时不创建文件。 */
export function readAutoLearning(): boolean {
  if (!existsSync(agentTaskDbPath())) return true
  return withAgentTaskDb(db => {
    db.exec(SETTINGS_TABLE)
    const row = db.prepare("SELECT value FROM agent_learning_settings WHERE key='auto'").get() as {value?:unknown}|undefined
    return row?.value !== '0'
  })
}
export function writeAutoLearning(enabled:boolean): void {
  withAgentTaskDb(db => {
    db.exec(SETTINGS_TABLE)
    db.prepare("INSERT OR REPLACE INTO agent_learning_settings(key,value) VALUES('auto',?)").run(enabled ? '1' : '0')
  })
}
export function captureLearning(row:LearningEntry,update:(prior:LearningEntry)=>void) {
  withAgentTaskDb(db=>{
    const inserted = db.prepare('INSERT OR IGNORE INTO agent_learning(task_id,data,changed_at) VALUES(?,?,?)')
      .run(row.reflection.taskId,JSON.stringify(row),row.updatedAt)
    if (!inserted.changes || !row.reflection.reused.length) return
    for (const prior of entries(db)) {
      const c = prior.candidate
      if (c.status !== 'approved' || !row.reflection.reused.includes(c.id+'@'+c.version)) continue
      update(prior)
      db.prepare('UPDATE agent_learning SET data=?,changed_at=? WHERE task_id=?')
        .run(JSON.stringify(prior),prior.updatedAt,prior.reflection.taskId)
    }
  })
}
