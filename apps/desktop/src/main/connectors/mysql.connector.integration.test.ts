import { describe, expect, it } from 'vitest'
import { runMysqlQuery, toFriendlyMessage, type MysqlTarget } from './mysql.connector'

const enabled = process.env.OPS_TEST_MYSQL === '1'

const target: MysqlTarget = {
  host: process.env.OPS_TEST_MYSQL_HOST ?? '127.0.0.1',
  port: Number(process.env.OPS_TEST_MYSQL_PORT ?? '3306'),
  username: process.env.OPS_TEST_MYSQL_USER ?? 'ops_test',
  password: process.env.OPS_TEST_MYSQL_PASSWORD ?? 'ops_test_pwd',
  database: process.env.OPS_TEST_MYSQL_DATABASE ?? 'shop'
}

describe('toFriendlyMessage', () => {
  it('映射常见驱动错误', () => {
    expect(toFriendlyMessage({ code: 'ER_ACCESS_DENIED_ERROR' })).toBe('用户名或密码错误')
    expect(toFriendlyMessage({ code: 'ECONNREFUSED' })).toBe('目标端口拒绝连接')
    expect(toFriendlyMessage({ code: 'ER_BAD_DB_ERROR' })).toBe('数据库不存在')
    expect(toFriendlyMessage({ code: 'ER_NO_DB_ERROR' })).toContain('未选择数据库')
    expect(toFriendlyMessage({ sqlMessage: "You have an error in your SQL syntax" })).toContain('SQL syntax')
  })
})

describe.skipIf(!enabled)('mysql connector 集成（真实 MySQL）', () => {
  it('执行 SELECT 返回列名与行数据', async () => {
    const result = await runMysqlQuery(target, 'SELECT id, name, city FROM users ORDER BY id LIMIT 3')

    expect(result.columns).toEqual(['id', 'name', 'city'])
    expect(result.rows).toHaveLength(3)
    expect(result.rowCount).toBe(3)
    expect(result.truncated).toBe(false)
    expect(typeof result.rows[0][0]).toBe('number')
    expect(result.durationMs).toBeGreaterThanOrEqual(0)
  })

  it('超过上限时截断并标记', async () => {
    const result = await runMysqlQuery(target, 'SELECT id FROM orders LIMIT 1000', 500)

    expect(result.rows).toHaveLength(500)
    expect(result.rowCount).toBe(1000)
    expect(result.truncated).toBe(true)
  })

  it('只读账号执行写语句被数据库拒绝', async () => {
    await expect(runMysqlQuery(target, 'DELETE FROM users WHERE id = 1')).rejects.toThrow()
  })

  it('语法错误抛出可读信息', async () => {
    await expect(runMysqlQuery(target, 'SELECT FROM')).rejects.toThrow()
  })
})
