import type { SqlWriteKind } from '../../shared/api'
import { stripSqlComments } from './sql-guard'

const WRITE_PATTERN = /^(insert|update|delete)\b/i

export interface ParsedWriteSql {
  kind: SqlWriteKind
  /** 已剥离注释与结尾分号的单条语句 */
  statement: string
}

/** 仅用于决定确认框：是否以 DML 开头；真正的安全校验在 assertWriteSql。 */
export function isWriteSql(sql: string): boolean {
  return WRITE_PATTERN.test(stripSqlComments(sql).trim())
}

/**
 * 写语句校验：只放行单条 DML，UPDATE/DELETE 必须带 WHERE。
 * 先剥离注释再判断，避免 `/*x*\/ UPDATE` 之类的绕过；DDL 一律拒绝。
 */
export function assertWriteSql(sql: string): ParsedWriteSql {
  const cleaned = stripSqlComments(sql).trim()
  if (!cleaned) throw new Error('SQL 不能为空')

  const statement = cleaned.replace(/;+\s*$/, '')
  if (statement.includes(';')) throw new Error('只允许执行单条语句')

  const match = WRITE_PATTERN.exec(statement)
  if (!match) {
    throw new Error('写操作仅允许 INSERT / UPDATE / DELETE；DDL 与其它语句一律拒绝')
  }

  const kind = match[1].toLowerCase() as SqlWriteKind
  if (kind !== 'insert' && !/\bwhere\b/i.test(statement)) {
    throw new Error(`${kind.toUpperCase()} 必须包含 WHERE 条件，已拒绝全表变更`)
  }

  const lowered = statement.toLowerCase()
  if (/\binto\s+(outfile|dumpfile)\b/.test(lowered)) {
    throw new Error('禁止使用 INTO OUTFILE / DUMPFILE')
  }

  return { kind, statement }
}
