import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { ChevronRight, X } from 'lucide-react'
import { groups, openNavItem, type NavItem } from './navigation'
import { ContinueTasks } from './ContinueTasks'
import { useUiStore } from '../../stores/ui.store'
import { useWorkspaceStore } from '../../stores/workspace.store'

export function GroupedNavigation({ unread }: { unread: number }) {
  const view = useUiStore(s => s.view)
  const destination = useUiStore(s => s.destination)
  const palette = useUiStore(s => s.paletteOpen)
  const hasTabs = useWorkspaceStore(s => s.tabs.length > 0)
  const [opened, setOpened] = useState<number | null>(null)
  const rail = useRef<HTMLDivElement>(null)
  const popup = useRef<HTMLDivElement>(null)
  const current = destination?.section === 'manual' ? view : destination?.section ?? view
  const active = groups.findIndex(group => current === 'workbench'
    ? group.label === (hasTabs ? '终端与数据' : 'AI 工作台')
    : group.items.some(item => item.id === current))
  const group = opened === null ? undefined : groups[opened]

  function close() {
    rail.current?.querySelector<HTMLButtonElement>('[aria-expanded="true"]')?.focus()
    setOpened(null)
  }

  useEffect(() => {
    setOpened(null)
    rail.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' })
  }, [view, destination, palette, active])

  useEffect(() => {
    if (opened === null) return
    popup.current?.querySelector<HTMLButtonElement>('[data-entry]')?.focus()
    function dismiss(e: Event) {
      const el = e.target as Node
      if (!popup.current?.contains(el) && !rail.current?.contains(el)) setOpened(null)
    }
    document.addEventListener('pointerdown', dismiss)
    document.addEventListener('focusin', dismiss)
    return () => {
      document.removeEventListener('pointerdown', dismiss)
      document.removeEventListener('focusin', dismiss)
    }
  }, [opened])

  function go(id: NavItem['id']) {
    close()
    openNavItem(id)
  }
  function keys(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === 'Escape' && opened !== null) {
      e.preventDefault()
      close()
      return
    }
    if (!['ArrowDown','ArrowUp','Home','End'].includes(e.key)) return
    const nodes = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
    const i = nodes.indexOf(e.target as HTMLButtonElement)
    if (i < 0) return
    e.preventDefault()
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? nodes.length - 1 :
      (i + (e.key === 'ArrowDown' ? 1 : -1) + nodes.length) % nodes.length
    nodes[next].focus()
  }

  return <>
    <div ref={rail} onKeyDown={keys} className="flex min-h-0 w-full flex-1 flex-col gap-1 overflow-y-auto px-1.5 py-1 [scrollbar-width:thin]">
      {groups.map(({ label, items, icon: Icon }, i) => {
        const expanded = i === opened
        const single = items.length === 1
        return <button key={label} type="button" data-group={label} aria-label={label}
          title={single && label !== items[0].label ? items[0].label : label}
          aria-current={active === i ? 'page' : undefined}
          aria-expanded={single ? undefined : expanded}
          aria-controls={expanded ? 'ops-navigation-panel' : undefined}
          className={'relative flex shrink-0 flex-col items-center justify-center gap-1 rounded-xl py-2 text-[12px] leading-4 transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand ' +
            (active === i || expanded ? 'bg-brand-soft font-medium text-brand' : 'text-muted hover:bg-panel-soft hover:text-ink')}
          onClick={() => single ? go(items[0].id) : setOpened(expanded ? null : i)}>
          <Icon size={18} strokeWidth={active === i ? 2.1 : 1.7} />
          {label}
          {!single && <ChevronRight size={11} className="absolute right-1 top-2.5 opacity-60"/>}
          {label === '监控与事件' && unread > 0 && <span className="absolute right-0 top-0 rounded-full bg-danger px-1 text-[10px] text-white">
            {unread > 99 ? '99+' : unread}
          </span>}
        </button>
      })}
    </div>
    {group && <div ref={popup} id="ops-navigation-panel" role="region" aria-label={group.label + '导航'}
      onKeyDown={keys} className="fixed left-[88px] top-3 z-50 max-h-[calc(100vh-24px)] w-[292px] overflow-y-auto rounded-2xl border border-line bg-panel p-3 text-ink shadow-[var(--app-shadow-pop)]">
      <div className="mb-2 flex items-center justify-between border-b border-line pb-2 pl-2">
        <h2 className="text-[14px] font-semibold">{group.label}</h2>
        <button aria-label="关闭分组" onClick={close} className="icon-btn h-7 w-7"><X size={15}/></button>
      </div>
      {group.items.map(({id,label,icon:Icon}) => <button key={id} data-entry={id} aria-label={label}
        onClick={() => go(id)}
        className={'flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-[13px] focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-brand ' +
          (current === id ? 'bg-brand-soft font-medium text-brand' : 'hover:bg-panel-soft')}>
        <Icon size={16}/>{label}
        {id === 'alerts' && unread > 0 && <span className="ml-auto text-[12px] text-danger">{unread} 条未读</span>}
      </button>)}
      {group.label === 'AI 工作台' && <ContinueTasks onOpen={close} />}
    </div>}
  </>
}
