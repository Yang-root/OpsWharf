import { describe, expect, it } from 'vitest'
import { sliceStatement, splitStatements, tokenizeSql, type SqlDialect, type SqlToken } from './sql-lexer'

function significant(sql: string, dialect: SqlDialect = 'mysql'): SqlToken[] {
  return tokenizeSql(sql, dialect).filter((token) => token.kind !== 'whitespace')
}

function shapes(sql: string, dialect: SqlDialect = 'mysql'): Array<[string, string]> {
  return significant(sql, dialect).map((token) => [token.kind, token.text])
}

function firstOf(sql: string, kind: string, dialect: SqlDialect = 'mysql'): SqlToken | undefined {
  return significant(sql, dialect).find((token) => token.kind === kind)
}

describe('tokenizeSql · 字符串', () => {
  it('字符串中的 # 不作注释（MySQL）', () => {
    const tokens = significant("SELECT 'a#b' AS tag")
    expect(tokens.filter((t) => t.kind === 'comment')).toHaveLength(0)
    expect(firstOf("SELECT 'a#b' AS tag", 'string')?.text).toBe("'a#b'")
  })

  it("支持 '' 双写转义", () => {
    expect(firstOf("SELECT 'it''s'", 'string')?.text).toBe("'it''s'")
  })

  it('MySQL 支持反斜杠转义', () => {
    expect(firstOf("SELECT 'it\\'s'", 'string')?.text).toBe("'it\\'s'")
  })

  it('PostgreSQL 仅在 E 前缀下启用反斜杠转义', () => {
    expect(firstOf("SELECT E'a\\'b'", 'string', 'postgres')?.text).toBe("'a\\'b'")
    // 标准字符串里反斜杠不是转义，引号照常闭合
    expect(firstOf("SELECT 'a\\'", 'string', 'postgres')?.text).toBe("'a\\'")
  })

  it('PostgreSQL dollar-quote 整段为字符串', () => {
    expect(firstOf('SELECT $$a;b$$', 'string', 'postgres')?.text).toBe('$$a;b$$')
    expect(firstOf('SELECT $tag$x;y$tag$', 'string', 'postgres')?.text).toBe('$tag$x;y$tag$')
  })

  it('未闭合字符串直接拒绝', () => {
    expect(() => tokenizeSql("SELECT 'a", 'mysql')).toThrow('无法解析该语句')
    expect(() => tokenizeSql('SELECT $tag$x', 'postgres')).toThrow('无法解析该语句')
  })
})

describe('tokenizeSql · 引号标识符', () => {
  it('双引号内容不参与关键字匹配', () => {
    const tokens = significant('UPDATE t SET "where" = 1', 'postgres')
    const where = tokens.filter((t) => t.kind === 'keyword' && t.text.toLowerCase() === 'where')
    expect(where).toHaveLength(0)
    expect(firstOf('UPDATE t SET "where" = 1', 'quoted-identifier', 'postgres')?.text).toBe('"where"')
  })

  it('MySQL 反引号与 SQLite 方括号', () => {
    expect(firstOf('UPDATE t SET `where` = 1', 'quoted-identifier')?.text).toBe('`where`')
    expect(firstOf('SELECT [where] FROM t', 'quoted-identifier', 'sqlite')?.text).toBe('[where]')
  })
})

describe('tokenizeSql · 注释', () => {
  it('MySQL 的 # 是行注释', () => {
    expect(firstOf('SELECT 1 # c', 'comment')?.text).toBe('# c')
  })

  it('PostgreSQL / SQLite 的 # 是运算符', () => {
    for (const dialect of ['postgres', 'sqlite'] as const) {
      const tokens = significant('SELECT a # b FROM t', dialect)
      expect(tokens.filter((t) => t.kind === 'comment')).toHaveLength(0)
      expect(tokens.some((t) => t.kind === 'operator' && t.text === '#')).toBe(true)
    }
  })

  it('PostgreSQL 块注释可嵌套', () => {
    const comment = firstOf('SELECT /* /* x */ y */ 1', 'comment', 'postgres')
    expect(comment?.text).toBe('/* /* x */ y */')
  })

  it('MySQL 块注释遇第一个 */ 结束', () => {
    expect(firstOf('SELECT /* a */ 1', 'comment')?.text).toBe('/* a */')
  })

  it('未闭合块注释直接拒绝', () => {
    expect(() => tokenizeSql('SELECT /* a', 'postgres')).toThrow('无法解析该语句')
  })
})

describe('tokenizeSql · 括号深度', () => {
  it('括号内的 WHERE 深度为 1', () => {
    const where = significant('UPDATE t SET a=(SELECT 1 WHERE 1=1)', 'mysql').find(
      (t) => t.kind === 'keyword' && t.text.toLowerCase() === 'where'
    )
    expect(where?.depth).toBe(1)
  })

  it('顶层 WHERE 深度为 0', () => {
    const where = significant('DELETE FROM t WHERE id IN (SELECT 1)', 'mysql').find(
      (t) => t.kind === 'keyword' && t.text.toLowerCase() === 'where'
    )
    expect(where?.depth).toBe(0)
  })
})

describe('splitStatements', () => {
  it('按顶层分号切分', () => {
    expect(splitStatements('SELECT 1; DROP TABLE x', 'mysql')).toHaveLength(2)
  })

  it("字符串里的分号不切分", () => {
    expect(splitStatements("SELECT 'a;b' AS x", 'mysql')).toHaveLength(1)
    expect(splitStatements('SELECT $$a;b$$', 'postgres')).toHaveLength(1)
  })

  it('dollar-quote 内的分号不切分', () => {
    expect(splitStatements('DO $$ BEGIN DELETE FROM users; END $$', 'postgres')).toHaveLength(1)
  })

  it('结尾分号与空语句', () => {
    expect(splitStatements('SELECT 1;', 'mysql')).toHaveLength(1)
    expect(splitStatements(' ;  ; ', 'mysql')).toHaveLength(0)
    expect(splitStatements('-- only comment', 'mysql')).toHaveLength(0)
  })
})

describe('sliceStatement · 原样返回', () => {
  it('保留注释与字符串内容，只去掉首尾空白', () => {
    const sql = '  SELECT /* keep */ 1 ; '
    const [statement] = splitStatements(sql, 'mysql')
    expect(sliceStatement(sql, statement)).toBe('SELECT /* keep */ 1')
  })

  it('字符串里的分号保留', () => {
    const sql = "SELECT 'a;b'"
    const [statement] = splitStatements(sql, 'mysql')
    expect(sliceStatement(sql, statement)).toBe(sql)
  })
})

describe('tokenizeSql · 词法类型基本正确', () => {
  it('关键字与标识符分开', () => {
    expect(shapes('SELECT count FROM t')).toEqual([
      ['keyword', 'SELECT'],
      ['identifier', 'count'],
      ['keyword', 'FROM'],
      ['identifier', 't']
    ])
  })
})
