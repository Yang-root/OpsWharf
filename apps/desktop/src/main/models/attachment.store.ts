import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app } from 'electron'
import type { AttachmentKind, AttachmentMeta } from '../../shared/api'
import { MAX_TEXT_BYTES, MAX_TEXT_LINES, extensionOf, truncateText } from '../connectors/attachment-parse'

export interface StoredAttachment extends AttachmentMeta {
  /** 目录内原始文件名，如 `original.log` */
  fileName: string
  sha256: string
  lineCount: number
  /** 提取出的正文文件名（PDF / DOCX），纯文本附件为 undefined */
  textFileName?: string
  /** PDF 页数 / DOCX 段落数 */
  unitCount?: number
  visualPages?: number[]
  imageOnly?: boolean
}

/** id 必须是 36 位 uuid：既防路径穿越，也防把任意路径当 id 传进来。 */
export function isValidAttachmentId(id: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
}

function rootDir(): string {
  return join(app.getPath('userData'), 'attachments')
}

function attachmentDir(id: string): string {
  return join(rootDir(), id)
}

function metaPath(id: string): string {
  return join(attachmentDir(id), 'meta.json')
}

function originalName(name: string): string {
  const ext = extensionOf(name)
  return ext ? `original.${ext}` : 'original.txt'
}

export interface SaveAttachmentInput {
  name: string
  kind: AttachmentKind
  mime: string
  bytes: Buffer
  detail: string
  lineCount: number
  /** 文档解析出的正文；写入 extracted.txt */
  extractedText?: string
  unitCount?: number
  visualPages?: number[]
  imageOnly?: boolean
}

export async function saveAttachment(input: SaveAttachmentInput): Promise<StoredAttachment> {
  const id = randomUUID()
  const directory = attachmentDir(id)
  await mkdir(directory, { recursive: true })

  const fileName = originalName(input.name)
  const record: StoredAttachment = {
    id,
    name: input.name,
    kind: input.kind,
    mime: input.mime,
    bytes: input.bytes.length,
    status: 'ready',
    detail: input.detail,
    createdAt: new Date().toISOString(),
    fileName,
    sha256: createHash('sha256').update(input.bytes).digest('hex'),
    lineCount: input.lineCount,
    ...(input.extractedText !== undefined ? { textFileName: 'extracted.txt' } : {}),
    visualPages: input.visualPages,
    imageOnly: input.imageOnly,
    ...(input.unitCount !== undefined ? { unitCount: input.unitCount } : {})
  }

  await writeFile(join(directory, fileName), input.bytes)
  if (input.extractedText !== undefined) {
    await writeFile(join(directory, 'extracted.txt'), input.extractedText, 'utf8')
  }
  await writeFile(metaPath(id), JSON.stringify(record, null, 2), 'utf8')
  return record
}

/** 读取元数据；id 非法、目录缺失或 meta 损坏都返回 null，不抛异常。 */
export async function readAttachment(id: string): Promise<StoredAttachment | null> {
  if (!isValidAttachmentId(id)) return null
  try {
    const raw = await readFile(metaPath(id), 'utf8')
    const parsed = JSON.parse(raw) as StoredAttachment
    if (!parsed || parsed.id !== id || typeof parsed.name !== 'string' ||
        parsed.fileName !== originalName(parsed.name) || !/^original\.[a-z0-9]+$/i.test(parsed.fileName) ||
        (parsed.textFileName !== undefined && parsed.textFileName !== 'extracted.txt')) return null
    return parsed
  } catch {
    return null
  }
}

/** 原始文件的绝对路径；调用方应先用 readAttachment 校验记录。 */
export function originalFilePath(record: StoredAttachment): string {
  return join(attachmentDir(record.id), record.fileName)
}

export async function readAttachmentBytes(record: StoredAttachment): Promise<Buffer | null> {
  if (!isValidAttachmentId(record.id)) return null
  try {
    const data = await readFile(originalFilePath(record))
    return createHash('sha256').update(data).digest('hex') === record.sha256 ? data : null
  } catch {
    return null
  }
}

/**
 * 读取附件正文：文档优先读解析结果 `extracted.txt`，
 * 纯文本附件读原始文件。返回已按上限截断的内容。
 */
export async function readAttachmentText(
  record: StoredAttachment,
  maxBytes = MAX_TEXT_BYTES,
  maxLines = MAX_TEXT_LINES
): Promise<{ text: string; detail: string; truncated: boolean } | null> {
  if (!isValidAttachmentId(record.id)) return null

  if (record.textFileName) {
    try {
      const extracted = await readFile(join(attachmentDir(record.id), record.textFileName), 'utf8')
      return truncateText(extracted, maxBytes, maxLines)
    } catch {
      return null
    }
  }

  const bytes = await readAttachmentBytes(record)
  if (!bytes) return null
  return truncateText(bytes.toString('utf8'), maxBytes, maxLines)
}

export async function removeAttachment(id: string): Promise<void> {
  if (!isValidAttachmentId(id)) return
  try {
    await rm(attachmentDir(id), { recursive: true, force: true })
  } catch {
    // 已删除时忽略：UI 不应因清理失败而报错
  }
}

/**
 * 启动整理：缺 meta.json 的目录移入 `_orphan/`，不直接删除。
 * 返回移动数量，供日志查看。
 */
export async function pruneOrphans(): Promise<number> {
  const root = rootDir()
  await mkdir(root, { recursive: true })

  let names: string[]
  try {
    names = await readdir(root)
  } catch {
    return 0
  }

  let moved = 0
  for (const name of names) {
    if (!isValidAttachmentId(name)) continue
    const record = await readAttachment(name)
    if (record) continue

    const target = join(root, '_orphan')
    await mkdir(target, { recursive: true })
    try {
      await rename(join(root, name), join(target, `${name}-${Date.now()}`))
      moved += 1
    } catch {
      // 移动失败保持原样，下次启动再试
    }
  }
  return moved
}
