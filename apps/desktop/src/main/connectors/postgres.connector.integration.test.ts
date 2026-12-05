import { describe, expect, it } from 'vitest'
import { runPostgresQuery, type PostgresTarget } from './postgres.connector'

const enabled = process.env.OPS_TEST_POSTGRES === '1'

const target: PostgresTarget = {
  host: process.env.OPS_TEST_POSTGRES_HOST ?? '127.0.0.1',
  port: Number(process.env.OPS_TEST_POSTGRES_PORT ?? '5432'),
  username: process.env.OPS_TEST_POSTGRES_USER ?? 'ops_test',
  password: process.env.OPS_TEST_POSTGRES_PASSWORD ?? 'ops_test_pwd',
  database: process.env.OPS_TEST_POSTGRES_DATABASE ?? 'postgres'
}

describe.skipIf(!enabled)('postgres connector 集成（真实 PostgreSQL）', () => {
  it('执行 SELECT 返回列名与行数据', async () => {
    const result = await runPostgresQuery(target, 'SELECT 1 AS id, current_database() AS db')

    expect(result.columns).toEqual(['id', 'db'])
    expect(result.rows).toHaveLength(1)
    expect(result.rowCount).toBe(1)
    expect(result.truncated).toBe(false)
    expect(result.durationMs).toBeGreaterThanOrEqual(0)
  })

  it('超过上限时截断并标记', async () => {
    const result = await runPostgresQuery(target, 'SELECT generate_series(1, 1000) AS n', 500)

    expect(result.rows).toHaveLength(500)
    expect(result.rowCount).toBe(1000)
    expect(result.truncated).toBe(true)
  })

  it('会话只读兜底：连接内建表被拒绝', async () => {
    await expect(runPostgresQuery(target, 'CREATE TEMP TABLE ops_readonly_probe (id int)')).rejects.toThrow()
  })

  it('语法错误抛出可读信息', async () => {
    await expect(runPostgresQuery(target, 'SELECT FROM')).rejects.toThrow()
  })
})
