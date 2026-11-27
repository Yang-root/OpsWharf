const READONLY_PATTERN = /^(select|show|explain|desc|describe)\b/i

export function stripSqlComments(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n\r]*/g, ' ')
    .replace(/#[^\n\r]*/g, ' ')
}

/**
 * 只读校验：先剥离注释再判断首关键字，避免 `/*x*\/ DELETE` 之类的绕过。
 * 返回去掉结尾分号的语句，交给驱动执行。
 */
export function assertReadOnlySql(sql: string): string {
  const cleaned = stripSqlComments(sql).trim()
  if (!cleaned) throw new Error('SQL 不能为空')

  const statement = cleaned.replace(/;+\s*$/, '')
  if (statement.includes(';')) throw new Error('只允许执行单条语句')

  if (!READONLY_PATTERN.test(statement)) {
    throw new Error('只允许执行 SELECT / SHOW / EXPLAIN / DESC 语句')
  }

  const lowered = statement.toLowerCase()
  if (/\binto\s+(outfile|dumpfile)\b/.test(lowered)) {
    throw new Error('禁止使用 INTO OUTFILE / DUMPFILE')
  }
  if (/\bfor\s+update\b/.test(lowered)) {
    throw new Error('禁止使用 FOR UPDATE')
  }
  if (/\block\s+in\s+share\s+mode\b/.test(lowered)) {
    throw new Error('禁止使用 LOCK IN SHARE MODE')
  }
  if (/\bsleep\s*\(/.test(lowered)) {
    throw new Error('禁止使用 SLEEP')
  }
  if (/\bbenchmark\s*\(/.test(lowered)) {
    throw new Error('禁止使用 BENCHMARK')
  }

  return statement
}
