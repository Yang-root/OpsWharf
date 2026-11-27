export interface HistoryEntry {
  id: string
  connectionId: string
  connectionName: string
  sql: string
  at: number
}

export const MAX_HISTORY = 100

function isEntry(value: unknown): value is HistoryEntry {
  if (!value || typeof value !== 'object') return false
  const raw = value as Record<string, unknown>
  return (
    typeof raw.id === 'string' &&
    typeof raw.connectionId === 'string' &&
    typeof raw.connectionName === 'string' &&
    typeof raw.sql === 'string' &&
    raw.sql.length > 0 &&
    typeof raw.at === 'number' &&
    Number.isFinite(raw.at)
  )
}

/** 容错解析本地历史；损坏条目丢弃，最多保留 100 条。 */
export function parseHistory(raw: string | null): HistoryEntry[] {
  if (!raw) return []
  try {
    const value: unknown = JSON.parse(raw)
    if (!Array.isArray(value)) return []
    return value.filter(isEntry).slice(0, MAX_HISTORY)
  } catch {
    return []
  }
}

/** 历史搜索：匹配 SQL 或连接名称，不区分大小写。 */
export function filterHistory(entries: readonly HistoryEntry[], query: string): HistoryEntry[] {
  const keyword = query.trim().toLowerCase()
  if (!keyword) return [...entries]
  return entries.filter(
    (entry) =>
      entry.sql.toLowerCase().includes(keyword) ||
      entry.connectionName.toLowerCase().includes(keyword)
  )
}
