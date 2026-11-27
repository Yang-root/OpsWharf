import { describe, expect, it } from 'vitest'
import { filterHistory, parseHistory, type HistoryEntry } from './history'

function entry(overrides: Partial<HistoryEntry> = {}): HistoryEntry {
  return {
    id: 'h1',
    connectionId: 'c1',
    connectionName: 'mysql-prod',
    sql: 'SELECT * FROM orders',
    at: 1,
    ...overrides
  }
}

describe('parseHistory', () => {
  it('解析合法数组并过滤损坏条目', () => {
    const raw = JSON.stringify([
      entry(),
      { id: 'bad' },
      entry({ id: 'h2', sql: 'UPDATE x SET y=1' })
    ])
    const parsed = parseHistory(raw)
    expect(parsed.map((item) => item.id)).toEqual(['h1', 'h2'])
  })

  it('容忍空值、非法 JSON 与非数组', () => {
    expect(parseHistory(null)).toEqual([])
    expect(parseHistory('not-json')).toEqual([])
    expect(parseHistory('{"a":1}')).toEqual([])
  })

  it('最多保留 100 条', () => {
    const raw = JSON.stringify(
      Array.from({ length: 130 }, (_, index) => entry({ id: `h-${index}` }))
    )
    expect(parseHistory(raw)).toHaveLength(100)
  })
})

describe('filterHistory', () => {
  const entries = [
    entry({ id: 'h1', sql: 'SELECT * FROM orders', connectionName: 'mysql-prod' }),
    entry({ id: 'h2', sql: 'SELECT COUNT(*) FROM users', connectionName: 'mysql-test' }),
    entry({ id: 'h3', sql: 'show tables', connectionName: 'shop' })
  ]

  it('按 SQL 与连接名匹配且忽略大小写', () => {
    expect(filterHistory(entries, 'ORDERS').map((item) => item.id)).toEqual(['h1'])
    expect(filterHistory(entries, 'mysql').map((item) => item.id)).toEqual(['h1', 'h2'])
    expect(filterHistory(entries, '  ')).toHaveLength(3)
  })
})
