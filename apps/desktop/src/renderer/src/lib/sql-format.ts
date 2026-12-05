import { format } from 'sql-formatter'

export type SqlFormatDialect = 'mysql' | 'postgres' | 'sqlite'

/** 格式化失败时保持原文，避免影响编辑。 */
export function formatSql(sql: string, dialect: SqlFormatDialect): string {
  if (!sql.trim()) return sql
  try {
    return format(sql, {
      language:
        dialect === 'postgres' ? 'postgresql' : dialect === 'sqlite' ? 'sqlite' : 'mysql',
      keywordCase: 'upper',
      tabWidth: 2
    })
  } catch {
    return sql
  }
}
