import { MySQL, PostgreSQL, SQLite, type SQLDialect } from '@codemirror/lang-sql'

export type SqlHighlightDialect = 'mysql' | 'postgres' | 'sqlite'

/** 工作区 SQL 标签方言到 CodeMirror SQL 方言的映射。 */
export const SQL_DIALECTS: Record<SqlHighlightDialect, SQLDialect> = {
  mysql: MySQL,
  postgres: PostgreSQL,
  sqlite: SQLite
}

export type SqlSemanticRole = 'alias' | 'function'

export interface SqlSemanticRange {
  from: number
  to: number
  role: SqlSemanticRole
}

interface SqlScanToken {
  kind: 'word' | 'quoted' | 'punct' | 'other'
  from: number
  to: number
  value: string
}

const KEYWORD_CACHE = new Map<SqlHighlightDialect, Set<string>>()

/** 各方言关键字/类型/内置名集合，用于识别别名与函数时排除 SQL 关键字。 */
function dialectKeywords(dialect: SqlHighlightDialect): Set<string> {
  const cached = KEYWORD_CACHE.get(dialect)
  if (cached) return cached
  const spec = SQL_DIALECTS[dialect].spec
  const words = new Set<string>(['true', 'false', 'null', 'unknown'])
  for (const source of [spec.keywords, spec.types, spec.builtin]) {
    if (!source) continue
    for (const word of source.toLowerCase().split(/\s+/)) {
      if (word) words.add(word)
    }
  }
  KEYWORD_CACHE.set(dialect, words)
  return words
}

const TABLE_INTRO = new Set(['from', 'join', 'update', 'into'])
const TABLE_CONTEXT = new Set([
  'table',
  'into',
  'from',
  'join',
  'update',
  'view',
  'index',
  'trigger',
  'schema',
  'database',
  'create',
  'alter',
  'drop',
  'references',
  'column'
])
const CONTROL_PARENS = new Set([
  'in',
  'values',
  'exists',
  'select',
  'from',
  'where',
  'and',
  'or',
  'not',
  'case',
  'when',
  'then',
  'else',
  'end',
  'on',
  'using',
  'as',
  'by',
  'limit',
  'offset',
  'union',
  'all',
  'any',
  'some',
  'distinct',
  'over',
  'filter',
  'within',
  'group',
  'order',
  'having',
  'partition',
  'returning',
  'join',
  'left',
  'right',
  'inner',
  'outer',
  'full',
  'cross',
  'lateral',
  'key',
  'primary',
  'foreign',
  'check',
  'unique',
  'constraint',
  'set',
  'with',
  'insert',
  'update',
  'delete'
])
/** 常见以关键字形式出现在方言词表中的函数名，允许按函数着色。 */
const FUNCTION_KEYWORDS = new Set([
  'count',
  'sum',
  'avg',
  'min',
  'max',
  'cast',
  'coalesce',
  'nullif',
  'convert',
  'extract',
  'substring',
  'trim',
  'concat',
  'group_concat',
  'string_agg',
  'array_agg',
  'row_number',
  'rank',
  'dense_rank',
  'lag',
  'lead',
  'first_value',
  'last_value',
  'now',
  'current_timestamp',
  'current_date',
  'current_time',
  'date_format',
  'str_to_date',
  'ifnull',
  'isnull',
  'nvl',
  'to_char',
  'to_date',
  'to_number',
  'json_extract',
  'jsonb_extract_path',
  'unnest',
  'generate_series',
  'lower',
  'upper',
  'length',
  'substr',
  'replace',
  'round',
  'floor',
  'ceil',
  'abs'
])

