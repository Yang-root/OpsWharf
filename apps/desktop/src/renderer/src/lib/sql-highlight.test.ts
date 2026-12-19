import { MySQL, PostgreSQL, SQLite } from '@codemirror/lang-sql'
import { describe, expect, it } from 'vitest'
import { SQL_DIALECTS, sqlSemanticRanges } from './sql-highlight'

function roleTexts(sql: string, role: 'alias' | 'function'): string[] {
  return sqlSemanticRanges(sql, 'mysql')
    .filter((range) => range.role === role)
    .map((range) => sql.slice(range.from, range.to))
}

describe('SQL_DIALECTS', () => {
  it('按工作区方言映射到对应 CodeMirror SQL 方言', () => {
    expect(SQL_DIALECTS.mysql).toBe(MySQL)
    expect(SQL_DIALECTS.postgres).toBe(PostgreSQL)
    expect(SQL_DIALECTS.sqlite).toBe(SQLite)
  })

  it('保留各方言差异语法配置', () => {
    expect(SQL_DIALECTS.mysql.spec.hashComments).toBe(true)
    expect(SQL_DIALECTS.mysql.spec.identifierQuotes).toContain('`')
    expect(SQL_DIALECTS.postgres.spec.doubleDollarQuotedStrings).toBe(true)
    expect(SQL_DIALECTS.sqlite.spec.identifierQuotes).toContain('`')
  })
})

describe('sqlSemanticRanges', () => {
  it('识别 DBeaver 示例中的表别名定义与引用，不误标列名和引号别名', () => {
    const sql = [
      'SELECT o.order_no AS `订单号`, o.title AS `订单标题`',
      'FROM t_ad_order AS o',
      'LEFT JOIN t_user AS u ON u.id = o.user_id',
      'ORDER BY o.created_at DESC, o.order_no DESC',
      'LIMIT 200'
    ].join('\n')
    const aliases = roleTexts(sql, 'alias')
    expect(aliases).toContain('o')
    expect(aliases).toContain('u')
    expect(aliases.every((text) => text === 'o' || text === 'u')).toBe(true)
    expect(aliases.filter((text) => text === 'u')).toHaveLength(2)
    expect(aliases.filter((text) => text === 'o')).toHaveLength(6)
    expect(aliases).not.toContain('order_no')
    expect(aliases).not.toContain('user_id')
    expect(aliases).not.toContain('订单号')
  })

  it('识别隐式表别名与 AS 列别名', () => {
    const sql = 'SELECT u.id FROM users u WHERE u.active = TRUE'
    expect(roleTexts(sql, 'alias')).toEqual(['u', 'u', 'u'])
  })

  it('CAST 类型不作为别名，函数调用可识别', () => {
    const sql = 'SELECT CAST(amount AS CHAR) AS total, COUNT(*), NOW() FROM orders'
    expect(roleTexts(sql, 'alias')).toEqual(['total'])
    expect(roleTexts(sql, 'function')).toEqual(['CAST', 'COUNT', 'NOW'])
  })

  it('跳过字符串、注释与引号别名', () => {
    const sql = [
      "SELECT 'AS o' AS label FROM orders o -- AS x",
      'SELECT x AS `订单号` FROM t',
      'SELECT 1 # AS hidden'
    ].join('\n')
    expect(roleTexts(sql, 'alias')).toEqual(['label', 'o'])
  })
})
