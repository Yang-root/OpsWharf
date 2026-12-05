import type { QueryResult } from '../../shared/api'

export const QUERY_PAGE_LIMIT = 500
export const QUERY_PAGE_MAX = 2000

/** 只有 SELECT 可以用子查询包装翻页；SHOW / EXPLAIN / DESC 保持单页。 */
export function isPageableSelect(sql: string): boolean {
  const cleaned = sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n\r]*/g, ' ')
    .replace(/#[^\n\r]*/g, ' ')
  return /^select\b/i.test(cleaned.trim())
}

export function buildPageSql(sql: string, offset: number, limit: number): string {
  if (!Number.isInteger(offset) || offset < 0) {
    throw new Error('offset 必须是非负整数')
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > QUERY_PAGE_MAX) {
    throw new Error(`limit 需在 1-${QUERY_PAGE_MAX} 之间`)
  }
  // 直接追加 LIMIT/OFFSET 可保留原查询的 ORDER BY；已有 LIMIT/OFFSET 的语句暂不支持翻页
  if (/\blimit\b|\boffset\b/i.test(sql)) {
    throw new Error('包含 LIMIT / OFFSET 的查询暂不支持翻页')
  }
  // offset / limit 已校验为整数，直接拼入 SQL；原始语句已由只读守卫校验为单条语句
  return `${sql} LIMIT ${limit + 1} OFFSET ${offset}`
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
