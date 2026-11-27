/** Copilot 建议解析与行级 diff，纯函数便于单测。 */

export interface SqlSuggestion {
  sql: string
}

export type DiffKind = 'same' | 'add' | 'remove'

export interface DiffLine {
  kind: DiffKind
  text: string
}

const SQL_BLOCK = /```sql\s*\r?\n([\s\S]*?)```/gi

/** 取最后一个 ```sql 代码块；没有则返回 null。 */
export function extractSqlSuggestion(text: string): SqlSuggestion | null {
  let match: RegExpExecArray | null
  let last: string | null = null
  while ((match = SQL_BLOCK.exec(text)) !== null) {
    const code = match[1].trim()
    if (code) last = code
  }
  return last ? { sql: last } : null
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
