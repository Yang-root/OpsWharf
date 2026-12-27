import { isTableSeparator, splitRow } from '../../../../shared/markdown-table'
import { Check, Copy, Loader2, Play } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'

type Block =
  | { type: 'code'; lang: string; code: string }
  | { type: 'heading'; level: number; text: string }
  | { type: 'quote'; lines: string[] }
  | { type: 'list'; ordered: boolean; items: string[] }
  | { type: 'hr' }
  | { type: 'table'; header: string[]; rows: string[][] }
  | { type: 'paragraph'; text: string }

const INLINE_PATTERN =
  /(`[^`\n]+`|\*\*[^\n]+?\*\*|__[^_\n]+__|~~[^~\n]+~~|\[[^\]\n]+\]\([^)\s]+\)|\*[^*\n]+\*|_[^_\n]+_)/g

const BLOCK_START = /^\s*(```|~~~|#{1,6}\s|>\s?|[-*+]\s+|\d+[.)]\s+)/

function isHr(line: string): boolean {
  return /^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)
}

export function parseBlocks(source: string): Block[] {
  const lines = source.replace(/\r\n/g, '\n').split('\n')
  const blocks: Block[] = []
  let index = 0

  while (index < lines.length) {
    const line = lines[index]

    if (/^\s*$/.test(line)) {
      index += 1
      continue
    }

    const fence = line.match(/^\s*(```|~~~)\s*([^\s]*)/)
    if (fence) {
      const marker = fence[1]
      const lang = fence[2] ?? ''
      index += 1
      const code: string[] = []
      while (index < lines.length && !lines[index].trim().startsWith(marker)) {
        code.push(lines[index])
        index += 1
      }
      if (index < lines.length) index += 1
      blocks.push({ type: 'code', lang, code: code.join('\n') })
      continue
    }

    const heading = line.match(/^(#{1,6})\s+(.*)$/)
    if (heading) {
      blocks.push({ type: 'heading', level: heading[1].length, text: heading[2] })
      index += 1
      continue
    }

    if (isHr(line)) {
      blocks.push({ type: 'hr' })
      index += 1
      continue
    }

    if (/^\s*>\s?/.test(line)) {
      const quote: string[] = []
      while (index < lines.length && /^\s*>\s?/.test(lines[index])) {
        quote.push(lines[index].replace(/^\s*>\s?/, ''))
        index += 1
      }
      blocks.push({ type: 'quote', lines: quote })
      continue
    }

    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = []
      while (index < lines.length && /^\s*[-*+]\s+/.test(lines[index])) {
        items.push(lines[index].replace(/^\s*[-*+]\s+/, ''))
        index += 1
      }
      blocks.push({ type: 'list', ordered: false, items })
      continue
    }

    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items: string[] = []
      while (index < lines.length && /^\s*\d+[.)]\s+/.test(lines[index])) {
        items.push(lines[index].replace(/^\s*\d+[.)]\s+/, ''))
        index += 1
      }
      blocks.push({ type: 'list', ordered: true, items })
      continue
    }

    if (line.includes('|') && index + 1 < lines.length && isTableSeparator(lines[index + 1]) && splitRow(line).length === splitRow(lines[index + 1]).length) {
      const header = splitRow(line)
      index += 2
      const rows: string[][] = []
      while (index < lines.length && lines[index].includes('|') && !/^\s*$/.test(lines[index])) {
        const row = splitRow(lines[index])
        if (row.length !== header.length || BLOCK_START.test(lines[index])) break
        rows.push(row)
        index += 1
      }
      blocks.push({ type: 'table', header, rows })
      continue
    }

    const paragraph: string[] = [line]
    index += 1
    while (
      index < lines.length &&
      !/^\s*$/.test(lines[index]) &&
      !BLOCK_START.test(lines[index]) &&
      !isHr(lines[index]) &&
      !(lines[index].includes('|') && index + 1 < lines.length && isTableSeparator(lines[index + 1]))
    ) {
      paragraph.push(lines[index])
      index += 1
    }
    blocks.push({ type: 'paragraph', text: paragraph.join('\n') })
  }

  return blocks
}

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const parts = text.split(INLINE_PATTERN)
  return parts.map((part, index) => {
    const key = `${keyPrefix}-${index}`
    if (!part) return null

    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code
          key={key}
          className="rounded bg-panel px-1 py-0.5 font-mono text-[12px] text-brand"
        >
          {part.slice(1, -1)}
        </code>
      )
    }

    if (
      (part.startsWith('**') && part.endsWith('**')) ||
      (part.startsWith('__') && part.endsWith('__'))
    ) {
      return (
        <strong key={key} className="font-semibold text-ink">
          {renderInline(part.slice(2, -2), key)}
        </strong>
      )
    }

    if (part.startsWith('~~') && part.endsWith('~~')) {
      return (
        <span key={key} className="text-muted line-through">
          {part.slice(2, -2)}
        </span>
      )
    }

    if ((part.startsWith('*') && part.endsWith('*')) || (part.startsWith('_') && part.endsWith('_'))) {
      return (
        <em key={key} className="italic">
          {renderInline(part.slice(1, -1), key)}
        </em>
      )
    }

    const link = part.match(/^\[([^\]]+)\]\(([^)]+)\)$/)
    if (link) {
      return (
        <span key={key} className="text-brand underline decoration-brand/40" title={link[2]}>
          {link[1]}
        </span>
      )
    }

    return part
  })
}

const SQL_LANG = /^(sql|mysql|postgres|postgresql|sqlite|tsql|plsql)$/i

function CodeBlock({
  lang,
  code,
  onRunSql
}: {
  lang: string
  code: string
  onRunSql?: (sql: string) => void | Promise<void>
}) {
  const [copied, setCopied] = useState(false)
  const [running, setRunning] = useState(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const isSql = SQL_LANG.test(lang.trim())

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current)
    }
  }, [])

  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(code)
      setCopied(true)
      if (timerRef.current) clearTimeout(timerRef.current)
      timerRef.current = setTimeout(() => setCopied(false), 1500)
    } catch {
      // 剪贴板不可用时保持原样
    }
  }

  async function run(): Promise<void> {
    if (!onRunSql || running) return
    setRunning(true)
    try {
      await onRunSql(code)
    } finally {
      setRunning(false)
    }
  }

  return (
    <div className="my-2 overflow-hidden rounded-xl bg-panel-soft/60">
      <div className="flex items-center justify-between gap-2 border-b border-line bg-panel-soft/60 px-2.5 py-1 text-[12px] uppercase tracking-wide text-muted">
        <span>{lang || 'code'}</span>
        <div className="flex shrink-0 items-center gap-1 normal-case">
          <button
            type="button"
            onClick={() => void copy()}
            title="复制代码"
            className="flex items-center gap-1 rounded px-1 py-0.5 normal-case text-muted transition-colors hover:text-ink"
          >
            {copied ? <Check size={10} /> : <Copy size={10} />}
            {copied ? '已复制' : '复制'}
          </button>
          {isSql && onRunSql ? (
            <button
              type="button"
              onClick={() => void run()}
              disabled={running}
              title="在 SQL 工作区执行这段语句"
              aria-label="执行 SQL"
              className="flex items-center gap-1 rounded px-1.5 py-0.5 normal-case font-medium text-brand transition-colors hover:bg-brand-soft disabled:cursor-not-allowed disabled:opacity-60"
            >
              {running ? (
                <Loader2 size={10} className="animate-spin" />
              ) : (
                <Play size={10} fill="currentColor" strokeWidth={0} />
              )}
              {running ? '执行中…' : '执行'}
            </button>
          ) : null}
        </div>
      </div>
      <pre className="max-h-72 overflow-auto p-2.5 font-mono text-[12px] leading-5 text-ink">
        <code>{code}</code>
      </pre>
    </div>
  )
}

function Heading({ level, text }: { level: number; text: string }) {
  const Tag = (level <= 2 ? 'h3' : 'h4') as 'h3' | 'h4'
  return (
    <Tag
      className={`mb-1 mt-3 font-semibold text-ink first:mt-0 ${
        level <= 2 ? 'text-[14px]' : 'text-[12px]'
      }`}
    >
      {renderInline(text, `h-${level}-${text.slice(0, 8)}`)}
    </Tag>
  )
}

export function MarkdownText({
  text,
  onRunSql
}: {
  text: string
  onRunSql?: (sql: string) => void | Promise<void>
}) {
  const blocks = parseBlocks(text)

  return (
    <div className="text-[12px] leading-6 text-ink">
      {blocks.map((block, index) => {
        const key = `block-${index}`

        if (block.type === 'code') {
          return <CodeBlock key={key} lang={block.lang} code={block.code} onRunSql={onRunSql} />
        }

        if (block.type === 'heading') {
          return <Heading key={key} level={block.level} text={block.text} />
        }

        if (block.type === 'hr') {
          return <div key={key} className="my-3 h-px bg-line" />
        }

        if (block.type === 'quote') {
          return (
            <blockquote
              key={key}
              className="my-2 border-l-2 border-brand/40 bg-panel-soft/70 px-2.5 py-1.5 text-[12px] leading-5 text-muted"
            >
              {block.lines.map((line, lineIndex) => (
                <p key={`${key}-${lineIndex}`} className="whitespace-pre-wrap break-words">
                  {renderInline(line, `${key}-${lineIndex}`)}
                </p>
              ))}
            </blockquote>
          )
        }

        if (block.type === 'list') {
          const ListTag = block.ordered ? 'ol' : 'ul'
          return (
            <ListTag
              key={key}
              className={`my-1.5 space-y-1 pl-4 ${
                block.ordered ? 'list-decimal' : 'list-disc'
              } marker:text-muted/60`}
            >
              {block.items.map((item, itemIndex) => (
                <li key={`${key}-${itemIndex}`} className="pl-0.5 leading-6">
                  {renderInline(item, `${key}-${itemIndex}`)}
                </li>
              ))}
            </ListTag>
          )
        }

        if (block.type === 'table') {
          return (
            <div key={key} className="my-2 overflow-x-auto rounded-lg border border-line">
              <button type="button" className="btn btn-ghost text-xs" onClick={() => {
                const text = [block.header, ...block.rows].map(row => row.join('\t')).join('\n')
                void navigator.clipboard.writeText(text)
              }}>复制表格</button>
              <table className="min-w-full border-collapse text-[12px]">
                <thead className="bg-panel-soft">
                  <tr>
                    {block.header.map((cell, cellIndex) => (
                      <th
                        key={`${key}-h-${cellIndex}`}
                        className="whitespace-nowrap border-b border-line px-2.5 py-1.5 text-left font-medium text-muted"
                      >
                        {renderInline(cell, `${key}-h-${cellIndex}`)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {block.rows.map((row, rowIndex) => (
                    <tr key={`${key}-r-${rowIndex}`} className="border-b border-line/50 last:border-b-0">
                      {block.header.map((_, cellIndex) => (
                        <td
                          key={`${key}-r-${rowIndex}-${cellIndex}`}
                          className="min-w-24 max-w-64 break-words [overflow-wrap:anywhere] px-2.5 py-1.5 text-ink"
                        >
                          {renderInline(row[cellIndex] ?? '', `${key}-r-${rowIndex}-${cellIndex}`)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        }

        return (
          <p key={key} className="my-1.5 whitespace-pre-wrap break-words first:mt-0">
            {renderInline(block.text, key)}
          </p>
        )
      })}
    </div>
  )
}
