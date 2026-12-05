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
    expect(() => assertReadOnlySql('-- only comment')).toThrow('SQL 不能为空')
  })
})

describe('assertReadOnlySql · 词法级判定（041）', () => {
  it('字符串里的 # /* -- 与分号原样保留', () => {
    expect(assertReadOnlySql("SELECT '#tag' AS t")).toBe("SELECT '#tag' AS t")
    expect(assertReadOnlySql("SELECT 'a;b' AS x")).toBe("SELECT 'a;b' AS x")
    expect(assertReadOnlySql("SELECT '/*' AS x")).toBe("SELECT '/*' AS x")
    expect(assertReadOnlySql("SELECT '--' AS x")).toBe("SELECT '--' AS x")
  })

  it('# 按方言区分：MySQL 是注释，PostgreSQL 是运算符', () => {
    // MySQL：# 后整段是注释，属单条语句，文本原样返回（驱动同样会当注释）
    expect(assertReadOnlySql('SELECT a # b FROM t')).toBe('SELECT a # b FROM t')
    // PostgreSQL：# 是运算符，分号在顶层会被判为第二条语句
    expect(() => assertReadOnlySql('SELECT 1 #; DROP TABLE x', 'postgres')).toThrow('只允许执行单条语句')
  })

  it('保留优化器提示', () => {
    const sql = 'SELECT /*+ MAX_EXECUTION_TIME(1000) */ id FROM t'
    expect(assertReadOnlySql(sql)).toBe(sql)
  })

  it('PostgreSQL 的 pg_sleep 被拒绝', () => {
    expect(() => assertReadOnlySql('SELECT pg_sleep(10)', 'postgres')).toThrow('禁止使用 pg_sleep')
  })

  it('PostgreSQL dollar-quote 内的分号不触发多语句', () => {
    expect(assertReadOnlySql('SELECT $$a;b$$', 'postgres')).toBe('SELECT $$a;b$$')
  })

  it('无法解析的输入一律拒绝', () => {
    expect(() => assertReadOnlySql("SELECT 'unterminated")).toThrow('无法解析该语句')
  })

  it('PostgreSQL 匿名块不作为只读语句', () => {
    expect(() => assertReadOnlySql('DO $$ BEGIN DELETE FROM users; END $$', 'postgres')).toThrow(
      '只允许执行 SELECT'
    )
  })
})
