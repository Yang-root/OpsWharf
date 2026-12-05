import { createPortal } from 'react-dom'
import { Copy, X } from 'lucide-react'
import { notify } from '../../lib/feedback'

export function CellValueDialog({ value, label, onClose }: { value: string | number | boolean | null; label: string; onClose: () => void }) {
  const raw = value === null ? 'NULL' : String(value)
  let formatted = raw
  try { if (typeof value === 'string') formatted = JSON.stringify(JSON.parse(value), null, 2) } catch { /* 普通文本保留原样。 */ }
  return createPortal(
    <div className="dialog-backdrop" onMouseDown={onClose}>
      <div className="dialog-panel max-w-3xl" onMouseDown={(event) => event.stopPropagation()}>
        <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-4"><h2 className="min-w-0 truncate text-[14px] font-semibold">{label} · 完整值</h2><button type="button" className="icon-btn" aria-label="关闭完整值" data-dialog-close onClick={onClose}><X size={16} /></button></div>
        <pre className="max-h-[60vh] overflow-auto whitespace-pre-wrap break-words p-5 font-mono text-[12px] leading-6">{value === '' ? '（空字符串）' : formatted}</pre>
        <div className="flex justify-end border-t border-line px-5 py-3"><button type="button" className="btn btn-secondary" onClick={() => { void navigator.clipboard.writeText(raw).then(() => notify('已复制原始值')).catch(() => notify('复制失败，请选中文本手动复制', 'error')) }}><Copy size={14} />复制原始值</button></div>
      </div>
    </div>
  , document.body)
}
