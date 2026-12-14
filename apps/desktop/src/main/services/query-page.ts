import { splitStatements, type SqlDialect } from './sql-lexer'
import type { QueryResult } from '../../shared/api'

export const QUERY_PAGE_LIMIT = 500
export const QUERY_PAGE_MAX = 2000

export function isPageableSelect(sql: string, dialect: SqlDialect = 'mysql'): boolean {
  const statements = splitStatements(sql, dialect)
  if (statements.length !== 1) return false
  const tokens = statements[0].filter(t => !t.depth && t.kind !== 'comment' && t.kind !== 'whitespace')
  return tokens[0]?.text.toLowerCase() === 'select' &&
    !tokens.some(t => /^(limit|offset|fetch)$/i.test(t.text))
}

export function buildPageSql(sql: string, offset: number, limit: number, dialect: SqlDialect = 'mysql'): string {
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new Error('offset 必须是非负整数')
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > QUERY_PAGE_MAX) {
    throw new Error(`limit 需在 1-${QUERY_PAGE_MAX} 之间`)
  }
  // 直接追加 LIMIT/OFFSET 可保留原查询的 ORDER BY；已有 LIMIT/OFFSET 的语句暂不支持翻页
  if (!isPageableSelect(sql, dialect)) {
    throw new Error('包含 LIMIT / OFFSET 的查询暂不支持翻页')
  }
  // offset / limit 已校验为整数，直接拼入 SQL；原始语句已由只读守卫校验为单条语句
  const last = splitStatements(sql, dialect)[0].at(-1)
  const separator = last?.kind === 'comment' ? '\n' : ' '
  return `${sql}${separator}LIMIT ${limit + 1} OFFSET ${offset}`
}

/** 多取 1 行判断是否还有下一页，返回时只保留 limit 行。 */
export function finalizePageResult(base: QueryResult, offset: number, limit: number): QueryResult {
  // 连接器按 limit + 1 取回，多出的那一行说明还有下一页
  const hasMore = base.rows.length > limit
  const rows = base.rows.slice(0, limit)
  return {
    ...base,
    rows,
    rowCount: offset + rows.length,
    truncated: hasMore,
    page: { offset, limit, hasMore }
  }
}
