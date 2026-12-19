import { useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown, ClipboardCheck, Database, Server, Sparkles } from 'lucide-react'
import type { AiExpertRole } from '@shared/api'

const ROLES = [
  { value: 'general', label: '通用', icon: Sparkles },
  { value: 'dba', label: 'DBA', icon: Database },
  { value: 'host', label: '主机', icon: Server },
  { value: 'inspection', label: '巡检', icon: ClipboardCheck }
] as const

interface ExpertRoleSelectProps {
  value: AiExpertRole
  onChange: (role: AiExpertRole) => void
}

/** 浮层渲染到页面顶层，避免被 AI 面板的 overflow 和容器布局裁剪。 */
export function ExpertRoleSelect({ value, onChange }: ExpertRoleSelectProps) {
  const id = useId()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [highlighted, setHighlighted] = useState(0)
  const [position, setPosition] = useState({ left: 0, top: 0, width: 208 })
  const selected = ROLES.find((role) => role.value === value) ?? ROLES[0]
  const SelectedIcon = selected.icon

  function close(restoreFocus = true): void {
    setOpen(false)
    if (restoreFocus) triggerRef.current?.focus({ preventScroll: true })
  }

  function show(): void {
    setHighlighted(Math.max(0, ROLES.findIndex((role) => role.value === value)))
    setOpen(true)
  }

  function select(index: number): void {
    onChange(ROLES[index].value)
    close()
  }

  useLayoutEffect(() => {
    if (!open) return
    const trigger = triggerRef.current
    const menu = menuRef.current
    if (!trigger || !menu) return

    const reposition = (): void => {
      const anchor = trigger.getBoundingClientRect()
      const width = Math.min(208, window.innerWidth - 16)
      const height = menu.getBoundingClientRect().height
      const top = anchor.top >= height + 16 ? anchor.top - height - 8 : anchor.bottom + 8
      setPosition({
        left: Math.max(8, Math.min(anchor.left, window.innerWidth - width - 8)),
        top: Math.max(8, Math.min(top, window.innerHeight - height - 8)),
        width
      })
    }
    reposition()
    menu.focus({ preventScroll: true })

    const outside = (event: PointerEvent): void => {
      const target = event.target as Node
      if (!menu.contains(target) && !trigger.contains(target)) setOpen(false)
    }
    const escape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.isComposing) return
      event.preventDefault()
      event.stopImmediatePropagation()
      setOpen(false)
      trigger.focus({ preventScroll: true })
    }
    const focusOutside = (event: FocusEvent): void => {
      const target = event.target as Node
      if (!menu.contains(target) && !trigger.contains(target)) setOpen(false)
    }
    const observer = new ResizeObserver(reposition)
    observer.observe(trigger)
    const panel = trigger.closest('.ai-panel')
    if (panel) observer.observe(panel)
    document.addEventListener('pointerdown', outside, true)
    window.addEventListener('keydown', escape, true)
    document.addEventListener('focusin', focusOutside)
    window.addEventListener('resize', reposition)
    window.addEventListener('scroll', reposition, true)
    return () => {
      observer.disconnect()
      document.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('keydown', escape, true)
      document.removeEventListener('focusin', focusOutside)
      window.removeEventListener('resize', reposition)
      window.removeEventListener('scroll', reposition, true)
    }
  }, [open])

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-label={`专家角色：${selected.label}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        title="选择本次排查的侧重点"
        className={`inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg border px-1.5 text-[12px] transition-colors ${open ? 'border-brand/40 bg-brand-soft text-brand' : 'border-line bg-panel text-muted hover:border-line-strong hover:bg-panel-soft hover:text-ink'}`}
        onClick={() => open ? close() : show()}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            show()
          }
        }}
      >
        <SelectedIcon size={13} />
        <span>{selected.label}</span>
        <ChevronDown size={12} className={`transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && createPortal(
        <div
          ref={menuRef}
          id={id}
          role="listbox"
          aria-label="专家角色"
          aria-activedescendant={`${id}-${highlighted}`}
          tabIndex={-1}
          style={position}
          className="fixed z-[70] max-h-[calc(100vh-16px)] overflow-y-auto rounded-2xl border border-line bg-panel p-1.5 text-[12px] shadow-[var(--app-shadow-pop)] focus:outline-none"
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault()
              setHighlighted((current) => (current + (event.key === 'ArrowDown' ? 1 : ROLES.length - 1)) % ROLES.length)
            } else if (event.key === 'Home' || event.key === 'End') {
              event.preventDefault()
              setHighlighted(event.key === 'Home' ? 0 : ROLES.length - 1)
            } else if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              select(highlighted)
            } else if (event.key === 'Tab') {
              event.preventDefault()
              const focusable = [...document.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href], [tabindex]')]
                .filter((node) => node.tabIndex >= 0 && node.getClientRects().length > 0 && !menuRef.current?.contains(node))
              const index = focusable.indexOf(triggerRef.current!)
              const next = (index + (event.shiftKey ? focusable.length - 1 : 1)) % focusable.length
              close(false)
              focusable[next]?.focus({ preventScroll: true })
            }
          }}
        >
          <p className="px-2.5 pb-2 pt-1.5 text-[12px] text-muted">选择排查侧重点</p>
          <div className="space-y-0.5 border-t border-line pt-1.5">
            {ROLES.map((role, index) => {
              const Icon = role.icon
              const checked = role.value === value
              return (
                <button
                  key={role.value}
                  id={`${id}-${index}`}
                  type="button"
                  role="option"
                  aria-selected={checked}
                  tabIndex={-1}
                  onPointerMove={() => setHighlighted(index)}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => select(index)}
                  className={`flex min-h-9 w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[12px] transition-colors ${checked ? 'bg-brand-soft font-medium text-brand' : highlighted === index ? 'bg-panel-soft text-ink' : 'text-ink hover:bg-panel-soft'}`}
                >
                  <Icon size={14} className={checked ? 'text-brand' : 'text-muted'} />
                  <span className="flex-1">{role.label}</span>
                  {checked && <Check size={14} />}
                </button>
              )
            })}
          </div>
        </div>,
        document.body
      )}
    </>
  )
}
