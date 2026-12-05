import { describe, expect, it } from 'vitest'
import { normalizeSqliteValue, toFriendlySqliteMessage } from './sqlite.shared'

describe('normalizeSqliteValue', () => {
  it('保留基础类型并处理 null', () => {
    expect(normalizeSqliteValue(null)).toBeNull()
    expect(normalizeSqliteValue(undefined)).toBeNull()
    expect(normalizeSqliteValue(42)).toBe(42)
    expect(normalizeSqliteValue('文本')).toBe('文本')
  })

  it('BigInt 转字符串避免 IPC 序列化失败', () => {
    expect(normalizeSqliteValue(9007199254740993n)).toBe('9007199254740993')
  })

  it('BLOB 转十六进制字符串', () => {
    expect(normalizeSqliteValue(new Uint8Array([0x01, 0xff]))).toBe('0x01ff')
  })
})

describe('toFriendlySqliteMessage', () => {
  it('按 errcode 给出中文提示', () => {
    expect(toFriendlySqliteMessage({ errcode: 14 })).toContain('无法打开数据库文件')
    expect(toFriendlySqliteMessage({ errcode: 26 })).toContain('不是有效的 SQLite 数据库')
    expect(toFriendlySqliteMessage({ errcode: 23 })).toContain('只读白名单')
    expect(toFriendlySqliteMessage({ errcode: 8 })).toContain('只读')
  })

  it('未知错误回退到原始信息', () => {
    expect(toFriendlySqliteMessage(new Error('no such table: users'))).toBe(
      'no such table: users'
    )
    expect(toFriendlySqliteMessage({})).toBe('SQLite 执行失败')
  })
})
