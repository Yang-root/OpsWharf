import { useEffect, useRef, useState, type ReactNode } from 'react'

export function ActionMenu({ label, icon, children, disabled = false }: { label: string; icon: ReactNode; children: ReactNode; disabled?: boolean }) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open) return
    const mouse = (event: MouseEvent): void => { if (!root.current?.contains(event.target as Node)) setOpen(false) }
    const key = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.isComposing) return
      event.preventDefault(); event.stopImmediatePropagation(); setOpen(false); trigger.current?.focus()
    }
    document.addEventListener('mousedown', mouse)
    document.addEventListener('keydown', key, true)
    return () => { document.removeEventListener('mousedown', mouse); document.removeEventListener('keydown', key, true) }
  }, [open])
  return (
    <div ref={root} className="relative shrink-0">
      <button ref={trigger} type="button" disabled={disabled} aria-label={label} aria-expanded={open} className={`btn btn-ghost ${open ? 'bg-panel-soft text-ink' : ''}`} onClick={() => setOpen(!open)}>{icon}<span>{label}</span></button>
      {open && <div className="action-menu absolute right-0 top-full z-40 mt-1 w-64 max-w-[85vw] rounded-2xl border border-line bg-panel p-1.5 shadow-[var(--app-shadow-pop)]" onClick={(event) => { if ((event.target as HTMLElement).closest('button')) setOpen(false) }}>{children}</div>}
    </div>
  )
}
