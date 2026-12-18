import { useEffect } from 'react'
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react'
import { useUiStore } from '../../stores/ui.store'
import { ErrorNotice } from './ErrorNotice'

export function Feedback() {
  const confirmation = useUiStore((s) => s.confirmation)
  const toast = useUiStore((s) => s.toast)

  useEffect(() => {
    if (!toast || toast.kind === 'error') return
    const timer = window.setTimeout(() => {
      if (useUiStore.getState().toast?.id === toast.id) useUiStore.setState({ toast: null })
    }, 4000)
    return () => window.clearTimeout(timer)
  }, [toast])

  const Icon = toast?.kind === 'error' ? AlertCircle : toast?.kind === 'info' ? Info : CheckCircle2
  return (
    <>
      {confirmation && (
        <div className="dialog-backdrop" style={{ zIndex: 100 }}>
          <div className="dialog-panel max-w-md" data-confirm-dialog role="alertdialog" aria-modal="true" aria-labelledby="confirmation-title" aria-describedby="confirmation-description">
            <div className="px-6 py-5">
              <h2 id="confirmation-title" className="text-section-title">{confirmation.title}</h2>
              <p id="confirmation-description" className="mt-3 whitespace-pre-line text-[12px] leading-6 text-muted">{confirmation.message}</p>
            </div>
            <div className="flex justify-end gap-2 border-t border-line px-6 py-4">
              <button type="button" data-autofocus data-dialog-close className="btn btn-secondary" onClick={() => confirmation.resolve(false)}>{confirmation.cancelLabel ?? '取消'}</button>
              <button type="button" className={`btn ${confirmation.danger ? 'bg-danger text-white hover:opacity-90' : 'btn-primary'}`} onClick={() => confirmation.resolve(true)}>{confirmation.confirmLabel ?? '确认'}</button>
            </div>
          </div>
        </div>
      )}
      {toast && (
        <div role={toast.kind === 'error' ? 'alert' : 'status'} className={`fixed bottom-10 left-1/2 z-[120] flex max-w-[min(600px,90vw)] -translate-x-1/2 animate-[rise-in_140ms_ease-out] items-start gap-2 rounded-2xl border bg-panel px-4 py-3 text-[12px] shadow-[var(--app-shadow-pop)] ${toast.kind === 'error' ? 'border-danger/35 text-danger' : toast.kind === 'info' ? 'border-line text-ink' : 'border-success/30 text-ink'}`}>
          <Icon size={16} className={`mt-0.5 shrink-0 ${toast.kind === 'success' ? 'text-success' : ''}`} />
          {toast.kind === 'error' ? <ErrorNotice message={toast.message} /> : <span className="min-w-0 break-words leading-5">{toast.message}</span>}
          <button type="button" aria-label="关闭提示" className="icon-btn -mr-1 -mt-1" onClick={() => useUiStore.setState({ toast: null })}><X size={14} /></button>
        </div>
      )}
    </>
  )
}
