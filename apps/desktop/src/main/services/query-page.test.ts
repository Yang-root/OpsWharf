import { describe, expect, it } from 'vitest'
import type { QueryResult } from '../../shared/api'
import { buildPageSql, finalizePageResult, isPageableSelect } from './query-page'

function baseResult(rowCount: number, rows: QueryResult['rows']): QueryResult {
  return {
    columns: ['n'],
    rows,
    rowCount,
    durationMs: 1,
    truncated: false
  }
}

describe('buildPageSql', () => {
  it('直接追加 LIMIT/OFFSET 以保留 ORDER BY', () => {
    expect(buildPageSql('SELECT * FROM users ORDER BY id', 500, 500)).toBe(
      'SELECT * FROM users ORDER BY id LIMIT 501 OFFSET 500'
    )
  })

  it('拒绝非法 offset / limit', () => {
    expect(() => buildPageSql('SELECT 1', -1, 500)).toThrow('offset')
    expect(() => buildPageSql('SELECT 1', 0, 0)).toThrow('limit')
    expect(() => buildPageSql('SELECT 1', 0, 5000)).toThrow('limit')
  })

  it('已有 LIMIT / OFFSET 的查询不翻页', () => {
    expect(() => buildPageSql('SELECT * FROM users LIMIT 10', 0, 500)).toThrow('LIMIT')
    expect(() => buildPageSql('SELECT * FROM users OFFSET 10', 0, 500)).toThrow('LIMIT')
  })
})

describe('isPageableSelect', () => {
  it('只允许 SELECT', () => {
    expect(isPageableSelect('SELECT 1')).toBe(true)
    expect(isPageableSelect('/* x */ select 1')).toBe(true)
    expect(isPageableSelect('SHOW TABLES')).toBe(false)
    expect(isPageableSelect('EXPLAIN SELECT 1')).toBe(false)
  })
})

describe('finalizePageResult', () => {
  it('多取的一行被截断并标记还有下一页', () => {
    const base = baseResult(
      1001,
      Array.from({ length: 501 }, (_, index) => [index])
    )
    const page = finalizePageResult(base, 0, 500)

    expect(page.rows).toHaveLength(500)
    expect(page.rowCount).toBe(500)
    expect(page.truncated).toBe(true)
    expect(page.page).toEqual({ offset: 0, limit: 500, hasMore: true })
  })

  it('恰好一页时没有下一页', () => {
    const base = baseResult(
      500,
      Array.from({ length: 500 }, (_, index) => [index])
    )
    const page = finalizePageResult(base, 0, 500)

    expect(page.rows).toHaveLength(500)
    expect(page.truncated).toBe(false)
    expect(page.page?.hasMore).toBe(false)
  })

  it('后续页保留 offset 与区间', () => {
    const base = baseResult(
      700,
      Array.from({ length: 200 }, (_, index) => [index])
    )
    const page = finalizePageResult(base, 500, 500)

    expect(page.rows).toHaveLength(200)
    expect(page.rowCount).toBe(700)
    expect(page.truncated).toBe(false)
    expect(page.page).toEqual({ offset: 500, limit: 500, hasMore: false })
  })
})

it('首屏限量只识别顶层分页并避免行尾注释吞掉 LIMIT', () => {
  expect(buildPageSql("SELECT 'offset', (SELECT 1 LIMIT 1) -- limit", 0, 500))
    .toContain('\nLIMIT 501 OFFSET 0')
  expect(isPageableSelect('SELECT 3 # 4 LIMIT 20', 'postgres')).toBe(false)
  expect(isPageableSelect('SELECT 1 FETCH FIRST 5 ROWS ONLY', 'postgres')).toBe(false)
})
