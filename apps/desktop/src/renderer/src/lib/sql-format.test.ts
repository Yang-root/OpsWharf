import { describe, expect, it } from 'vitest'
import { formatSql } from './sql-format'

describe('formatSql', () => {
  it('MySQL 关键字大写并换行', () => {
    const result = formatSql('select * from users where id=1 order by id', 'mysql')
    expect(result).toContain('SELECT')
    expect(result).toContain('FROM')
    expect(result).toContain('WHERE')
    expect(result).toContain('ORDER BY')
  })

  it('PostgreSQL 同样格式化', () => {
    const result = formatSql('select count(*) from users', 'postgres')
    expect(result).toContain('SELECT')
    expect(result).toContain('count(*)')
  })

  it('SQLite 使用 sqlite 方言格式化', () => {
    const result = formatSql('select * from users where id=1', 'sqlite')
    expect(result).toContain('SELECT')
    expect(result).toContain('FROM')
    expect(result).toContain('WHERE')
  })

  it('空 SQL 保持原样', () => {
    expect(formatSql('   ', 'mysql')).toBe('   ')
  })
})
