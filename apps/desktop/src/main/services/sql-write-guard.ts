import type { SqlWriteKind } from '../../shared/api'
import {
  assertNoForbiddenTokens,
  leadingKeyword,
  significantTokens
} from './sql-guard'
import { sliceStatement, splitStatements, type SqlDialect } from './sql-lexer'

const WRITE_KEYWORDS = new Set(['insert', 'update', 'delete'])

export interface ParsedWriteSql {
  kind: SqlWriteKind
  /** 原文切片：保留注释与字符串，仅去掉结尾分号与首尾空白 */
  statement: string
}

/**
 * 仅用于决定确认框：首关键字是否为 DML。
 * 解析失败返回 false——真正的拒绝由 assertWriteSql 抛出，这里不吞掉错误语义。
 */
export function isWriteSql(sql: string, dialect: SqlDialect = 'mysql'): boolean {
  try {
    const statements = splitStatements(sql, dialect)
    if (statements.length === 0) return false
    return WRITE_KEYWORDS.has(leadingKeyword(statements[0]))
  } catch {
    return false
  }
}

/**
 * 写语句校验：只放行单条 DML；UPDATE / DELETE 必须有括号深度为 0 的 WHERE 且其后仍有内容。
 * WHERE 判定基于 token，字符串里的 where、引号标识符 "where" 均不再满足条件。
 */
export function assertWriteSql(sql: string, dialect: SqlDialect = 'mysql'): ParsedWriteSql {
  const statements = splitStatements(sql, dialect)
  if (statements.length === 0) throw new Error('SQL 不能为空')
  if (statements.length > 1) throw new Error('只允许执行单条语句')

  const tokens = statements[0]
  const keyword = leadingKeyword(tokens)
  if (!WRITE_KEYWORDS.has(keyword)) {
    throw new Error('写操作仅允许 INSERT / UPDATE / DELETE；DDL 与其它语句一律拒绝')
  }

  const kind = keyword as SqlWriteKind
  if (kind !== 'insert') {
    const list = significantTokens(tokens)
    const whereIndex = list.findIndex(
      (token) => token.depth === 0 && token.kind === 'keyword' && token.text.toLowerCase() === 'where'
    )
    // 缺少顶层 WHERE，或 WHERE 之后再无内容，都按全表变更拒绝
    if (whereIndex < 0 || whereIndex === list.length - 1) {
      throw new Error(`${kind.toUpperCase()} 必须包含 WHERE 条件，已拒绝全表变更`)
    }
  }

  assertNoForbiddenTokens(tokens)
  return { kind, statement: sliceStatement(sql, tokens) }
}
