import { randomUUID } from 'node:crypto'
import type { QueryResult } from '../../../shared/api'

export function createQueryArtifacts() {
  const entries = new Map<string, {
    connectionId: string; revision: string; sql: string; result: QueryResult
  }>()
  return {
    save(connectionId: string, revision: string, sql: string, result: QueryResult) {
      const id = randomUUID()
      entries.set(id, { connectionId, revision, sql, result })
      if (entries.size > 8) entries.delete(entries.keys().next().value!)
      return id
    },
    read(id: string, connectionId: string, revision: string) {
      const item = entries.get(id)
      if (!item || item.connectionId !== connectionId || item.revision !== revision) {
        throw new Error('结果已失效或目标不匹配，请重新查询')
      }
      return item
    }
  }
}
