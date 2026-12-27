/** Copilot 建议解析与行级 diff，纯函数便于单测。 */

export interface SqlSuggestion {
  sql: string
}

export type DiffKind = 'same' | 'add' | 'remove'

export interface DiffLine {
  kind: DiffKind
  text: string
}

const SQL_BLOCK_SOURCE = '```sql\\s*\\r?\\n([\\s\\S]*?)```'

/** 取最后一个 ```sql 代码块（每次新建正则，避免全局 lastIndex 串扰）。 */
function findLastSqlBlock(text: string): RegExpExecArray | null {
  const regex = new RegExp(SQL_BLOCK_SOURCE, 'gi')
  let match: RegExpExecArray | null
  let last: RegExpExecArray | null = null
  while ((match = regex.exec(text)) !== null) {
    if (match[1].trim()) last = match
  }
  return last
}

/** 取最后一个 ```sql 代码块；没有则返回 null。 */
export function extractSqlSuggestion(text: string): SqlSuggestion | null {
  const match = findLastSqlBlock(text)
  return match ? { sql: match[1].trim() } : null
}

/** 从展示文本中移除最后一个 SQL 代码块，避免聊天里重复展示已执行 SQL。 */
export function stripSqlSuggestion(text: string): string {
  const match = findLastSqlBlock(text)
  if (!match || match.index === undefined) return text.trim()
  const before = text.slice(0, match.index)
  const after = text.slice(match.index + match[0].length)
  return `${before}${after}`.replace(/\n{3,}/g, '\n\n').trim()
}

function stripLeadingComments(sql: string): string {
  let result = sql.trim()
  for (;;) {
    if (result.startsWith('--') || result.startsWith('#')) {
      const lineEnd = result.indexOf('\n')
      result = lineEnd === -1 ? '' : result.slice(lineEnd + 1).trim()
    } else if (result.startsWith('/*')) {
      const blockEnd = result.indexOf('*/')
      result = blockEnd === -1 ? '' : result.slice(blockEnd + 2).trim()
    } else {
      return result
    }
  }
}

/** 仅允许单条只读查询；写语句、多语句与导出/加锁语句一律返回 false。 */
export function isReadOnlySuggestion(sql: string): boolean {
  const statement = stripLeadingComments(sql).replace(/;+\s*$/, '').trim()
  if (!statement || statement.includes(';')) return false
  if (/\binto\s+(outfile|dumpfile)\b/i.test(statement)) return false
  if (/\b(?:update|insert|delete|merge|drop|alter|truncate|call|create|grant|revoke|into|execute|analyze|sleep|pg_sleep|benchmark|nextval|setval)\b/i.test(statement)) return false
  return /^(select|show|explain|desc|describe|with)\b/i.test(statement)
}

/** 用户明确要求解释/优化 SQL 时，不自动执行模型给出的改写。 */
export function isExplainIntent(text: string): boolean {
  return /((?:只|仅)(?:给|写|生成|提供|要)|不(?:要|用|必)?(?:运行|执行)|别(?:运行|执行)|示例|教程|概念|是什么|什么意思|区别|原理|语法|怎么|如何|步骤|解释|讲解|优化|改写|重写|评审|explain|optimize|rewrite|review)/i.test(text)
}

/** 行级 LCS diff；超过 300 行时退化为整体删除/新增，避免计算与渲染失控。 */
export function diffLines(before: string, after: string): DiffLine[] {
  const a = before.length === 0 ? [] : before.replace(/\r\n/g, '\n').split('\n')
  const b = after.length === 0 ? [] : after.replace(/\r\n/g, '\n').split('\n')

  if (a.length > 300 || b.length > 300) {
    return [
      ...a.map((text) => ({ kind: 'remove' as const, text })),
      ...b.map((text) => ({ kind: 'add' as const, text }))
    ]
  }

  const table: number[][] = Array.from({ length: a.length + 1 }, () =>
    new Array<number>(b.length + 1).fill(0)
  )
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      table[i][j] =
        a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1])
    }
  }

  const lines: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      lines.push({ kind: 'same', text: a[i] })
      i += 1
      j += 1
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      lines.push({ kind: 'remove', text: a[i] })
      i += 1
    } else {
      lines.push({ kind: 'add', text: b[j] })
      j += 1
    }
  }
  while (i < a.length) {
    lines.push({ kind: 'remove', text: a[i] })
    i += 1
  }
  while (j < b.length) {
    lines.push({ kind: 'add', text: b[j] })
    j += 1
  }
  return lines
}
