import appIcon from '../../../../../resources/icons/opswharf.svg'
import { useEffect, useRef, type KeyboardEvent } from 'react'
import { Button as AriaButton } from 'react-aria-components'
import {
  Command,
  List,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Settings2,
  Sparkles,
  Sun
} from 'lucide-react'
import { ContinueTasks } from './ContinueTasks'
import { groups, navigation, openNavItem, type NavItem } from './navigation'
import { Tooltip, TooltipTrigger } from '../ui/Tooltip'
import { useAlertsStore } from '../../stores/alerts.store'
import { useLayoutStore } from '../../stores/layout.store'
import { useResolvedTheme } from '../../stores/settings.store'
import { useUiStore } from '../../stores/ui.store'
import { useWorkspaceStore } from '../../stores/workspace.store'
import { applyThemeWithTransition } from '../../lib/theme-transition'
import { cx } from '../../lib/cx'

function toggleThemeFromEvent(
  event: { clientX: number; clientY: number; currentTarget: Element },
  resolved: 'light' | 'dark'
): void {
  const origin =
    event.clientX === 0 && event.clientY === 0 ? null : { x: event.clientX, y: event.clientY }
  void applyThemeWithTransition(resolved === 'dark' ? 'light' : 'dark', {
    origin,
    element: event.currentTarget as HTMLElement
  })
}

function SidebarRow({
  item,
  active,
  badge,
  onNavigate
}: {
  item: NavItem
  active: boolean
  badge?: string | number
  onNavigate?: () => void
}) {
  const Icon = item.icon
  return (
    <button
      type="button"
      aria-label={item.label}
      aria-current={active ? 'page' : undefined}
      onClick={() => {
        openNavItem(item.id)
        onNavigate?.()
      }}
      className={cx('nav-item', active && 'is-active')}
    >
      <Icon size={17} strokeWidth={active ? 2 : 1.75} className="shrink-0" aria-hidden />
      <span className={cx('min-w-0 flex-1 truncate', active && 'font-medium')}>{item.label}</span>
      {badge ? (
        <span
          className={cx(
            'shrink-0 rounded-md px-1.5 py-px text-[11px] font-medium leading-4 tabular-nums',
            active ? 'bg-[var(--app-brand)] text-[var(--app-brand-ink)]' : 'bg-panel-soft text-muted'
          )}
        >
          {badge}
        </span>
      ) : null}
    </button>
  )
}

/**
 * 左侧导航栏（BoardUI 浮动圆角侧栏）：
 * - 展开态：品牌头 + 快速搜索 + 分组导航（内联展开）+ 底部 AI / 设置 / 外观卡片
 * - 收起态：64px 图标栏，悬停/聚焦显示 React Aria Tooltip
 */
