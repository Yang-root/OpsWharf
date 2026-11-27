import { describe, expect, it } from 'vitest'
import { assertReadOnlySql } from './sql-guard'

describe('assertReadOnlySql', () => {
  it('允许 SELECT / SHOW / EXPLAIN / DESC', () => {
    expect(assertReadOnlySql('SELECT 1')).toBe('SELECT 1')
    expect(assertReadOnlySql('  show tables;  ')).toBe('show tables')
    expect(assertReadOnlySql('EXPLAIN SELECT * FROM users')).toContain('EXPLAIN')
    expect(assertReadOnlySql('desc users')).toBe('desc users')
  })

  it('拒绝写语句', () => {
    for (const sql of [
      'UPDATE users SET name = "x"',
      'INSERT INTO users VALUES (1)',
      'DELETE FROM users',
      'DROP TABLE users',
      'ALTER TABLE users ADD COLUMN x INT',
      'TRUNCATE TABLE users',
      'CREATE TABLE t (id INT)'
    ]) {
      expect(() => assertReadOnlySql(sql)).toThrow()
    }
  })

  it('拒绝多语句', () => {
    expect(() => assertReadOnlySql('SELECT 1; DROP TABLE users')).toThrow('只允许执行单条语句')
  })

  it('拒绝注释绕过', () => {
    expect(() => assertReadOnlySql('/* SELECT */ DELETE FROM users')).toThrow()
    expect(() => assertReadOnlySql('-- SELECT\nDELETE FROM users')).toThrow()
    expect(() => assertReadOnlySql('# SELECT\nUPDATE users SET a = 1')).toThrow()
  })

  it('拒绝文件写入与耗时函数', () => {
    expect(() => assertReadOnlySql('SELECT * FROM users INTO OUTFILE "/tmp/x"')).toThrow()
    expect(() => assertReadOnlySql('SELECT SLEEP(10)')).toThrow('禁止使用 SLEEP')
    expect(() => assertReadOnlySql('SELECT BENCHMARK(1000000, MD5("x"))')).toThrow('禁止使用 BENCHMARK')
    expect(() => assertReadOnlySql('SELECT * FROM users FOR UPDATE')).toThrow('禁止使用 FOR UPDATE')
    expect(() => assertReadOnlySql('SELECT * FROM users LOCK IN SHARE MODE')).toThrow(
      '禁止使用 LOCK IN SHARE MODE'
    )
  })

  it('拒绝 WITH 与空语句', () => {
    expect(() => assertReadOnlySql('WITH cte AS (SELECT 1) SELECT * FROM cte')).toThrow()
    expect(() => assertReadOnlySql('   ')).toThrow('SQL 不能为空')
  })
})
