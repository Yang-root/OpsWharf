/**
 * SQL 词法器：把 SQL 文本切成 token，区分字符串、引号标识符、注释与语句分隔符。
 *
 * 存在理由：只读/写守卫此前在字符层用正则剥离注释、匹配关键字，导致
 * ①字符串里的 where 被当成条件（UPDATE t SET note='no where here' 放行）；
 * ②字符串里的 # 被当注释截断（SELECT 'a#b' 变成 SELECT 'a）；
 * ③PostgreSQL 的 #（异或运算符）被当注释。
 * 守卫只需要四个事实：语句边界、首关键字、顶层 WHERE、禁用项。用不到语法树，
 * 因此这里只做词法，不做解析。
 */

export type SqlDialect = 'mysql' | 'postgres' | 'sqlite'

export type SqlTokenKind =
  | 'keyword'
  | 'identifier'
  | 'quoted-identifier'
  | 'string'
  | 'number'
  | 'operator'
  | 'punctuation'
  | 'comment'
  | 'semicolon'
  | 'whitespace'

export interface SqlToken {
  kind: SqlTokenKind
  text: string
  /** 在原始 SQL 中的起止下标，用于原样切片返回 */
  start: number
  end: number
  /** 括号深度，语句开头为 0；`(` 与 `)` 本身记在外层深度 */
  depth: number
}

/** 只用于把未加引号的词分类；判定逻辑不依赖它，直接比较文本。 */
const KEYWORDS = new Set([
  'select',
  'show',
  'explain',
  'desc',
  'describe',
  'insert',
  'update',
  'delete',
  'replace',
  'with',
  'from',
  'where',
  'into',
  'outfile',
  'dumpfile',
  'values',
  'set',
  'returning',
  'for',
  'lock',
  'in',
  'share',
  'mode',
  'using',
  'on',
  'conflict',
  'do',
  'nothing',
  'limit',
  'offset',
  'order',
  'group',
  'by',
  'having',
  'union',
  'all',
  'join',
  'left',
  'right',
  'inner',
  'outer',
  'as',
  'and',
  'or',
  'not',
  'null',
  'begin',
  'commit',
  'rollback',
  'create',
  'drop',
  'alter',
  'truncate',
  'copy',
  'table'
])

const WHITESPACE = /\s/
const WORD_START = /[A-Za-z_\u0080-\uffff]/
const WORD_PART = /[A-Za-z0-9_$\u0080-\uffff]/

/** 未闭合的引号、注释或 dollar-quote：一律拒绝执行，不猜测。 */
function failClosed(): never {
  throw new Error('无法解析该语句，已拒绝执行')
}

