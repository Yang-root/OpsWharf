import type { QueryCell } from '@shared/api'

export type ResultSortDirection = 'asc' | 'desc'
export type ResultFilterOperator = 'contains' | 'equals' | 'notEquals' | 'gt' | 'lt'

export interface ResultSort {
  column: string
  direction: ResultSortDirection
}

export interface ResultFilter {
  column: string
  operator: ResultFilterOperator
  value: string
}

/** 与主进程分页判断保持一致：去注释后为 SELECT，且未自带 LIMIT / OFFSET。 */
export function isPageableSql(sql: string): boolean {
  const cleaned = sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n\r]*/g, ' ')
    .replace(/#[^\n\r]*/g, ' ')
  return /^select\b/i.test(cleaned.trim()) && !/\blimit\b|\boffset\b/i.test(cleaned)
}

function asText(value: QueryCell): string {
  return value === null ? '' : String(value)
}

function asNumber(value: QueryCell): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

function compareCells(a: QueryCell, b: QueryCell): number {
  const na = asNumber(a)
  const nb = asNumber(b)
  if (na !== null && nb !== null) return na - nb
  return asText(a).localeCompare(asText(b), 'zh-CN', { numeric: true })
}

/** 排序只作用于当前页；空值始终排在最后。 */
export function sortRows(
  columns: readonly string[],
  rows: readonly QueryCell[][],
  sort: ResultSort
): QueryCell[][] {
  const index = columns.indexOf(sort.column)
  if (index < 0) return [...rows]

  return rows
    .map((row, position) => ({ row, position }))
    .sort((left, right) => {
      const a = left.row[index] ?? null
      const b = right.row[index] ?? null
      if (a === null && b === null) return left.position - right.position
      if (a === null) return 1
      if (b === null) return -1

      const compared = compareCells(a, b)
      if (compared === 0) return left.position - right.position
      return sort.direction === 'asc' ? compared : -compared
    })
    .map((item) => item.row)
}

function cellEquals(cell: QueryCell, keyword: string): boolean {
  const cellNumber = asNumber(cell)
  const keywordNumber = asNumber(keyword)
  if (cellNumber !== null && keywordNumber !== null) return cellNumber === keywordNumber
  return asText(cell).toLowerCase() === keyword.toLowerCase()
}

function compareToValue(cell: QueryCell, keyword: string): number | null {
  if (cell === null) return null
  const cellNumber = asNumber(cell)
  const keywordNumber = asNumber(keyword)
  if (cellNumber !== null && keywordNumber !== null) return cellNumber - keywordNumber
  return asText(cell).localeCompare(keyword, 'zh-CN', { numeric: true })
}

/** 筛选只作用于当前页；值为空或列不存在时不过滤。 */
export function filterRows(
  columns: readonly string[],
  rows: readonly QueryCell[][],
  filter: ResultFilter
): QueryCell[][] {
  const index = columns.indexOf(filter.column)
  const keyword = filter.value.trim()
  if (index < 0 || keyword === '') return [...rows]

  return rows.filter((row) => {
    const cell = row[index] ?? null
    switch (filter.operator) {
      case 'contains':
        return asText(cell).toLowerCase().includes(keyword.toLowerCase())
      case 'equals':
        return cellEquals(cell, keyword)
      case 'notEquals':
        return !cellEquals(cell, keyword)
      case 'gt': {
        const compared = compareToValue(cell, keyword)
        return compared !== null && compared > 0
      }
      case 'lt': {
        const compared = compareToValue(cell, keyword)
        return compared !== null && compared < 0
      }
    }
  })
}

/** 先筛选再排序，得到结果表实际显示的行。 */
export function applyResultView(
  columns: readonly string[],
  rows: readonly QueryCell[][],
  sort: ResultSort | null,
  filter: ResultFilter | null
): QueryCell[][] {
  const filtered = filter ? filterRows(columns, rows, filter) : [...rows]
  return sort ? sortRows(columns, filtered, sort) : filtered
}
