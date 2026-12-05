import mammoth from 'mammoth'
import { extensionOf } from './attachment-parse'

export interface ParsedDocument {
  text: string
  /** PDF 页数 / DOCX 段落数 */
  unitCount: number
  format: 'pdf' | 'docx'
}

const PDF_SIGNATURE = Buffer.from('%PDF-')
const ZIP_SIGNATURE = Buffer.from([0x50, 0x4b, 0x03, 0x04])

export function isPdfBytes(bytes: Buffer): boolean {
  return bytes.subarray(0, 5).equals(PDF_SIGNATURE)
}

export function isZipBytes(bytes: Buffer): boolean {
  return bytes.length >= 4 && bytes.subarray(0, 4).equals(ZIP_SIGNATURE)
}

/** 把驱动异常翻译成可读原因，不透传栈。 */
function readableError(error: unknown, format: 'pdf' | 'docx'): string {
  const message = error instanceof Error ? error.message : String(error)
  if (/password|encrypt/i.test(message)) return '文档已加密，暂不支持有密码的文件'
  if (/invalid|corrupt|malformed|unexpected end/i.test(message)) {
    return `文件不是有效的 ${format.toUpperCase()}，可能已损坏`
  }
  return `解析失败：${message.slice(0, 120)}`
}

/**
 * 逐页提取 PDF 文本，保留页码标记。
 * unpdf 是 ESM-only，必须动态 import（CJS 输出里 Rollup 会保留 import()）。
 */
async function parsePdf(bytes: Buffer): Promise<ParsedDocument> {
  if (!isPdfBytes(bytes)) throw new Error('文件内容不是有效的 PDF')

  const { extractText } = await import('unpdf')
  const result = await extractText(new Uint8Array(bytes), { mergePages: false })
  const pages = Array.isArray(result.text) ? result.text : [result.text]

  const text = pages
    .map((page, index) => `【第 ${index + 1} 页】\n${page.trim()}`)
    .join('\n\n')
    .trim()

  if (pages.every((page) => page.trim().length === 0)) {
    throw new Error('未提取到文本，可能是扫描件（扫描件识别暂不支持）')
  }

  return { text, unitCount: pages.length, format: 'pdf' }
}

/** DOCX 只取纯文本，避免 HTML 标签污染上下文。 */
async function parseDocx(bytes: Buffer): Promise<ParsedDocument> {
  if (!isZipBytes(bytes)) throw new Error('文件内容不是有效的 .docx')

  const result = await mammoth.extractRawText({ buffer: bytes })
  const text = result.value.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
  if (!text) throw new Error('文档中没有可提取的文本')

  const paragraphs = text.split('\n').filter((line) => line.trim().length > 0).length
  return { text, unitCount: paragraphs, format: 'docx' }
}

/** 按扩展名分派；不支持的格式直接拒绝，不交给解析器。 */
export async function parseDocument(name: string, bytes: Buffer): Promise<ParsedDocument> {
  const ext = extensionOf(name)

  if (ext === 'pdf') {
    try {
      return await parsePdf(bytes)
    } catch (error) {
      if (error instanceof Error && /^(文件内容|未提取到)/.test(error.message)) throw error
      throw new Error(readableError(error, 'pdf'))
    }
  }

  if (ext === 'docx') {
    try {
      return await parseDocx(bytes)
    } catch (error) {
      if (error instanceof Error && /^(文件内容|文档中)/.test(error.message)) throw error
      throw new Error(readableError(error, 'docx'))
    }
  }

  if (ext === 'doc') throw new Error('暂不支持 .doc 格式，请另存为 .docx 后重试')
  throw new Error('暂不支持该文档格式')
}
