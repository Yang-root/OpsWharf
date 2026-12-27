export function splitRow(line: string): string[] {
  const cells: string[] = []
  let value = ''
  let inline = false
  const source = line.trim().replace(/^\|/, '')
  for (let i = 0; i < source.length; i++) {
    const char = source[i]
    if (char === '\\' && source[i+1] === '|') {
      value += '|'
      i++
    } else if (char === '|' && !inline) {
      cells.push(value.trim())
      value = ''
    } else {
      if (char === '`') inline = !inline
      value += char
    }
  }
  if (value || !source.endsWith('|')) cells.push(value.trim())
  return cells
}

export function isTableSeparator(line: string): boolean {
  const columns = splitRow(line)
  return columns.length > 1 && columns.every(cell => /^:?-{2,}:?$/.test(cell))
}
