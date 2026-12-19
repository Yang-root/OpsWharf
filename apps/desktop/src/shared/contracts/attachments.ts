/** 对话附件：本 spec 只把文本类内联进上下文，图片仅登记（视觉能力见 040）。 */
export type AttachmentKind = 'text' | 'image' | 'document' | 'unsupported'
export type AttachmentStatus = 'ready' | 'failed'

export interface AttachmentMeta {
  id: string
  name: string
  kind: AttachmentKind
  mime: string
  bytes: number
  status: AttachmentStatus
  /** 给用户看的读取说明，如「已读取 12.3KB」「已截断，读取前 512KB」 */
  detail: string
  /** status=failed 时的原因 */
  error?: string
  createdAt: string
}

/** 图片附件的内嵌预览：data URL 供界面直接展示，不依赖系统图片关联 */
export interface AttachmentPreview {
  name: string
  mime: string
  dataUrl: string
}

/** 拖入 / 粘贴：渲染层把文件内容转 base64 交给主进程 */
export interface AttachmentFileInput {
  name: string
  mime: string
  dataBase64: string
}

export interface AttachmentPickInput {
  /** 预填给系统选择器的扩展名过滤；为空则用主进程默认白名单 */
  extensions?: string[]
}
