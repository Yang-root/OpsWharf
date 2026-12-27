import { useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, ShieldAlert, ShieldCheck } from 'lucide-react'
import type { AgentTaskScope, ConnectionSummary } from '@shared/api'
import { resolveTargets, selectTarget, targetSelected } from './task-targets'

type Targets = AgentTaskScope['targets']
const button = 'btn btn-secondary h-7 px-2 text-[12px]'

export function TaskScopePicker({
  scope,
  items,
  disabled,
  open,
  changeOpen,
  apply
}: {
  scope: AgentTaskScope
  items: ConnectionSummary[]
  disabled: boolean
  open: boolean
  changeOpen: (value: boolean) => void
  apply: (targets: Targets, moduleAdmin: boolean) => void
}) {
  const id = useId()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const changeOpenRef = useRef(changeOpen)
  changeOpenRef.current = changeOpen
  const [targets, setTargets] = useState<Targets>([])
  const [admin, setAdmin] = useState(false)
  const [query, setQuery] = useState('')
  const [position, setPosition] = useState({ left: 0, top: 0, width: 336 })
  const selected = resolveTargets(scope.targets, items)
  const invalid = selected.some((t) => !t.valid)
  const choices = items.filter((c) =>
    [c.name, c.env, c.type, c.group].join(' ').toLowerCase().includes(query.trim().toLowerCase())
  )
  const pendingInvalid = resolveTargets(targets, items).some((t) => !t.valid)
  const label = (scope.moduleAdmin ? '管理 · ' : '') + (invalid
    ? '任务范围 · 需重选'
    : selected.length
      ? `任务范围 · ${selected.length} 个连接`
      : '未授权连接')
  const TriggerIcon = selected.length && !invalid ? ShieldCheck : ShieldAlert

  function close(restoreFocus = true): void {
    changeOpen(false)
    if (restoreFocus) triggerRef.current?.focus({ preventScroll: true })
  }

  function show(): void {
    setTargets(
      scope.targets.filter((t) => items.some((c) => c.id === t.id && c.updatedAt === t.updatedAt))
    )
    setAdmin(scope.moduleAdmin === true)
    setQuery('')
    changeOpen(true)
  }

  // 浮层渲染到页面顶层，避免被 AI 面板的 overflow 和容器布局裁剪。
  useLayoutEffect(() => {
    if (!open) return
    const trigger = triggerRef.current
    const menu = menuRef.current
    if (!trigger || !menu) return

    const reposition = (): void => {
      const anchor = trigger.getBoundingClientRect()
      const width = Math.min(336, window.innerWidth - 16)
      const height = menu.getBoundingClientRect().height
      const top = anchor.top >= height + 16 ? anchor.top - height - 8 : anchor.bottom + 8
      setPosition({
        left: Math.max(8, Math.min(anchor.left, window.innerWidth - width - 8)),
        top: Math.max(8, Math.min(top, window.innerHeight - height - 8)),
        width
      })
    }
    reposition()
    searchRef.current?.focus({ preventScroll: true })

    const outside = (event: PointerEvent): void => {
      const target = event.target as Node
      if (!menu.contains(target) && !trigger.contains(target)) changeOpenRef.current(false)
    }
    const escape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.isComposing) return
      event.preventDefault()
      event.stopImmediatePropagation()
      changeOpenRef.current(false)
      trigger.focus({ preventScroll: true })
    }
    const focusOutside = (event: FocusEvent): void => {
      const target = event.target as Node
      if (!menu.contains(target) && !trigger.contains(target)) changeOpenRef.current(false)
    }
    const observer = new ResizeObserver(reposition)
    observer.observe(trigger)
    observer.observe(menu)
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
    <span data-task-scope className="inline-flex min-w-0 shrink-0">
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label={`任务范围：${label}`}
        title={
          invalid
            ? '部分连接已失效，请重新选择任务范围'
            : selected.length
              ? selected.map((t) => t.label).join('\n')
              : '选择本次任务可访问的连接'
        }
        className={`inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg border px-2 text-[12px] transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
          open
            ? 'border-brand/40 bg-brand-soft text-brand'
            : invalid
              ? 'border-danger/40 bg-panel text-danger hover:bg-danger-bg/40'
              : 'border-line bg-panel text-muted hover:border-line-strong hover:bg-panel-soft hover:text-ink'
        }`}
        onClick={() => (open ? close() : show())}
      >
        <TriggerIcon size={13} className={selected.length && !invalid ? 'text-brand' : undefined} />
        <span className="max-w-[168px] truncate">{label}</span>
        <ChevronDown size={12} className={`transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && createPortal(
        <div
          ref={menuRef}
          id={id}
          role="dialog"
          aria-label="任务范围"
          tabIndex={-1}
          style={position}
          className="fixed z-[70] flex max-h-[min(430px,calc(100vh-16px))] flex-col gap-1.5 rounded-2xl border border-line bg-panel p-2 text-[12px] shadow-[var(--app-shadow-pop)] focus:outline-none"
        >
          <div className="flex items-start justify-between gap-2 px-1 pb-0.5 pt-0.5">
            <div className="min-w-0">
              <p className="font-medium text-ink">任务范围</p>
              <p className="mt-0.5 text-[11px] leading-4 text-muted">选择本次任务允许访问的连接</p>
            </div>
            {!!targets.length && (
              <button
                type="button"
                className="shrink-0 rounded-md px-1.5 py-1 text-[11px] text-muted transition-colors hover:bg-panel-soft hover:text-danger"
                onClick={() => setTargets([])}
              >
                清空已选
              </button>
            )}
          </div>

          {scope.incident && (
            <p
              title={scope.incident.incidentId}
              className="mx-1 rounded-lg bg-brand-soft/60 px-2 py-1.5 text-[11px] leading-4 text-brand"
            >
              事件 {scope.incident.incidentId.slice(0, 8)} · 版本 {scope.incident.version}
              {scope.incident.topologyId ? ' · 服务拓扑' : ''} · 手动改选将解除关联
            </p>
          )}

          <label className="mx-1 flex items-start gap-2 rounded-lg bg-panel-soft p-2 text-[12px] text-ink">
            <input type="checkbox" aria-label="授权模块管理" checked={admin} onChange={e => setAdmin(e.target.checked)} />
            <span>模块管理<span className="block text-[11px] text-muted">允许管理新连接、导入、本地基础设施和全局配置。已有连接仍须单选或多选，变更逐次审批。</span></span>
          </label>
          <div className="relative mx-1">
            <input
              ref={searchRef}
              aria-label="筛选任务连接"
              className="field h-8 w-full pl-2.5 pr-2.5 text-[12px]"
              placeholder="搜索连接、环境、类型或分组"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>

          <div className="min-h-[36px] max-h-[220px] overflow-y-auto rounded-xl border border-line/70 bg-panel-soft/25 p-1">
            {!choices.length ? (
              <p className="px-2 py-3 text-center text-[11.5px] text-muted">暂无匹配连接</p>
            ) : (
              <div className="space-y-0.5">
                {choices.map((c) => {
                  const checked = targetSelected(targets, c)
                  return (
                    <label
                      key={c.id}
                      className={`flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 transition-colors ${
                        checked ? 'bg-brand-soft/70' : 'hover:bg-panel-soft'
                      }`}
                    >
                      <input
                        type="checkbox"
                        data-target-id={c.id}
                        className="accent-[var(--app-brand)]"
                        checked={checked}
                        onChange={(e) => setTargets(selectTarget(targets, c, e.target.checked))}
                      />
                      <span className="min-w-0 flex-1 break-all text-[12px] text-ink">{c.name}</span>
                      <span
                        className={`shrink-0 text-[11px] ${c.env === 'prod' ? 'text-danger' : 'text-muted'}`}
                      >
                        {c.env} · {c.type}
                      </span>
                    </label>
                  )
                })}
              </div>
            )}
          </div>

          <div className="flex items-center gap-1.5 px-1 pt-0.5">
            <span className="text-[11px] text-muted">已选 {targets.length} 个</span>
            <button type="button" className={button + ' ml-auto'} onClick={() => close()}>
              取消
            </button>
            <button
              type="button"
              className="btn btn-primary h-7 px-2.5 text-[12px]"
              disabled={pendingInvalid}
              onClick={() => apply(targets, admin)}
            >
              应用范围
            </button>
          </div>
        </div>,
        document.body
      )}
    </span>
  )
}