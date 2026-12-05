import { useRef, useState } from 'react'
import { FileText, Image as ImageIcon, Loader2, Paperclip, X } from 'lucide-react'
import type { AttachmentFileInput, AttachmentMeta } from '@shared/api'

interface AttachmentBarProps {
  items: AttachmentMeta[]
  onChange: (items: AttachmentMeta[]) => void
  disabled?: boolean
  /** 当前模型是否支持图像输入；决定图片卡片文案 */
  imageInput?: boolean
}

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

/** 单文件上限，与主进程保持一致；超限直接给失败卡片，不读取内容。 */
const MAX_FILE_BYTES = 5 * 1024 * 1024

export function AttachmentBar({
  items,
  onChange,
  disabled,
  imageInput = false
}: AttachmentBarProps): React.JSX.Element {
  const inputRef = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const addFiles = async (files: File[]): Promise<void> => {
    if (disabled || busy || files.length === 0) return
    setBusy(true)
    setError(null)
    try {
      const payload: AttachmentFileInput[] = []
      const rejected: AttachmentMeta[] = []

      for (const file of files.slice(0, 5)) {
        if (file.size > MAX_FILE_BYTES) {
          rejected.push({
            id: `failed-${file.name}`,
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
      onChange([...items, ...rejected, ...imported].slice(0, 8))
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

  return (
    <div className="mb-1.5">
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

      <div
        onDragOver={(event) => {
          event.preventDefault()
          setDragging(true)
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => {
          event.preventDefault()
          setDragging(false)
          void addFiles(Array.from(event.dataTransfer.files ?? []))
        }}
        onPaste={(event) => {
          const files = Array.from(event.clipboardData?.files ?? [])
          if (files.length) {
            event.preventDefault()
            void addFiles(files)
          }
        }}
        className={`flex flex-wrap items-center gap-1.5 rounded-lg border border-dashed px-1.5 py-1 transition-colors ${
          dragging ? 'border-brand bg-brand-soft/40' : 'border-transparent'
        }`}
      >
        <button
          type="button"
          disabled={disabled || busy}
          onClick={() => inputRef.current?.click()}
          title="添加附件（也可拖入文件或粘贴截图）"
          className="flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[12px] text-muted transition-colors hover:bg-panel-soft hover:text-ink disabled:opacity-40"
        >
          {busy ? <Loader2 size={12} className="animate-spin" /> : <Paperclip size={12} />}
          添加附件
        </button>

        {items.map((item) => (
          <span
            key={item.id}
            title={
              item.error ??
              (item.kind === 'image'
                ? `${item.name} · ${imageInput ? '将随消息发送' : '当前模型不支持图片，发送时会跳过'}`
                : `${item.name} · ${item.detail}`)
            }
            className={`flex max-w-[220px] items-center gap-1 rounded-md border px-1.5 py-0.5 text-[12px] ${
              item.status === 'failed'
                ? 'border-danger/40 bg-danger/10 text-danger'
                : 'border-line bg-panel text-muted'
            }`}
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
            <button
              type="button"
              aria-label={`移除 ${item.name}`}
              onClick={() => void remove(item.id)}
              className="shrink-0 rounded p-0.5 hover:bg-panel-soft hover:text-ink"
            >
              <X size={10} />
            </button>
          </span>
        ))}
      </div>

      {items.some((item) => item.status === 'failed') ? (
        <p role="alert" className="mt-1 px-1 text-[12px] leading-4 text-danger">
          {items.find((item) => item.status === 'failed')?.error ?? '有附件导入失败，请移除后再发送'}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="mt-1 px-1 text-[12px] leading-4 text-danger">
          {error}
        </p>
      ) : null}
    </div>
  )
}
