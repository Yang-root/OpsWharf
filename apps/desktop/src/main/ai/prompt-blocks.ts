import type { AttachmentKind } from '../../shared/api'
import { extensionOf, isImageContent } from '../connectors/attachment-parse'

export type PromptImageMime = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'

export interface PromptImage {
  mimeType: PromptImageMime
  /** canonical base64（无空白、可往返） */
  data: string
}

export type PromptContentBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; mimeType: string; data: string }

/** ACP 只接受这四种位图格式。 */
const MIME_BY_EXT: Record<string, PromptImageMime> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif'
}

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024

/** 图片转内容块；扩展名、大小、魔数、base64 全部校验后才允许发送。 */
export function toPromptImage(name: string, bytes: Buffer): PromptImage {
  const mimeType = MIME_BY_EXT[extensionOf(name)]
  if (!mimeType) throw new Error('不支持的图片格式，仅支持 PNG / JPEG / WebP / GIF')
  if (bytes.length === 0) throw new Error('图片内容为空')
  if (bytes.length > MAX_IMAGE_BYTES) throw new Error('图片超过 5MB 上限，请压缩后重试')
  if (!isImageContent(bytes.subarray(0, 16), name)) throw new Error('图片文件已损坏或格式不符')

  const data = bytes.toString('base64')
  // dsh 会校验 canonical base64：往返必须一致
  if (Buffer.from(data, 'base64').toString('base64') !== data) {
    throw new Error('图片编码失败，请重新添加')
  }
  return { mimeType, data }
}

export interface BuildPromptInput {
  text: string
  attachmentTexts: string[]
  images: PromptImage[]
  imageInput: boolean
}

/**
 * 组装 ACP prompt 内容块：附件文本 → 图片（能力允许时）→ 用户问题。
 * 能力不支持时不构造图片块，改为一段说明，避免服务端白跑一次准入。
 */
export function buildPromptBlocks(input: BuildPromptInput): {
  blocks: PromptContentBlock[]
  skippedImages: number
} {
  const blocks: PromptContentBlock[] = input.attachmentTexts.map((text) => ({ type: 'text', text }))

  if (!input.imageInput && input.images.length > 0) {
    blocks.push({
      type: 'text',
      text: `【图片未发送】当前模型未声明图像输入能力，已跳过 ${input.images.length} 张图片。`
    })
  }

  if (input.imageInput) {
    for (const image of input.images) {
      blocks.push({ type: 'image', mimeType: image.mimeType, data: image.data })
    }
  }

  blocks.push({ type: 'text', text: input.text })
  return { blocks, skippedImages: input.imageInput ? 0 : input.images.length }
}

/** 判断某个失败是否值得"去掉图片重发一次"。鉴权/超时/配额不重试。 */
export function shouldRetryWithoutImages(message: string, imageCount: number): boolean {
  if (imageCount <= 0) return false
  if (/api key|unauthor|forbidden|quota|rate limit|timeout|超时|余额/i.test(message)) return false
  return /image|modalit|multimodal|does not declare|attachment|content block/i.test(message)
}

/** 图片类附件与文档/文本附件的区分，供调用方分流读取方式。 */
export function isImageKind(kind: AttachmentKind): boolean {
  return kind === 'image'
}
