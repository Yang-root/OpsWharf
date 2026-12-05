import { describe, expect, it } from 'vitest'
import { normalizeValue, parsePostgresPlanRows, toFriendlyMessage } from './postgres.connector'

describe('normalizeValue', () => {
  it('保留基础类型并处理空值', () => {
    expect(normalizeValue(null)).toBeNull()
    expect(normalizeValue(undefined)).toBeNull()
    expect(normalizeValue('abc')).toBe('abc')
    expect(normalizeValue(12.5)).toBe(12.5)
    expect(normalizeValue(true)).toBe(true)
  })

  it('bigint 转字符串避免精度丢失', () => {
    expect(normalizeValue(9007199254740993n)).toBe('9007199254740993')
  })

  it('Date 与 Buffer 转为可序列化字符串', () => {
    expect(normalizeValue(new Date('2026-01-01T00:00:00.000Z'))).toBe('2026-01-01T00:00:00.000Z')
    expect(normalizeValue(Buffer.from([0xde, 0xad]))).toBe('0xdead')
  })

  it('对象与数组转 JSON 字符串', () => {
    expect(normalizeValue({ a: 1 })).toBe('{"a":1}')
    expect(normalizeValue([1, 2])).toBe('[1,2]')
  })
})

describe('parsePostgresPlanRows', () => {
  it('读取 JSON 对象形态的根节点行数', () => {
    expect(parsePostgresPlanRows([{ Plan: { 'Plan Rows': 42.4 } }])).toBe(42)
  })

  it('兼容字符串形态并过滤异常值', () => {
    expect(parsePostgresPlanRows('[{"Plan":{"Plan Rows":7}}]')).toBe(7)
    expect(parsePostgresPlanRows('not-json')).toBeNull()
    expect(parsePostgresPlanRows([])).toBeNull()
    expect(parsePostgresPlanRows([{ Plan: { 'Plan Rows': -3 } }])).toBe(0)
    expect(parsePostgresPlanRows([{ Plan: {} }])).toBeNull()
  })
})

describe('toFriendlyMessage', () => {
  it('映射常见 PostgreSQL 错误码', () => {
    expect(toFriendlyMessage({ code: '28P01' })).toBe('用户名或密码错误')
    expect(toFriendlyMessage({ code: '3D000' })).toBe('数据库不存在')
    expect(toFriendlyMessage({ code: '42P01' })).toBe('表或视图不存在')
    expect(toFriendlyMessage({ code: '42501' })).toBe('权限不足，无法执行该查询')
    expect(toFriendlyMessage({ code: '57014' })).toBe('查询超时或已被取消')
    expect(toFriendlyMessage({ code: 'ECONNREFUSED' })).toBe('目标端口拒绝连接')
  })

  it('超时文案与默认错误回退', () => {
    expect(toFriendlyMessage(new Error('timeout expired'))).toBe('查询超时（上限 15 秒）')
    expect(toFriendlyMessage(new Error('syntax error at or near "FROM"'))).toContain('syntax error')
  })
})
