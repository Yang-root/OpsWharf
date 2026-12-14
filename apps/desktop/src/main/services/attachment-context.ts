import { truncateText } from '../connectors/attachment-parse'

export function requestedPages(question: string): number[] {
  const selected = new Set<number>()
  for (const match of question.matchAll(/第\s*(\d{1,5})(?:\s*[-至到–]\s*(\d{1,5}))?\s*页/g)) {
    const start = Number(match[1])
    const end = Number(match[2] ?? start)
    if (start < 1 || end < start || end - start >= 30) throw new Error('请指定有效页码，一次最多 30 页')
    for (let i = start; i <= end; i++) selected.add(i)
    if (selected.size > 30) throw new Error('一次最多指定 30 页')
  }
  return [...selected]
}

/** 先按页、再按行分段，保留源位置。指定页不匹配时不退回无关页面。 */
export function pickContext(text: string, question: string, pdf: boolean, budget: number) {
  const wanted = pdf ? requestedPages(question) : []
  if (!wanted.length && Buffer.byteLength(text) <= budget) return { text, detail: '正文已完整读取' }
  const words = [...new Set(question.toLowerCase().match(/[a-z0-9_.-]{3,}|[\u4e00-\u9fff]{2,}/g) ?? [])].slice(0, 24)
  const terms = words.flatMap(w => /[\u4e00-\u9fff]/.test(w) ? Array.from(w.slice(1, 24), (_, i) => w.slice(i, i + 2)) : [w]).slice(0, 64)
  const chunks: { at: number; title: string; body: string; score: number }[] = []
  let line = 1
  const pages = pdf ? text.split(/(?=^【第 \d+ 页】)/m) : [text]
  for (const page of pages) {
    const num = Number(page.match(/^【第 (\d+) 页】/)?.[1])
    if (wanted.length && !wanted.includes(num)) continue
    for (let i = 0; i < page.length;) {
      const start = i
      const end = page.lastIndexOf('\n', Math.min(i + 1800, page.length - 1))
      i = end > i + 900 ? end + 1 : Math.min(i + 1800, page.length)
      const body = page.slice(start, i)
      const lower = body.toLowerCase()
      const title = pdf ? `第 ${num} 页` : `第 ${line} 行起`
      chunks.push({ at: chunks.length, title, body, score: terms.filter(w => lower.includes(w)).length })
      line += body.split('\n').length - 1
    }
  }
  const selected = []
  let clipped = false
  for (const chunk of chunks.sort((a,b) => b.score - a.score)) {
    if (budget < 256) break
    const read = truncateText(chunk.body, budget - 80)
    selected.push({ ...chunk, body: read.text })
    clipped ||= read.truncated
    budget -= Buffer.byteLength(read.text) + 80
  }
  const content = selected.sort((a,b) => a.at - b.at).map(c => `【${c.title}】\n${c.body}`).join('\n')
  return { text: content || '指定页不在该文件中', detail: `仅引用下列片段，选取 ${selected.length}/${chunks.length} 段${clipped ? '，末段截断' : ''}，不可假设读过其余内容` }
}