function scanSqlTokens(text: string, dialect: SqlHighlightDialect): SqlScanToken[] {
  const spec = SQL_DIALECTS[dialect].spec
  const tokens: SqlScanToken[] = []
  let index = 0
  const length = text.length

  while (index < length) {
    const char = text[index]
    const next = text[index + 1]

    if (/\s/.test(char)) {
      index += 1
      continue
    }
    if (char === '-' && next === '-') {
      index += 2
      while (index < length && text[index] !== '\n') index += 1
      continue
    }
    if (spec.hashComments && char === '#') {
      index += 1
      while (index < length && text[index] !== '\n') index += 1
      continue
    }
    if (char === '/' && next === '*') {
      index += 2
      while (index < length && !(text[index] === '*' && text[index + 1] === '/')) index += 1
      index = Math.min(length, index + 2)
      continue
    }
    if (char === '$' && spec.doubleDollarQuotedStrings) {
      const match = /^\$[A-Za-z_0-9]*\$/.exec(text.slice(index))
      if (match) {
        const tag = match[0]
        const end = text.indexOf(tag, index + tag.length)
        const to = end === -1 ? length : end + tag.length
        tokens.push({ kind: 'quoted', from: index, to, value: '' })
        index = to
        continue
      }
    }
    if (
      char === "'" ||
      char === '"' ||
      char === '`' ||
      (char === '[' && spec.identifierQuotes?.includes('['))
    ) {
      const from = index
      if (char === '[') {
        index += 1
        while (index < length && text[index] !== ']') index += 1
        index = Math.min(length, index + 1)
      } else {
        const quote = char
        index += 1
        while (index < length) {
          if (text[index] === '\\' && quote !== '`') {
            index += 2
            continue
          }
          if (text[index] === quote) {
            if (text[index + 1] === quote) {
              index += 2
              continue
            }
            index += 1
            break
          }
          index += 1
        }
      }
      tokens.push({ kind: 'quoted', from, to: Math.min(index, length), value: '' })
      continue
    }
    if (/[A-Za-z_\u0080-\uffff]/.test(char)) {
      const from = index
      index += 1
      while (index < length && /[A-Za-z0-9_$\u0080-\uffff]/.test(text[index])) index += 1
      tokens.push({
        kind: 'word',
        from,
        to: index,
        value: text.slice(from, index).toLowerCase()
      })
      continue
    }
    if (/[0-9]/.test(char)) {
      const from = index
      index += 1
      while (index < length && /[0-9A-Za-z._]/.test(text[index])) index += 1
      tokens.push({ kind: 'other', from, to: index, value: text.slice(from, index) })
      continue
    }
    tokens.push({ kind: 'punct', from: index, to: index + 1, value: char })
    index += 1
  }

  return tokens
}

/**
 * 识别 SQL 中需要额外着色的语义角色：表/列别名与函数调用。
 * 纯文本扫描，忽略字符串、注释与引号标识符；与 CodeMirror 解析结果互补。
 */
export function sqlSemanticRanges(
  text: string,
  dialect: SqlHighlightDialect
): SqlSemanticRange[] {
  if (!text) return []
  const keywords = dialectKeywords(dialect)
  const tokens = scanSqlTokens(text, dialect)
  const aliasNames = new Set<string>()
  const aliasIndexes = new Set<number>()
  const functionIndexes = new Set<number>()

  const addAlias = (index: number): void => {
    const token = tokens[index]
    if (!token || token.kind !== 'word' || keywords.has(token.value)) return
    aliasNames.add(token.value)
    aliasIndexes.add(index)
  }

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (token.kind !== 'word' || token.value !== 'as') continue
    addAlias(index + 1)
  }

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (token.kind !== 'word' || !TABLE_INTRO.has(token.value)) continue
    let cursor = index + 1
    const first = tokens[cursor]
    if (!first) continue
    if (first.kind === 'punct' && first.value === '(') {
      let depth = 0
      while (cursor < tokens.length) {
        const current = tokens[cursor]
        if (current.kind === 'punct' && current.value === '(') {
          depth += 1
        } else if (current.kind === 'punct' && current.value === ')') {
          depth -= 1
          if (depth === 0) {
            cursor += 1
            break
          }
        }
        cursor += 1
      }
    } else if (first.kind === 'word' || first.kind === 'quoted') {
      cursor += 1
      while (
        tokens[cursor]?.kind === 'punct' &&
        tokens[cursor].value === '.' &&
        (tokens[cursor + 1]?.kind === 'word' || tokens[cursor + 1]?.kind === 'quoted')
      ) {
        cursor += 2
      }
    } else {
      continue
    }

    const candidate = tokens[cursor]
    if (!candidate) continue
    if (candidate.kind === 'word' && candidate.value === 'as') {
      addAlias(cursor + 1)
    } else if (candidate.kind === 'word' && !keywords.has(candidate.value)) {
      addAlias(cursor)
    }
  }

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (token.kind === 'word' && !keywords.has(token.value) && aliasNames.has(token.value)) {
      aliasIndexes.add(index)
    }
    if (token.kind !== 'word') continue
    const next = tokens[index + 1]
    if (!next || next.kind !== 'punct' || next.value !== '(' || next.from !== token.to) continue
    if (aliasIndexes.has(index)) continue
    const prev = tokens[index - 1]
    if (prev?.kind === 'word' && TABLE_CONTEXT.has(prev.value)) continue
    if (keywords.has(token.value) && !FUNCTION_KEYWORDS.has(token.value)) continue
    if (CONTROL_PARENS.has(token.value) && !FUNCTION_KEYWORDS.has(token.value)) continue
    functionIndexes.add(index)
  }

  const ranges: SqlSemanticRange[] = []
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (aliasIndexes.has(index)) {
      ranges.push({ from: token.from, to: token.to, role: 'alias' })
    } else if (functionIndexes.has(index)) {
      ranges.push({ from: token.from, to: token.to, role: 'function' })
    }
  }
  return ranges
}
