import type { SqlFormatDialect } from './sql-format'

export interface SqlFavorite {
  id: string
  name: string
  sql: string
  dialect: SqlFormatDialect
  createdAt: number
}

export interface SqlTemplate {
  id: string
  name: string
  description: string
  sql: string
  dialect: SqlFormatDialect
}

export const FAVORITES_STORAGE_KEY = 'ops-agent:sql-favorites:v1'
export const MAX_FAVORITES = 50

const MYSQL_TEMPLATES: SqlTemplate[] = [
  {
    id: 'mysql-table-size',
    name: '表容量 Top 50',
    description: '按数据量排序查看当前库的表大小',
    dialect: 'mysql',
    sql: `SELECT TABLE_NAME,
       TABLE_ROWS,
       ROUND((DATA_LENGTH + INDEX_LENGTH) / 1024 / 1024, 2) AS size_mb
FROM information_schema.TABLES
WHERE TABLE_SCHEMA = DATABASE()
ORDER BY DATA_LENGTH DESC
LIMIT 50;`
  },
  {
    id: 'mysql-processlist',
    name: '当前活动会话',
    description: '查看非 Sleep 的数据库连接与执行时间',
    dialect: 'mysql',
    sql: `SELECT ID, USER, HOST, DB, COMMAND, TIME, STATE, LEFT(INFO, 200) AS INFO
FROM information_schema.PROCESSLIST
WHERE COMMAND <> 'Sleep'
ORDER BY TIME DESC;`
  },
  {
    id: 'mysql-tables',
    name: '库表清单',
    description: '列出当前库的表与视图',
    dialect: 'mysql',
    sql: `SELECT TABLE_NAME, TABLE_TYPE
FROM information_schema.TABLES
WHERE TABLE_SCHEMA = DATABASE()
ORDER BY TABLE_NAME;`
  }
]

const POSTGRES_TEMPLATES: SqlTemplate[] = [
  {
    id: 'pg-table-size',
    name: '表容量 Top 50',
    description: '按总大小排序查看用户表',
    dialect: 'postgres',
    sql: `SELECT relname AS table_name,
       n_live_tup AS live_rows,
       pg_size_pretty(pg_total_relation_size(relid)) AS total_size
FROM pg_stat_user_tables
ORDER BY pg_total_relation_size(relid) DESC
LIMIT 50;`
  },
  {
    id: 'pg-activity',
    name: '当前活动会话',
    description: '查看非 idle 的会话与最近查询',
    dialect: 'postgres',
    sql: `SELECT pid, usename, client_addr, state, query_start, LEFT(query, 200) AS query
FROM pg_stat_activity
WHERE state <> 'idle'
ORDER BY query_start;`
  },
  {
    id: 'pg-tables',
    name: 'Schema 表清单',
    description: '列出用户 Schema 下的表与视图',
    dialect: 'postgres',
    sql: `SELECT table_schema, table_name, table_type
FROM information_schema.tables
WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
ORDER BY table_schema, table_name;`
  }
]

export const SQL_TEMPLATES: SqlTemplate[] = [...MYSQL_TEMPLATES, ...POSTGRES_TEMPLATES]

function isFavorite(value: unknown): value is SqlFavorite {
  if (!value || typeof value !== 'object') return false
  const item = value as Record<string, unknown>
  return (
    typeof item.id === 'string' &&
    item.id.length > 0 &&
    typeof item.name === 'string' &&
    item.name.length > 0 &&
    typeof item.sql === 'string' &&
    item.sql.length > 0 &&
    (item.dialect === 'mysql' || item.dialect === 'postgres' || item.dialect === 'sqlite') &&
    typeof item.createdAt === 'number'
  )
}

export function parseFavorites(raw: string | null): SqlFavorite[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter(isFavorite).slice(0, MAX_FAVORITES)
  } catch {
    return []
  }
}

export function addFavorite(
  favorites: readonly SqlFavorite[],
  input: { name: string; sql: string; dialect: SqlFormatDialect }
): SqlFavorite[] {
  const name = input.name.trim().slice(0, 60)
  const sql = input.sql.trim()
  if (!name || !sql) return [...favorites]

  const item: SqlFavorite = {
    id: `fav-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    name,
    sql,
    dialect: input.dialect,
    createdAt: Date.now()
  }
  return [item, ...favorites].slice(0, MAX_FAVORITES)
}

export function removeFavorite(
  favorites: readonly SqlFavorite[],
  id: string
): SqlFavorite[] {
  return favorites.filter((item) => item.id !== id)
}

export function templatesFor(dialect: SqlFormatDialect): SqlTemplate[] {
  return SQL_TEMPLATES.filter((item) => item.dialect === dialect)
}

export function filterSnippets<T extends { name: string; sql: string }>(
  items: readonly T[],
  query: string
): T[] {
  const keyword = query.trim().toLowerCase()
  if (!keyword) return [...items]
  return items.filter(
    (item) =>
      item.name.toLowerCase().includes(keyword) || item.sql.toLowerCase().includes(keyword)
  )
}
