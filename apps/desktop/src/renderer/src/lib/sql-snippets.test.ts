import { describe, expect, it } from 'vitest'
import {
  addFavorite,
  filterSnippets,
  parseFavorites,
  removeFavorite,
  templatesFor,
  type SqlFavorite
} from './sql-snippets'

const favorite: SqlFavorite = {
  id: 'fav-1',
  name: '最近订单',
  sql: 'SELECT * FROM orders',
  dialect: 'mysql',
  createdAt: 1
}

describe('parseFavorites', () => {
  it('解析合法收藏并忽略非法条目', () => {
    const raw = JSON.stringify([favorite, { id: '', name: 'bad' }, null])
    expect(parseFavorites(raw)).toEqual([favorite])
  })

  it('损坏 JSON 返回空数组', () => {
    expect(parseFavorites('{bad')).toEqual([])
    expect(parseFavorites(null)).toEqual([])
  })
})

describe('addFavorite / removeFavorite', () => {
  it('新增收藏放在最前并限制上限', () => {
    const next = addFavorite([favorite], {
      name: '  表容量  ',
      sql: '  SELECT 1  ',
      dialect: 'postgres'
    })
    expect(next[0].name).toBe('表容量')
    expect(next[0].sql).toBe('SELECT 1')
    expect(next[0].dialect).toBe('postgres')
    expect(next).toHaveLength(2)
  })

  it('空名称或空 SQL 不新增', () => {
    expect(addFavorite([favorite], { name: ' ', sql: 'SELECT 1', dialect: 'mysql' })).toEqual([
      favorite
    ])
    expect(addFavorite([favorite], { name: 'x', sql: '  ', dialect: 'mysql' })).toEqual([
      favorite
    ])
  })

  it('按 id 删除', () => {
    expect(removeFavorite([favorite], 'fav-1')).toEqual([])
  })
})

describe('templatesFor / filterSnippets', () => {
  it('按方言返回内置模板', () => {
    expect(templatesFor('mysql').every((item) => item.dialect === 'mysql')).toBe(true)
    expect(templatesFor('postgres').length).toBeGreaterThan(0)
  })

  it('按名称或 SQL 搜索', () => {
    const items = templatesFor('mysql')
    expect(filterSnippets(items, '表容量').length).toBe(1)
    expect(filterSnippets(items, 'information_schema').length).toBeGreaterThan(0)
    expect(filterSnippets(items, '')).toHaveLength(items.length)
  })
})
