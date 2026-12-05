import { constants } from 'node:sqlite'
import type { QueryCell } from '../../shared/api'

/**
 * 只读白名单：SELECT / READ / FUNCTION / RECURSIVE。
 * 其余动作（写、DDL、ATTACH、PRAGMA）一律拒绝，作为 SQL 守卫之外的第二道防线。
 */
export const SQLITE_ALLOWED_ACTIONS = new Set<number>([
  constants.SQLITE_SELECT,
  constants.SQLITE_READ,
  constants.SQLITE_FUNCTION,
  constants.SQLITE_RECURSIVE
])

/** 归一化驱动返回值，保证 IPC 可序列化。 */
export function normalizeSqliteValue(value: unknown): QueryCell {
  if (value === null || value === undefined) return null
  if (typeof value === 'bigint') return value.toString()
  if (value instanceof Uint8Array) {
    return `0x${Buffer.from(value).toString('hex')}`
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : String(value)
  }
  if (typeof value === 'string' || typeof value === 'boolean') return value
  return JSON.stringify(value)
}

/** SQLite 错误码中文化，避免把原始 errno 直接暴露给界面。 */
export function toFriendlySqliteMessage(error: unknown): string {
  const errcode = (error as { errcode?: number }).errcode
  switch (errcode) {
    case 14:
      return '无法打开数据库文件：文件不存在或不可读，WAL 数据库还需要同目录的写权限'
    case 26:
      return '文件不是有效的 SQLite 数据库'
    case 8:
      return '数据库以只读方式打开，无法完成该操作'
    case 23:
      return '该语句不在 SQLite 只读白名单内，仅允许 SELECT / EXPLAIN'
    case 5:
    case 6:
      return '数据库被其他进程锁定，请稍后重试'
    default: {
      if (error instanceof Error && error.message) return error.message
      return 'SQLite 执行失败'
    }
  }
}