export function IconRail() {
  const view = useUiStore((s) => s.view)
  const destination = useUiStore((s) => s.destination)
  const setView = useUiStore((s) => s.setView)
  const openPalette = useUiStore((s) => s.openPalette)
  const classic = useLayoutStore((s) => s.classicNav)
  const toggleNavigation = useLayoutStore((s) => s.toggleNavigation)
  const aiCollapsed = useLayoutStore((s) => s.aiCollapsed)
  const toggleAi = useLayoutStore((s) => s.toggleAi)
  const resolved = useResolvedTheme()
  const unreadAlerts = useAlertsStore((s) => s.unreadCount)
  const hasTabs = useWorkspaceStore((s) => s.tabs.length > 0)
  const railRef = useRef<HTMLDivElement>(null)

  function goWorkbenchHome(): void {
    useLayoutStore.getState().setExplorerHidden(false)
    setView('workbench')
  }

  const current =
    destination?.section === 'manual' || destination?.section === 'prefill'
      ? view
      : destination?.section ?? view
  const activeGroupLabel =
    current === 'workbench'
      ? 'AI 工作台'
      : groups.find((group) => group.items.some((item) => item.id === current))?.label ?? ''

  useEffect(() => {
    railRef.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' })
  }, [view, classic, current, activeGroupLabel])

  function navigateKeys(event: KeyboardEvent<HTMLElement>) {
    if (event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey) return
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
    const index = buttons.indexOf(event.target as HTMLButtonElement)
    if (index < 0) return
    let next: HTMLButtonElement | undefined
    switch (event.key) {
      case 'ArrowUp': next = buttons[(index + buttons.length - 1) % buttons.length]; break
      case 'ArrowDown': next = buttons[(index + 1) % buttons.length]; break
      case 'Home': next = buttons[0]; break
      case 'End': next = buttons[buttons.length - 1]; break
      case 'Escape': next = buttons.find(b => b.getAttribute('aria-current') === 'page') ?? buttons[0]; break
      default: return
    }
    event.preventDefault()
    next.focus()
  }

  const isActive = (item: NavItem, groupLabel: string): boolean => {
    if (item.id === 'workbench') return current === 'workbench' && groupLabel === activeGroupLabel
    return item.id === current
  }

  // ---------- 收起态：图标栏 ----------
  if (classic) {
    return (
      <aside
        aria-label="主导航" data-view={view} onKeyDown={navigateKeys}
        className="relative flex h-full w-[64px] shrink-0 flex-col items-center rounded-[20px] border border-white/70 bg-panel py-2.5 shadow-[var(--app-shadow-sidebar)] transition-[width] duration-300 ease-in-out dark:border-line"
      >
        <TooltipTrigger>
          <AriaButton
            aria-label="OpsWharf 工作台"
            onClick={goWorkbenchHome}
            className="mb-1 grid h-10 w-10 shrink-0 place-items-center rounded-2xl outline-none transition-all duration-200 hover:-translate-y-px hover:shadow-[var(--app-shadow-card)] focus-visible:ring-2 focus-visible:ring-brand/60"
          >
            <img src={appIcon} width={30} height={30} alt="" draggable={false} />
          </AriaButton>
          <Tooltip placement="right">工作台</Tooltip>
        </TooltipTrigger>

        <span className="mb-1.5 h-px w-7 shrink-0 bg-line" aria-hidden />

        <div
          ref={railRef}
          className="flex min-h-0 w-full flex-1 flex-col items-center gap-1 overflow-y-auto px-2 py-1 [scrollbar-width:none]"
        >
          {navigation.map(([id, label, Icon]) => {
            const count = id === 'alerts' ? unreadAlerts : 0
            const active = view === id
            return (
              <TooltipTrigger key={id}>
                <AriaButton
                  aria-label={label} aria-description={count ? count + ' 条未读' : undefined}
                  aria-current={active ? 'page' : undefined}
                  onClick={() => (id === 'workbench' ? openNavItem('workbench') : setView(id))}
                  className={cx(
                    'relative grid h-[38px] w-[38px] shrink-0 place-items-center rounded-xl outline-none transition-all duration-200 focus-visible:ring-2 focus-visible:ring-brand/60',
                    active
                      ? 'nav-tile-active'
                      : 'text-muted hover:-translate-y-px hover:bg-panel-soft hover:text-ink'
                  )}
                >
                  <Icon size={17.5} strokeWidth={active ? 2 : 1.75} />
                  {count > 0 && (
                    <span className="absolute -right-0.5 -top-0.5 grid min-w-4 place-items-center rounded-full bg-danger px-1 text-[10px] font-semibold leading-4 text-white ring-2 ring-panel">
                      {count > 99 ? '99+' : count}
                    </span>
                  )}
                </AriaButton>
                <Tooltip placement="right">{label}</Tooltip>
              </TooltipTrigger>
            )
          })}
        </div>

        <span className="my-1.5 h-px w-7 shrink-0 bg-line" aria-hidden />

        <div className="flex shrink-0 flex-col items-center gap-1">
          <TooltipTrigger>
            <AriaButton
              aria-label="打开命令面板"
              onClick={openPalette}
              className="grid h-[38px] w-[38px] place-items-center rounded-xl text-muted outline-none transition-all duration-200 hover:-translate-y-px hover:bg-panel-soft hover:text-ink focus-visible:ring-2 focus-visible:ring-brand/60"
            >
              <Command size={16} />
            </AriaButton>
            <Tooltip placement="right">命令面板 · Ctrl K</Tooltip>
          </TooltipTrigger>
          <TooltipTrigger>
            <AriaButton
              aria-label={aiCollapsed ? '打开 AI 助手' : '收起 AI 助手'}
              aria-pressed={!aiCollapsed}
              onClick={toggleAi}
              className={cx(
                'grid h-[38px] w-[38px] place-items-center rounded-xl outline-none transition-all duration-200 focus-visible:ring-2 focus-visible:ring-brand/60',
                aiCollapsed
                  ? 'text-muted hover:-translate-y-px hover:bg-panel-soft hover:text-ink'
                  : 'brand-tile'
              )}
            >
              <Sparkles size={16} />
            </AriaButton>
            <Tooltip placement="right">{aiCollapsed ? '打开 AI 助手' : '收起 AI 助手'}</Tooltip>
          </TooltipTrigger>
          <TooltipTrigger>
            <AriaButton
              aria-label="设置"
              onClick={() => setView('settings')}
              className={cx(
                'grid h-[38px] w-[38px] place-items-center rounded-xl outline-none transition-all duration-200 focus-visible:ring-2 focus-visible:ring-brand/60',
                view === 'settings'
                  ? 'brand-tile'
                  : 'text-muted hover:-translate-y-px hover:bg-panel-soft hover:text-ink'
              )}
            >
              <Settings2 size={16} />
            </AriaButton>
            <Tooltip placement="right">设置</Tooltip>
          </TooltipTrigger>
          <TooltipTrigger>
            <AriaButton
              aria-label={resolved === 'dark' ? '切换到浅色' : '切换到深色'}
              onClick={(event) => toggleThemeFromEvent(event, resolved)}
              className="grid h-[38px] w-[38px] place-items-center rounded-xl text-muted outline-none transition-all duration-200 hover:-translate-y-px hover:bg-panel-soft hover:text-ink focus-visible:ring-2 focus-visible:ring-brand/60"
            >
              {resolved === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
            </AriaButton>
            <Tooltip placement="right">{resolved === 'dark' ? '切换到浅色' : '切换到深色'}</Tooltip>
          </TooltipTrigger>
          <TooltipTrigger>
            <AriaButton
              aria-label="展开侧栏"
              aria-expanded={false}
              onClick={toggleNavigation}
              className="grid h-[38px] w-[38px] place-items-center rounded-xl text-muted outline-none transition-all duration-200 hover:-translate-y-px hover:bg-panel-soft hover:text-ink focus-visible:ring-2 focus-visible:ring-brand/60"
            >
              <PanelLeftOpen size={16} />
            </AriaButton>
            <Tooltip placement="right">展开侧栏</Tooltip>
          </TooltipTrigger>
        </div>
      </aside>
    )
  }

  // ---------- 展开态：BoardUI 浮动侧栏 ----------
  return (
    <aside
      aria-label="主导航" data-view={view} onKeyDown={navigateKeys}
      className="flex h-full w-[200px] shrink-0 flex-col overflow-hidden rounded-[20px] border border-white/70 bg-panel p-1.5 shadow-[var(--app-shadow-sidebar)] transition-[width] duration-300 ease-in-out dark:border-line"
    >
      {/* 品牌头（固定，不随导航滚动） */}
      <div className="shrink-0 px-1.5 pt-1.5">
        <div className="flex items-center justify-between gap-1 px-1.5 pb-3 pt-1">
          <button
            type="button"
            onClick={goWorkbenchHome}
            className="flex min-w-0 items-center gap-2.5 rounded-xl px-0.5 py-0.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-brand/60"
          >
            <img src={appIcon} width={30} height={30} alt="" draggable={false} className="shrink-0" />
            <span className="min-w-0">
              <span className="block truncate text-[15px] font-semibold leading-5 tracking-[-0.015em] text-ink">
                OpsWharf
              </span>
              <span className="block truncate text-[11px] leading-4 text-muted">AI 运维工作台</span>
            </span>
          </button>
          <TooltipTrigger>
            <AriaButton
              aria-label="收起侧栏"
              aria-expanded
              onClick={toggleNavigation}
              className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-muted outline-none transition-colors hover:bg-panel-soft hover:text-ink focus-visible:ring-2 focus-visible:ring-brand/60"
            >
              <PanelLeftClose size={16} />
            </AriaButton>
            <Tooltip placement="bottom">收起侧栏</Tooltip>
          </TooltipTrigger>
        </div>

        {/* 快速搜索（行内搜索样式，点击打开命令面板） */}
        <button
          type="button"
          onClick={openPalette}
          aria-label="快速搜索"
          className="flex h-9 w-full items-center gap-2 rounded-xl bg-panel-soft px-3 text-[13px] text-muted shadow-[inset_0_0_0_1px_var(--app-line)] transition-colors duration-150 hover:bg-[var(--app-brand-soft)] hover:text-ink"
        >
          <Search size={15} className="shrink-0" aria-hidden />
          <span className="min-w-0 flex-1 truncate text-left">快速搜索</span>
          <span className="kbd shrink-0">Ctrl K</span>
        </button>
      </div>

      {/* 分组导航（独立滚动区） */}
      <div
        ref={railRef}
        className="min-h-0 flex-1 overflow-y-auto px-1 pt-4 [scrollbar-width:none]"
      >
        <nav aria-label="功能导航" className="flex flex-col gap-4 pb-2">
          {groups.map((group) => {
            const single =
              group.items.length === 1 && group.items[0].label === group.label
            if (single) {
              const item = group.items[0]
              const badge =
                item.id === 'alerts' && unreadAlerts > 0
                  ? unreadAlerts > 99
                    ? '99+'
                    : unreadAlerts
                  : undefined
              return (
                <SidebarRow
                  key={group.label}
                  item={item}
                  active={isActive(item, group.label)}
                  badge={badge}
                />
              )
            }
            return (
              <section key={group.label} aria-label={group.label} className="flex flex-col gap-0.5">
                <p className="px-2 pb-1.5 text-[11px] font-semibold tracking-[0.05em] text-muted/70">
                  {group.label}
                </p>
                {group.items.map((item) => {
                  const badge =
                    item.id === 'alerts' && unreadAlerts > 0
                      ? unreadAlerts > 99
                        ? '99+'
                        : unreadAlerts
                      : undefined
                  return (
                    <SidebarRow
                      key={`${group.label}-${item.id}`}
                      item={item}
                      active={isActive(item, group.label)}
                      badge={badge}
                    />
                  )
                })}
                {group.label === 'AI 工作台' && (hasTabs || view !== 'workbench') && <ContinueTasks />}
              </section>
            )
          })}
        </nav>
      </div>

      {/* 底部操作区 */}
      <div className="flex shrink-0 flex-col gap-0.5 px-1 pb-1 pt-2">
        <button
          type="button"
          onClick={toggleAi}
          aria-pressed={!aiCollapsed}
          aria-label={aiCollapsed ? '打开 AI 助手' : '收起 AI 助手'}
          className="nav-item"
        >
          <Sparkles size={17} strokeWidth={1.75} className="shrink-0" aria-hidden />
          <span className="min-w-0 flex-1 truncate">AI 助手</span>
          <span
            className={cx(
              'h-1.5 w-1.5 shrink-0 rounded-full transition-colors',
              aiCollapsed ? 'bg-line-strong' : 'bg-brand'
            )}
          />
        </button>
        <button
          type="button"
          onClick={() => setView('settings')}
          aria-label="设置"
          aria-current={view === 'settings' ? 'page' : undefined}
          className={cx('nav-item', view === 'settings' && 'is-active')}
        >
          <Settings2 size={17} strokeWidth={view === 'settings' ? 2 : 1.75} className="shrink-0" aria-hidden />
          <span className={cx('min-w-0 flex-1 truncate', view === 'settings' && 'font-medium')}>设置</span>
        </button>

        {/* 底部外观卡片（BoardUI team-card 风格） */}
        <div className="mt-1 rounded-2xl bg-panel-soft p-1">
          <button
            type="button"
            onClick={(event) => toggleThemeFromEvent(event, resolved)}
            aria-label={resolved === 'dark' ? '切换到浅色模式' : '切换到深色模式'}
            className="flex w-full items-center gap-2 rounded-xl px-2 py-1.5 text-left text-[12px] text-muted transition-colors duration-150 hover:bg-panel hover:text-ink"
          >
            {resolved === 'dark' ? (
              <Moon size={15} className="shrink-0" aria-hidden />
            ) : (
              <Sun size={15} className="shrink-0" aria-hidden />
            )}
            <span className="min-w-0 flex-1 truncate">
              {resolved === 'dark' ? '深色模式' : '浅色模式'}
            </span>
            <span className="shrink-0 rounded-md bg-panel px-1.5 py-px text-[11px] font-medium text-muted">
              切换
            </span>
          </button>
        </div>
        <p className="flex items-center gap-1.5 px-2 pb-1 pt-2 text-[11px] text-muted/80">
          <List size={11} aria-hidden />
          本地直连 · AI 运维工作台
        </p>
      </div>
    </aside>
  )
}
