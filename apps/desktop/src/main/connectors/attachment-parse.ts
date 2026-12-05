import type { AttachmentKind } from '../../shared/api'

/** 扩展名 → 类型。判定以扩展名 + 内容双重校验，拖入文件的 MIME 不可信。 */
const TEXT_EXT = new Set([
  'txt',
  'md',
  'markdown',
  'log',
  'yaml',
  'yml',
  'json',
  'csv',
  'tsv',
  'conf',
  'cfg',
  'ini',
  'properties',
  'env',
  'sh',
  'bash',
  'zsh',
  'py',
  'ts',
  'js',
  'sql',
  'xml',
  'html',
  'css'
])

const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif'])
const DOCUMENT_EXT = new Set(['pdf', 'docx', 'xlsx', 'pptx', 'doc'])

const PDF_SIGNATURE = Buffer.from('%PDF-')
const ZIP_SIGNATURE = Buffer.from([0x50, 0x4b, 0x03, 0x04])

/** 单文件上限 5MB；文本内联上限 512KB 与 8000 行。 */
export const MAX_FILE_BYTES = 5 * 1024 * 1024
export const MAX_TEXT_BYTES = 512 * 1024
export const MAX_TEXT_LINES = 8000
export const MAX_FILES_PER_PROMPT = 5

export function extensionOf(name: string): string {
  const index = name.lastIndexOf('.')
  if (index <= 0 || index === name.length - 1) return ''
  return name.slice(index + 1).toLowerCase()
}

/** 扩展名预判；内容校验在 classifyAttachment 里做。 */
export function kindByExtension(name: string): AttachmentKind {
  const ext = extensionOf(name)
  if (TEXT_EXT.has(ext)) return 'text'
  if (IMAGE_EXT.has(ext)) return 'image'
  if (DOCUMENT_EXT.has(ext)) return 'document'
  return 'unsupported'
}

function startsWith(head: Buffer, signature: readonly number[]): boolean {
  if (head.length < signature.length) return false
  return signature.every((byte, index) => head[index] === byte)
}

/** 图片魔数：避免把改了后缀的二进制当图片存下来。 */
export function isImageContent(head: Buffer, name: string): boolean {
  const ext = extensionOf(name)
  if (ext === 'png') return startsWith(head, [0x89, 0x50, 0x4e, 0x47])
  if (ext === 'jpg' || ext === 'jpeg') return startsWith(head, [0xff, 0xd8, 0xff])
  if (ext === 'gif') return startsWith(head, [0x47, 0x49, 0x46, 0x38])
  if (ext === 'webp') {
    return (
      startsWith(head, [0x52, 0x49, 0x46, 0x46]) &&
      head.length >= 12 &&
      head.subarray(8, 12).toString('ascii') === 'WEBP'
    )
  }
  return false
}

/** 文本判定：无 NUL 字节，且能按 UTF-8 解码（不合法序列会被替换成 U+FFFD）。 */
export function isTextContent(head: Buffer): boolean {
  if (head.includes(0)) return false
  const decoded = head.toString('utf8')
  // 含大量替换字符说明不是 UTF-8 文本
  const replacements = (decoded.match(/\ufffd/g) ?? []).length
  return decoded.length === 0 ? true : replacements / decoded.length < 0.02
}

export interface ClassifiedAttachment {
  kind: AttachmentKind
  ok: boolean
  /** 不通过时的原因，直接给用户看 */
  error?: string
}

/** 结合扩展名与文件头判定；不通过的不入库。 */
export function classifyAttachment(name: string, head: Buffer): ClassifiedAttachment {
  const kind = kindByExtension(name)

  if (kind === 'unsupported') {
    return { kind, ok: false, error: '不支持的文件类型' }
  }
  if (kind === 'document') {
    const ext = extensionOf(name)
    if (ext === 'pdf') {
      return head.subarray(0, 5).equals(PDF_SIGNATURE)
        ? { kind, ok: true }
        : { kind, ok: false, error: '文件内容不是有效的 PDF' }
    }
    if (ext === 'docx') {
      return head.subarray(0, 4).equals(ZIP_SIGNATURE)
        ? { kind, ok: true }
        : { kind, ok: false, error: '文件内容不是有效的 .docx' }
    }
    return {
      kind,
      ok: false,
      error: ext === 'doc' ? '暂不支持 .doc 格式，请另存为 .docx 后重试' : '暂不支持该文档格式'
    }
  }
  if (kind === 'image') {
    return isImageContent(head, name)
      ? { kind, ok: true }
      : { kind, ok: false, error: '文件内容不是有效的图片' }
  }
  return isTextContent(head)
    ? { kind, ok: true }
    : { kind, ok: false, error: '不是文本文件（含二进制内容或编码不是 UTF-8）' }
}

/**
 * 按字节与行数截断文本，回退到完整 UTF-8 字符边界。
 * 返回实际内容与提示语，提示语直接展示给用户。
 */
export function truncateText(
  text: string,
  maxBytes = MAX_TEXT_BYTES,
  maxLines = MAX_TEXT_LINES
): { text: string; truncated: boolean; detail: string } {
  const lines = text.split('\n')
  const lineLimited = lines.length > maxLines
  const source = lineLimited ? lines.slice(0, maxLines).join('\n') : text

  const buffer = Buffer.from(source, 'utf8')
  if (buffer.length <= maxBytes) {
    const detail = lineLimited ? `已读取前 ${maxLines} 行（共 ${lines.length} 行）` : `已读取全部`
    return { text: source, truncated: lineLimited, detail }
  }

  const cut = buffer.subarray(0, maxBytes)
  const end = safeUtf8End(cut)
  const output = cut.subarray(0, end).toString('utf8')

  const detail = `已截断，读取前 ${Math.round(maxBytes / 1024)}KB（共 ${Math.ceil(buffer.length / 1024)}KB）`
  return { text: output, truncated: true, detail }
}

/**
 * 找到不切断多字节字符的结束位置。
 * 从末尾向前最多看 3 个字节：遇到续字节继续往前，遇到首字节则判断整个序列是否被截断。
 */
function safeUtf8End(buffer: Buffer): number {
  let end = buffer.length
  for (let back = 1; back <= 3 && end - back >= 0; back += 1) {
    const byte = buffer[end - back]
    if ((byte & 0xc0) === 0x80) continue
    const expected =
      (byte & 0xf8) === 0xf0 ? 4 : (byte & 0xf0) === 0xe0 ? 3 : (byte & 0xe0) === 0xc0 ? 2 : 1
    if (back < expected) end -= back
    return end
  }
  return end
}

/** 把字节数格式化成给用户看的大小。 */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`
  return `${(bytes / 1024 / 1024).toFixed(1)}MB`
}
