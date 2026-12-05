import { sliceStatement, splitStatements, type SqlDialect, type SqlToken } from './sql-lexer'

const READONLY_KEYWORDS = new Set(['select', 'show', 'explain', 'desc', 'describe'])

interface BannedPhrase {
  words: string[]
  message: string
}

interface BannedCall {
  name: string
  message: string
}

/** 连续 token 组成的禁用短语；空白与注释已剔除，`FOR /*x*\/ UPDATE` 同样命中。 */
const BANNED_PHRASES: BannedPhrase[] = [
  { words: ['into', 'outfile'], message: '禁止使用 INTO OUTFILE / DUMPFILE' },
  { words: ['into', 'dumpfile'], message: '禁止使用 INTO OUTFILE / DUMPFILE' },
  { words: ['for', 'update'], message: '禁止使用 FOR UPDATE' },
  { words: ['lock', 'in', 'share', 'mode'], message: '禁止使用 LOCK IN SHARE MODE' }
]

/** 紧跟左括号的禁用函数调用。 */
const BANNED_CALLS: BannedCall[] = [
  { name: 'sleep', message: '禁止使用 SLEEP' },
  { name: 'benchmark', message: '禁止使用 BENCHMARK' },
  { name: 'pg_sleep', message: '禁止使用 pg_sleep' }
]

/** 去掉空白、注释与分隔符；字符串与引号标识符保留（其文本带引号，不会误命中）。 */
export function significantTokens(tokens: SqlToken[]): SqlToken[] {
  return tokens.filter(
    (token) => token.kind !== 'whitespace' && token.kind !== 'comment' && token.kind !== 'semicolon'
  )
}

function lowerText(token: SqlToken): string {
  return token.text.toLowerCase()
}

/** 首个有效 token 的关键字（不是关键字时返回空串）。 */
export function leadingKeyword(tokens: SqlToken[]): string {
  const first = significantTokens(tokens)[0]
  return first?.kind === 'keyword' ? lowerText(first) : ''
}

/** 禁用项检查：token 级，注释与字符串内的同名词汇不会误触发。 */
export function assertNoForbiddenTokens(tokens: SqlToken[]): void {
  const list = significantTokens(tokens)

  for (const phrase of BANNED_PHRASES) {
    for (let index = 0; index + phrase.words.length <= list.length; index += 1) {
      const matched = phrase.words.every((word, offset) => lowerText(list[index + offset]) === word)
      if (matched) throw new Error(phrase.message)
    }
  }

  for (let index = 0; index < list.length; index += 1) {
    const token = list[index]
    const next = list[index + 1]
    const banned = BANNED_CALLS.find((item) => item.name === lowerText(token))
    if (banned && next?.kind === 'punctuation' && next.text === '(') {
      throw new Error(banned.message)
    }
  }
}

/**
 * 只读校验：语句切分、首关键字与禁用项全部基于 token。
 * 不再返回剥注释后的文本——执行的语句就是用户写的语句；
 * 返回值仅去掉结尾分号与首尾空白。
 */
export function assertReadOnlySql(sql: string, dialect: SqlDialect = 'mysql'): string {
  const statements = splitStatements(sql, dialect)
  if (statements.length === 0) throw new Error('SQL 不能为空')
  if (statements.length > 1) throw new Error('只允许执行单条语句')

  const tokens = statements[0]
  if (!READONLY_KEYWORDS.has(leadingKeyword(tokens))) {
    throw new Error('只允许执行 SELECT / SHOW / EXPLAIN / DESC 语句')
  }

  assertNoForbiddenTokens(tokens)
  return sliceStatement(sql, tokens)
}

/**
 * 注释剥离（词法级）：注释替换为空格，字符串与引号标识符原样保留。
 * 只用于展示与索引建议，不参与执行语句的构造。
 */
export function stripSqlComments(sql: string, dialect: SqlDialect = 'mysql'): string {
  return splitStatements(sql, dialect)
    .map((tokens) => {
      let output = ''
      let cursor = tokens[0].start
      for (const token of tokens) {
        output += sql.slice(cursor, token.start)
        output += token.kind === 'comment' ? ' ' : sql.slice(token.start, token.end)
        cursor = token.end
      }
      return output
    })
    .join('; ')
}
