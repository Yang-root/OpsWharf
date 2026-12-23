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
