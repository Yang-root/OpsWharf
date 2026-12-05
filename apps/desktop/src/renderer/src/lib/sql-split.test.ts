import { describe, expect, it } from 'vitest'
import { splitSqlStatements } from './sql-split'

describe('splitSqlStatements', () => {
  it('按分号拆分并去掉空语句', () => {
    expect(splitSqlStatements('SELECT 1; SELECT 2;')).toEqual(['SELECT 1', 'SELECT 2'])
    expect(splitSqlStatements('SELECT 1;;  ;')).toEqual(['SELECT 1'])
  })

  it('忽略字符串中的分号', () => {
    expect(splitSqlStatements("SELECT 'a;b'; SELECT 2")).toEqual(["SELECT 'a;b'", 'SELECT 2'])
  })

  it('忽略注释中的分号', () => {
    expect(splitSqlStatements('SELECT 1 -- a;b\n; SELECT 2')).toEqual([
      'SELECT 1 -- a;b',
      'SELECT 2'
    ])
    expect(splitSqlStatements('SELECT 1 /* a;b */; SELECT 2')).toEqual([
      'SELECT 1 /* a;b */',
      'SELECT 2'
    ])
  })

  it('支持反引号与双引号标识符', () => {
    expect(splitSqlStatements('SELECT `a;b` FROM t; SELECT "c;d" FROM t')).toEqual([
      'SELECT `a;b` FROM t',
      'SELECT "c;d" FROM t'
    ])
  })

  it('支持 PostgreSQL dollar quote', () => {
    expect(splitSqlStatements('SELECT $$a;b$$; SELECT 2')).toEqual(['SELECT $$a;b$$', 'SELECT 2'])
    expect(splitSqlStatements('SELECT $tag$a;b$tag$; SELECT 2')).toEqual([
      'SELECT $tag$a;b$tag$',
      'SELECT 2'
    ])
  })

  it('处理结尾无分号与转义引号', () => {
    expect(splitSqlStatements("SELECT 'it\\'s;ok'")).toEqual(["SELECT 'it\\'s;ok'"])
    expect(splitSqlStatements('SELECT 1')).toEqual(['SELECT 1'])
    expect(splitSqlStatements('')).toEqual([])
  })
})