export function tokenizeSql(sql: string, dialect: SqlDialect): SqlToken[] {
  const tokens: SqlToken[] = []
  const length = sql.length
  let depth = 0
  let index = 0

  const emit = (kind: SqlTokenKind, start: number, end: number, tokenDepth = depth): void => {
    tokens.push({ kind, text: sql.slice(start, end), start, end, depth: tokenDepth })
  }

  while (index < length) {
    const char = sql[index]
    const next = sql[index + 1]

    if (WHITESPACE.test(char)) {
      let end = index + 1
      while (end < length && WHITESPACE.test(sql[end])) end += 1
      emit('whitespace', index, end)
      index = end
      continue
    }

    // 行注释：`--` 三种方言通用；`#` 仅 MySQL（PostgreSQL 的 # 是异或运算符）
    if (char === '-' && next === '-') {
      let end = sql.indexOf('\n', index)
      if (end < 0) end = length
      emit('comment', index, end)
      index = end
      continue
    }
    if (char === '#' && dialect === 'mysql') {
      let end = sql.indexOf('\n', index)
      if (end < 0) end = length
      emit('comment', index, end)
      index = end
      continue
    }

    // 块注释：PostgreSQL 支持嵌套
    if (char === '/' && next === '*') {
      let cursor = index + 2
      let nesting = 1
      while (cursor < length) {
        if (dialect === 'postgres' && sql[cursor] === '/' && sql[cursor + 1] === '*') {
          nesting += 1
          cursor += 2
          continue
        }
        if (sql[cursor] === '*' && sql[cursor + 1] === '/') {
          nesting -= 1
          cursor += 2
          if (nesting === 0) break
          continue
        }
        cursor += 1
      }
      if (nesting !== 0) failClosed()
      emit('comment', index, cursor)
      index = cursor
      continue
    }

    // PostgreSQL dollar-quote：$tag$ ... $tag$
    if (char === '$' && dialect === 'postgres') {
      const opener = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(index))
      if (opener) {
        const tag = opener[0]
        const closeAt = sql.indexOf(tag, index + tag.length)
        if (closeAt < 0) failClosed()
        const end = closeAt + tag.length
        emit('string', index, end)
        index = end
        continue
      }
    }

    if (char === "'") {
      // MySQL 反斜杠转义；PostgreSQL 仅在 E'...' 前缀下生效
      const previous = tokens[tokens.length - 1]
      const isEscapeString =
        dialect === 'mysql' ||
        (dialect === 'postgres' &&
          previous !== undefined &&
          previous.kind === 'identifier' &&
          previous.text.toLowerCase() === 'e' &&
          previous.end === index)
      const end = scanQuoted(sql, index, "'", isEscapeString)
      emit('string', index, end)
      index = end
      continue
    }

    if (char === '"') {
      // PostgreSQL / SQLite 为标识符；MySQL 默认是字符串，两者都不参与关键字匹配
      const end = scanQuoted(sql, index, '"', false)
      emit('quoted-identifier', index, end)
      index = end
      continue
    }

    if (char === '`' && (dialect === 'mysql' || dialect === 'sqlite')) {
      const end = scanQuoted(sql, index, '`', false)
      emit('quoted-identifier', index, end)
      index = end
      continue
    }

    if (char === '[' && dialect === 'sqlite') {
      const closeAt = sql.indexOf(']', index + 1)
      if (closeAt < 0) failClosed()
      emit('quoted-identifier', index, closeAt + 1)
      index = closeAt + 1
      continue
    }

    if (char === '(') {
      emit('punctuation', index, index + 1, depth)
      depth += 1
      index += 1
      continue
    }

    if (char === ')') {
      depth = Math.max(0, depth - 1)
      emit('punctuation', index, index + 1, depth)
      index += 1
      continue
    }

    if (char === ';') {
      emit('semicolon', index, index + 1, depth)
      index += 1
      continue
    }

    if (char === ',' || char === '.') {
      emit('punctuation', index, index + 1)
      index += 1
      continue
    }

    if (/[0-9]/.test(char)) {
      let end = index + 1
      while (end < length && /[0-9.eExX]/.test(sql[end])) end += 1
      emit('number', index, end)
      index = end
      continue
    }

    if (WORD_START.test(char)) {
      let end = index + 1
      while (end < length && WORD_PART.test(sql[end])) end += 1
      const text = sql.slice(index, end)
      emit(KEYWORDS.has(text.toLowerCase()) ? 'keyword' : 'identifier', index, end)
      index = end
      continue
    }

    // 其余单字符按运算符处理（+ - * / = < > ! % | & ^ ~ : @ ? 等）
    emit('operator', index, index + 1)
    index += 1
  }

  return tokens
}

/** 扫描引号包裹的片段，返回结束下标（不含）。`''`/`""` 为转义，反斜杠按 esc 决定。 */
function scanQuoted(sql: string, start: number, quote: string, esc: boolean): number {
  const length = sql.length
  let cursor = start + 1
  while (cursor < length) {
    const char = sql[cursor]
    if (esc && char === '\\') {
      cursor += 2
      continue
    }
    if (char === quote) {
      if (sql[cursor + 1] === quote) {
        cursor += 2
        continue
      }
      return cursor + 1
    }
    cursor += 1
  }
  return failClosed()
}

/** 只有空白与注释的 token 组不算语句。 */
function isSubstantive(token: SqlToken): boolean {
  return token.kind !== 'whitespace' && token.kind !== 'comment' && token.kind !== 'semicolon'
}

/**
 * 按顶层分号切分语句。返回每条语句的 token，已剔除分号与首尾空白；
 * 注释保留在语句内部，便于后续用 offset 原样切片。
 */
export function splitStatements(sql: string, dialect: SqlDialect): SqlToken[][] {
  const statements: SqlToken[][] = []
  let current: SqlToken[] = []

  for (const token of tokenizeSql(sql, dialect)) {
    if (token.kind === 'semicolon' && token.depth === 0) {
      if (current.some(isSubstantive)) statements.push(current)
      current = []
      continue
    }
    current.push(token)
  }

  if (current.some(isSubstantive)) statements.push(current)
  return statements.map(trimEdges)
}

/** 去掉首尾空白；注释保留在语句内，因为返回值要用 offset 原样切片。 */
function trimEdges(tokens: SqlToken[]): SqlToken[] {
  let start = 0
  let end = tokens.length
  while (start < end && tokens[start].kind === 'whitespace') start += 1
  while (end > start && tokens[end - 1].kind === 'whitespace') end -= 1
  return tokens.slice(start, end)
}

/** 首末非空白 token 的原文切片，用于原样返回给驱动与审计。 */
export function sliceStatement(sql: string, tokens: SqlToken[]): string {
  if (tokens.length === 0) return ''
  return sql.slice(tokens[0].start, tokens[tokens.length - 1].end)
}
