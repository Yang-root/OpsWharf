import { describe, expect, it } from 'vitest'
import { assertWriteSql } from './sql-write-guard'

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
