import { describe, expect, it } from 'vitest'
import { assertWriteSql, isWriteSql } from './sql-write-guard'

describe('assertWriteSql', () => {
  it('允许单条 INSERT / UPDATE / DELETE', () => {
    expect(assertWriteSql('INSERT INTO users (id) VALUES (1)')).toEqual({
      kind: 'insert',
      statement: 'INSERT INTO users (id) VALUES (1)'
    })
    expect(assertWriteSql('  update users set name = "x" where id = 1; ')).toEqual({
      kind: 'update',
      statement: 'update users set name = "x" where id = 1'
    })
    expect(assertWriteSql('DELETE FROM users WHERE id = 1')).toEqual({
      kind: 'delete',
      statement: 'DELETE FROM users WHERE id = 1'
    })
  })

  it('拒绝无 WHERE 的 UPDATE / DELETE', () => {
    expect(() => assertWriteSql('UPDATE users SET name = "x"')).toThrow('必须包含 WHERE')
    expect(() => assertWriteSql('DELETE FROM users')).toThrow('必须包含 WHERE')
  })

  it('拒绝 DDL 与只读语句', () => {
    for (const sql of [
      'DROP TABLE users',
      'ALTER TABLE users ADD COLUMN x INT',
      'TRUNCATE TABLE users',
      'CREATE TABLE t (id INT)',
      'REPLACE INTO users (id) VALUES (1)',
      'SELECT 1'
    ]) {
      expect(() => assertWriteSql(sql)).toThrow()
    }
  })

  it('拒绝多语句', () => {
    expect(() => assertWriteSql('DELETE FROM users WHERE id = 1; DROP TABLE users')).toThrow(
      '只允许执行单条语句'
    )
  })

  it('支持 PostgreSQL 常见 DML 形态', () => {
    expect(
      assertWriteSql('INSERT INTO public.users (id) VALUES (1) ON CONFLICT (id) DO NOTHING')
    ).toMatchObject({ kind: 'insert' })
    expect(
      assertWriteSql('UPDATE public.users SET note = $1 WHERE id = $2 RETURNING id')
    ).toMatchObject({ kind: 'update' })
    expect(
      assertWriteSql('DELETE FROM public.users USING public.old_users WHERE users.id = old_users.id')
    ).toMatchObject({ kind: 'delete' })
  })

  it('拒绝 PostgreSQL 事务控制与匿名块', () => {
    for (const sql of [
      'BEGIN',
      'COMMIT',
      'DO $$ BEGIN DELETE FROM users; END $$',
      'WITH x AS (DELETE FROM users RETURNING *) SELECT * FROM x',
      'COPY users TO STDOUT'
    ]) {
      expect(() => assertWriteSql(sql)).toThrow()
    }
  })

  it('拒绝注释绕过与文件写入', () => {
    expect(assertWriteSql('/* SELECT */ DELETE FROM users WHERE id = 1')).toMatchObject({
      kind: 'delete'
    })
    expect(() => assertWriteSql('-- SELECT\nUPDATE users SET a = 1')).toThrow('必须包含 WHERE')
    expect(() => assertWriteSql('UPDATE users SET a = 1 WHERE id = 1 INTO OUTFILE "/tmp/x"')).toThrow(
      '禁止使用 INTO OUTFILE'
    )
    expect(() => assertWriteSql('   ')).toThrow('SQL 不能为空')
  })
})

describe('assertWriteSql · 顶层 WHERE（041）', () => {
  it('字符串里的 where 不满足条件', () => {
    expect(() => assertWriteSql("UPDATE users SET note = 'no where here'")).toThrow('必须包含 WHERE')
    expect(assertWriteSql("DELETE FROM users WHERE note = 'x'")).toMatchObject({ kind: 'delete' })
  })

  it('引号标识符 where 不满足条件', () => {
    expect(() => assertWriteSql('UPDATE t SET "where" = 1', 'postgres')).toThrow('必须包含 WHERE')
    expect(() => assertWriteSql('UPDATE t SET `where` = 1')).toThrow('必须包含 WHERE')
    expect(() => assertWriteSql('UPDATE t SET [where] = 1', 'sqlite')).toThrow('必须包含 WHERE')
  })

  it('注释里的 where 不满足条件', () => {
    expect(() => assertWriteSql('DELETE FROM users /* where */')).toThrow('必须包含 WHERE')
  })

  it('括号内的 WHERE 不算顶层 WHERE', () => {
    expect(() => assertWriteSql('UPDATE t SET a = (SELECT 1 WHERE 1 = 1)')).toThrow('必须包含 WHERE')
    expect(
      assertWriteSql('DELETE FROM t WHERE id IN (SELECT 1 FROM o WHERE o.id = t.id)')
    ).toMatchObject({ kind: 'delete' })
  })

  it('WHERE 后无内容按全表变更拒绝', () => {
    expect(() => assertWriteSql('UPDATE t SET a = 1 WHERE')).toThrow('必须包含 WHERE')
  })

  it('返回原文切片，不再剥掉注释', () => {
    expect(assertWriteSql('/* SELECT */ DELETE FROM users WHERE id = 1')).toEqual({
      kind: 'delete',
      statement: '/* SELECT */ DELETE FROM users WHERE id = 1'
    })
  })

  it('字符串里的分号不触发多语句', () => {
    expect(assertWriteSql("INSERT INTO t VALUES ('a;b')")).toMatchObject({ kind: 'insert' })
    expect(assertWriteSql("INSERT INTO t VALUES ('a;b')").statement).toBe("INSERT INTO t VALUES ('a;b')")
  })

  it('isWriteSql 不因解析失败而抛出', () => {
    expect(isWriteSql("UPDATE t SET a='unterminated")).toBe(false)
    expect(isWriteSql('  DELETE FROM t WHERE id = 1 ')).toBe(true)
  })
})
