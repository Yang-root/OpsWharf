/**
 * 按分号拆分只读脚本，忽略字符串、注释与 PostgreSQL dollar-quote 中的分号。
 * 返回的语句已 trim，不包含结尾分号。
 */
export function splitSqlStatements(input: string): string[] {
  const statements: string[] = []
  let current = ''
  let index = 0
  let state: 'normal' | 'single' | 'double' | 'backtick' | 'line' | 'block' | 'dollar' = 'normal'
  let dollarTag = ''

  function push(): void {
    const statement = current.trim()
    if (statement) statements.push(statement)
    current = ''
  }

  while (index < input.length) {
    const char = input[index]
    const next = input[index + 1]

    if (state === 'normal') {
      if (char === "'") {
        state = 'single'
        current += char
      } else if (char === '"') {
        state = 'double'
        current += char
      } else if (char === '`') {
        state = 'backtick'
        current += char
      } else if (char === '-' && next === '-') {
        state = 'line'
        current += char + next
        index += 1
      } else if (char === '#') {
        state = 'line'
        current += char
      } else if (char === '/' && next === '*') {
        state = 'block'
        current += char + next
        index += 1
      } else if (char === '$') {
        const match = /^\$[A-Za-z_0-9]*\$/.exec(input.slice(index))
        if (match) {
          dollarTag = match[0]
          state = 'dollar'
          current += dollarTag
          index += dollarTag.length - 1
        } else {
          current += char
        }
      } else if (char === ';') {
        push()
      } else {
        current += char
      }
    } else if (state === 'line') {
      current += char
      if (char === '\n') state = 'normal'
    } else if (state === 'block') {
      current += char
      if (char === '*' && next === '/') {
        current += next
        index += 1
        state = 'normal'
      }
    } else if (state === 'dollar') {
      if (input.startsWith(dollarTag, index)) {
        current += dollarTag
        index += dollarTag.length - 1
        state = 'normal'
      } else {
        current += char
      }
    } else {
      current += char
      if (char === '\\' && (state === 'single' || state === 'double')) {
        current += input[index + 1] ?? ''
        index += 1
      } else if (
        (state === 'single' && char === "'") ||
        (state === 'double' && char === '"') ||
        (state === 'backtick' && char === '`')
      ) {
        state = 'normal'
      }
    }

    index += 1
  }

  push()
  return statements
}
