import { describe, expect, it } from 'vitest'
import type { QueryCell } from '@shared/api'
import {
  applyResultView,
  filterRows,
  isPageableSql,
  sortRows,
  type ResultFilter,
  type ResultSort
} from './result-view'

const COLUMNS = ['id', 'name', 'amount']
const ROWS: QueryCell[][] = [
  [1, 'alice', 30],
  [2, 'bob', null],
  [3, 'carol', '100'],
  [4, 'dave', 20]
]

describe('sortRows', () => {
  it('按数值升序并保持稳定', () => {
    const sort: ResultSort = { column: 'amount', direction: 'asc' }
    expect(sortRows(COLUMNS, ROWS, sort).map((row) => row[0])).toEqual([4, 1, 3, 2])
  })

  it('降序时空值仍在最后', () => {
    const sort: ResultSort = { column: 'amount', direction: 'desc' }
    expect(sortRows(COLUMNS, ROWS, sort).map((row) => row[0])).toEqual([3, 1, 4, 2])
  })

  it('按文本排序支持中文与数字', () => {
    const sort: ResultSort = { column: 'name', direction: 'asc' }
    expect(sortRows(COLUMNS, ROWS, sort).map((row) => row[1])).toEqual([
      'alice',
      'bob',
      'carol',
      'dave'
    ])
  })

  it('列不存在时返回原顺序', () => {
    const sort: ResultSort = { column: 'missing', direction: 'asc' }
    expect(sortRows(COLUMNS, ROWS, sort)).toEqual(ROWS)
  })
})

describe('filterRows', () => {
  it('包含匹配忽略大小写', () => {
    const filter: ResultFilter = { column: 'name', operator: 'contains', value: 'A' }
    expect(filterRows(COLUMNS, ROWS, filter).map((row) => row[0])).toEqual([1, 3, 4])
  })

  it('等于支持数值字符串', () => {
    const filter: ResultFilter = { column: 'amount', operator: 'equals', value: '100' }
    expect(filterRows(COLUMNS, ROWS, filter).map((row) => row[0])).toEqual([3])
  })

  it('不等于与大小比较', () => {
    const notEquals: ResultFilter = { column: 'name', operator: 'notEquals', value: 'bob' }
    expect(filterRows(COLUMNS, ROWS, notEquals).map((row) => row[0])).toEqual([1, 3, 4])

    const gt: ResultFilter = { column: 'amount', operator: 'gt', value: '25' }
    expect(filterRows(COLUMNS, ROWS, gt).map((row) => row[0])).toEqual([1, 3])

    const lt: ResultFilter = { column: 'amount', operator: 'lt', value: '25' }
    expect(filterRows(COLUMNS, ROWS, lt).map((row) => row[0])).toEqual([4])
  })

  it('空值与未知列不生效', () => {
    expect(filterRows(COLUMNS, ROWS, { column: 'name', operator: 'contains', value: '  ' })).toEqual(
      ROWS
    )
    expect(filterRows(COLUMNS, ROWS, { column: 'missing', operator: 'contains', value: 'a' })).toEqual(
      ROWS
    )
  })
})

describe('applyResultView', () => {
  it('先筛选再排序', () => {
    const filter: ResultFilter = { column: 'name', operator: 'contains', value: 'a' }
    const sort: ResultSort = { column: 'amount', direction: 'desc' }
    expect(applyResultView(COLUMNS, ROWS, sort, filter).map((row) => row[0])).toEqual([3, 1, 4])
  })
})

describe('isPageableSql', () => {
  it('识别 SELECT 与注释', () => {
    expect(isPageableSql('SELECT * FROM users')).toBe(true)
    expect(isPageableSql('  /* c */ select 1')).toBe(true)
    expect(isPageableSql('-- x\nSELECT 1')).toBe(true)
  })

  it('SHOW / EXPLAIN / 自带 LIMIT 不支持翻页', () => {
    expect(isPageableSql('SHOW TABLES')).toBe(false)
    expect(isPageableSql('EXPLAIN SELECT 1')).toBe(false)
    expect(isPageableSql('SELECT * FROM users LIMIT 10')).toBe(false)
    expect(isPageableSql('SELECT * FROM users OFFSET 10')).toBe(false)
    expect(isPageableSql('')).toBe(false)
  })
})
