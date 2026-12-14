import {
  useEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type ReactNode
} from 'react'
import { FileText, Image as ImageIcon, X } from 'lucide-react'
import type { AttachmentFileInput, AttachmentMeta } from '@shared/api'

/** 单文件上限，与主进程保持一致；超限直接给失败卡片，不读取内容。 */
const MAX_FILE_BYTES = 5 * 1024 * 1024
const MAX_ITEMS = 5

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`
  return `${(bytes / 1024 / 1024).toFixed(1)}MB`
}

function toBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('文件读取失败'))
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : ''
      const index = result.indexOf(',')
      resolve(index >= 0 ? result.slice(index + 1) : '')
    }
    reader.readAsDataURL(file)
  })
}

function carriesFiles(transfer: DataTransfer | null): boolean {
  return transfer !== null && Array.from(transfer.types).includes('Files')
}

export interface AttachmentDraftOptions {
  items: AttachmentMeta[]
  onChange: (items: AttachmentMeta[]) => void
  disabled: boolean
  /** 当前模型是否支持图像输入；决定图片卡片文案 */
  imageInput: boolean
}

export interface AttachmentDraftZoneProps {
  onDragEnter: (event: DragEvent<HTMLElement>) => void
  onDragLeave: (event: DragEvent<HTMLElement>) => void
  onDragOver: (event: DragEvent<HTMLElement>) => void
  onDrop: (event: DragEvent<HTMLElement>) => void
  onPaste: (event: ClipboardEvent<HTMLElement>) => void
}

export interface AttachmentDraft {
  busy: boolean
  /** 有文件正被拖到输入框上方 */
  dragging: boolean
  error: string | null
  openPicker: () => void
  remove: (id: string) => Promise<void>
  /** 挂到输入框容器：选择按钮之外的拖拽与粘贴入口 */
  zoneProps: AttachmentDraftZoneProps
  /** 隐藏的文件选择输入 */
  hiddenInput: ReactNode
  /** 附件胶囊行；没有附件时为 null */
  chips: ReactNode
}

/**
 * 输入框内附件草稿：文件选择、拖拽、粘贴共用同一套导入与卡片逻辑。
 * zoneProps 应挂在整个输入框容器上，textarea 的粘贴事件会冒泡到这里。
 */
export function useAttachmentDraft({
  items,
  onChange,
  disabled,
  imageInput
}: AttachmentDraftOptions): AttachmentDraft {
  const inputRef = useRef<HTMLInputElement>(null)
  // dragenter/dragleave 会在子元素间反复触发，用深度计数避免高亮闪烁
  const dragDepth = useRef(0)
  const [busy, setBusy] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [preview, setPreview] = useState<{ name: string; dataUrl: string } | null>(null)

  useEffect(() => {
    if (!preview) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setPreview(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [preview])

  const addFiles = async (files: File[]): Promise<void> => {
    if (disabled || busy || files.length === 0) return
    if (items.length + files.length > MAX_ITEMS) {
      setError('每条消息最多 5 个附件，请减少文件数量后重试')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const payload: AttachmentFileInput[] = []
      const rejected: AttachmentMeta[] = []

      for (const file of files) {
        if (file.size > MAX_FILE_BYTES) {
          rejected.push({
            id: `failed-${crypto.randomUUID()}`,
            name: file.name,
            kind: 'unsupported',
            mime: file.type,
            bytes: file.size,
            status: 'failed',
            detail: '',
            error: `文件超过 ${formatSize(MAX_FILE_BYTES)} 上限`,
            createdAt: new Date().toISOString()
          })
          continue
        }
        payload.push({ name: file.name, mime: file.type, dataBase64: await toBase64(file) })
      }

      const imported = payload.length ? await window.api.attachments.add({ files: payload }) : []
      onChange([...items, ...rejected, ...imported])
    } catch (err) {
      setError(err instanceof Error ? err.message : '附件导入失败')
    } finally {
      setBusy(false)
    }
  }

  const remove = async (id: string): Promise<void> => {
    onChange(items.filter((item) => item.id !== id))
    if (!id.startsWith('failed-')) {
      try {
        await window.api.attachments.remove(id)
      } catch {
        // 移除失败不影响界面状态，文件留给启动时整理
      }
    }
  }

  const open = async (id: string): Promise<void> => {
    // 失败卡片没有落盘文件，不可打开
    if (id.startsWith('failed-')) return
    const item = items.find((entry) => entry.id === id)
    setError(null)
    try {
      // 图片在界内预览：系统图片关联可能指向未安装的第三方看图工具
      if (item?.kind === 'image') {
        const image = await window.api.attachments.readImage(id)
        setPreview({ name: image.name, dataUrl: image.dataUrl })
        return
      }
      await window.api.attachments.open(id)
    } catch (err) {
      setError(err instanceof Error ? err.message : '无法打开附件')
    }
  }

  const zoneProps: AttachmentDraftZoneProps = {
    onDragEnter: (event) => {
      if (!carriesFiles(event.dataTransfer)) return
      event.preventDefault()
      dragDepth.current += 1
      if (!disabled) setDragging(true)
    },
    onDragOver: (event) => {
      if (!carriesFiles(event.dataTransfer)) return
      // 必须阻止默认行为才能接收 drop，也避免 Electron 把文件当导航打开
      event.preventDefault()
      if (!disabled) event.dataTransfer.dropEffect = 'copy'
    },
    onDragLeave: (event) => {
      if (!carriesFiles(event.dataTransfer)) return
      dragDepth.current = Math.max(0, dragDepth.current - 1)
      if (dragDepth.current === 0) setDragging(false)
    },
    onDrop: (event) => {
      if (!carriesFiles(event.dataTransfer)) return
      event.preventDefault()
      dragDepth.current = 0
      setDragging(false)
      void addFiles(Array.from(event.dataTransfer.files ?? []))
    },
    onPaste: (event) => {
      const files = Array.from(event.clipboardData?.files ?? [])
      if (files.length === 0) return
      // 剪贴板带文件时接管粘贴；纯文本粘贴不受影响
      event.preventDefault()
      void addFiles(files)
    }
  }

  const chips =
    items.length === 0 ? null : (
      <>
      {items.some(item => item.kind === 'document' && item.name.toLowerCase().endsWith('.pdf')) &&
        <p className="mb-1 px-1 text-[12px] text-muted">{imageInput ? '每份 PDF 最多附带 3 张含图页，可在问题中指定“第 2 页”。' : '当前仅能读取 PDF 文字层，扫描件需要视觉模型。'}</p>}
      <div className="mb-1 flex flex-wrap items-center gap-1.5 px-1">
        {items.map((item) => (
          <span
            key={item.id}
            className={`flex max-w-[220px] items-center gap-1 rounded-md border px-1.5 py-0.5 text-[12px] ${
              item.status === 'failed'
                ? 'border-danger/40 bg-danger/10 text-danger'
                : 'border-line bg-panel text-muted'
            }`}
          >
            <button
              type="button"
              disabled={item.status === 'failed'}
              onClick={() => void open(item.id)}
              title={
                item.error ??
                [
                  item.name,
                  item.kind === 'image'
                    ? imageInput
                      ? '将随消息发送'
                      : '当前模型不支持图片，发送时会跳过'
                    : item.detail,
                  item.status === 'failed'
                    ? '导入失败'
                    : item.kind === 'image'
                      ? '点击预览图片'
                      : item.kind === 'text' ? '在文件夹中显示' : '点击打开原文件'
                ].join(' · ')
              }
              className="flex min-w-0 items-center gap-1 rounded-sm hover:text-ink disabled:cursor-default disabled:hover:text-inherit"
            >
              {item.kind === 'image' ? <ImageIcon size={11} /> : <FileText size={11} />}
              <span className="min-w-0 truncate">{item.name}</span>
              <span className="shrink-0 text-muted/70">
                {item.status === 'failed'
                  ? '失败'
                  : item.kind === 'image' && !imageInput
                    ? '跳过'
                    : formatSize(item.bytes)}
              </span>
            </button>
            <button
              type="button"
              disabled={busy}
              aria-label={`移除 ${item.name}`}
              onClick={() => void remove(item.id)}
              className="shrink-0 rounded p-0.5 hover:bg-panel-soft hover:text-ink"
            >
              <X size={10} />
            </button>
          </span>
        ))}
      </div>
      {preview ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`预览 ${preview.name}`}
          className="fixed inset-0 z-[60] flex flex-col items-center justify-center gap-4 bg-slate-950/75 px-8 py-10 backdrop-blur-[2px]"
          onMouseDown={() => setPreview(null)}
        >
          <img
            src={preview.dataUrl}
            alt={preview.name}
            className="min-h-0 max-w-full rounded-xl border border-white/10 bg-slate-900 object-contain shadow-2xl"
            style={{ maxHeight: 'calc(100vh - 140px)' }}
            onMouseDown={(event) => event.stopPropagation()}
          />
          <button
            autoFocus
            type="button"
            onClick={() => setPreview(null)}
            title="关闭预览"
            className="flex max-w-[min(90vw,560px)] shrink-0 items-center gap-2 rounded-full bg-slate-800/95 px-4 py-2 text-[13px] text-slate-100 shadow-lg transition-colors hover:bg-slate-700"
          >
            <X size={14} className="shrink-0 text-slate-400" />
            <span className="min-w-0 truncate">{preview.name}</span>
          </button>
        </div>
      ) : null}
      </>
    )

  const hiddenInput = (
    <input
      ref={inputRef}
      type="file"
      multiple
      className="hidden"
      onChange={(event) => {
        const files = Array.from(event.target.files ?? [])
        event.target.value = ''
        void addFiles(files)
      }}
    />
  )

  return {
    busy,
    dragging,
    error,
    openPicker: () => inputRef.current?.click(),
    remove,
    zoneProps,
    hiddenInput,
    chips
  }
}
