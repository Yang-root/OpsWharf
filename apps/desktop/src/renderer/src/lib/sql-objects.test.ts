import { describe, expect, it } from 'vitest'
import { buildSelectSql, namespaceLabel, quoteIdentifier } from './sql-objects'

describe('quoteIdentifier', () => {
  it('MySQL 使用反引号并转义内部反引号', () => {
    expect(quoteIdentifier('orders', 'mysql')).toBe('`orders`')
    expect(quoteIdentifier('a`b', 'mysql')).toBe('`a``b`')
  })

  it('PostgreSQL 使用双引号并转义内部双引号', () => {
    expect(quoteIdentifier('orders', 'postgres')).toBe('"orders"')
    expect(quoteIdentifier('a"b', 'postgres')).toBe('"a""b"')
  })

  it('SQLite 与 PostgreSQL 一样使用双引号', () => {
    expect(quoteIdentifier('orders', 'sqlite')).toBe('"orders"')
    expect(quoteIdentifier('a"b', 'sqlite')).toBe('"a""b"')
  })
})

describe('buildSelectSql', () => {
  it('生成 MySQL 查询', () => {
    expect(buildSelectSql('shop', 'orders', 'mysql')).toBe(
      'SELECT *\nFROM `shop`.`orders`\nLIMIT 100;'
    )
  })

  it('生成 PostgreSQL 查询', () => {
    expect(buildSelectSql('public', 'orders', 'postgres')).toBe(
      'SELECT *\nFROM "public"."orders"\nLIMIT 100;'
    )
  })

  it('生成 SQLite 查询', () => {
    expect(buildSelectSql('main', 'orders', 'sqlite')).toBe(
      'SELECT *\nFROM "main"."orders"\nLIMIT 100;'
    )
  })
})

describe('namespaceLabel', () => {
  it('区分数据库与 Schema', () => {
    expect(namespaceLabel('mysql')).toBe('数据库')
    expect(namespaceLabel('postgres')).toBe('Schema')
  })
})
