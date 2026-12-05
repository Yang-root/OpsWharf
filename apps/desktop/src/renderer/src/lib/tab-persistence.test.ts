import { describe, expect, it } from 'vitest'
import {
  MAX_PERSISTED_TABS,
  parsePersistedWorkspace,
  serializePersistedWorkspace,
  type PersistedSqlTab
} from './tab-persistence'

const tab: PersistedSqlTab = {
  id: 'sql-c1-1',
  connectionId: 'c1',
  connectionName: '订单库',
  title: '订单库',
  readonly: false,
  dialect: 'mysql',
  sql: 'SELECT 1;'
}

describe('parsePersistedWorkspace', () => {
  it('解析合法 Tab 并恢复 activeId', () => {
    const raw = JSON.stringify({ tabs: [tab], activeId: 'sql-c1-1' })
    expect(parsePersistedWorkspace(raw)).toEqual({ tabs: [tab], activeId: 'sql-c1-1' })
  })

  it('接受 SQLite 方言', () => {
    const sqliteTab: PersistedSqlTab = { ...tab, id: 'sql-c2-1', dialect: 'sqlite' }
    const raw = JSON.stringify({ tabs: [sqliteTab], activeId: 'sql-c2-1' })
    expect(parsePersistedWorkspace(raw).tabs[0]?.dialect).toBe('sqlite')
  })

  it('activeId 不存在时回退到第一个', () => {
    const raw = JSON.stringify({ tabs: [tab], activeId: 'missing' })
    expect(parsePersistedWorkspace(raw).activeId).toBe('sql-c1-1')
  })

  it('损坏数据与非法条目被忽略', () => {
    expect(parsePersistedWorkspace(null)).toEqual({ tabs: [], activeId: null })
    expect(parsePersistedWorkspace('{bad')).toEqual({ tabs: [], activeId: null })
    expect(parsePersistedWorkspace(JSON.stringify({ tabs: [{ id: '' }, tab] }))).toEqual({
      tabs: [tab],
      activeId: 'sql-c1-1'
    })
  })

  it('限制最大数量', () => {
    const many = Array.from({ length: MAX_PERSISTED_TABS + 5 }, (_, index) => ({
      ...tab,
      id: `sql-c1-${index}`
    }))
    expect(parsePersistedWorkspace(JSON.stringify({ tabs: many })).tabs).toHaveLength(
      MAX_PERSISTED_TABS
    )
  })
})

describe('serializePersistedWorkspace', () => {
  it('序列化并校正 activeId', () => {
    const parsed = JSON.parse(serializePersistedWorkspace([tab], 'missing')) as {
      tabs: PersistedSqlTab[]
      activeId: string
    }
    expect(parsed.tabs).toEqual([tab])
    expect(parsed.activeId).toBe('sql-c1-1')
  })
})
