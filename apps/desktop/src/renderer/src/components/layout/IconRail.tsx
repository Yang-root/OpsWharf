import { Command, Moon, Settings2, Sparkles, Sun, Terminal } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { navigation } from './navigation'
import { useAlertsStore } from '../../stores/alerts.store'
import { useLayoutStore } from '../../stores/layout.store'
import { useResolvedTheme, useSettingsStore } from '../../stores/settings.store'
import { useUiStore } from '../../stores/ui.store'

export function IconRail() {
  const view = useUiStore((s) => s.view)
  const setView = useUiStore((s) => s.setView)
  const openPalette = useUiStore((s) => s.openPalette)
  const aiCollapsed = useLayoutStore((s) => s.aiCollapsed)
  const toggleAi = useLayoutStore((s) => s.toggleAi)
  const toggleTheme = useSettingsStore((s) => s.toggleTheme)
  const resolved = useResolvedTheme()
  const unreadAlerts = useAlertsStore((s) => s.unreadCount)

  const rail = useRef<HTMLDivElement>(null)
  useEffect(() => {
    rail.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' })
  }, [view])

  const navClass = (active: boolean): string =>
    `icon-btn relative h-9 w-9 rounded-[10px] ${
      active ? 'bg-brand-soft text-brand hover:bg-brand-soft hover:text-brand' : ''
    }`

  function renderIndicator(active: boolean) {
    if (!active) return null
    return <span className="absolute -left-2 top-1/2 h-5 w-[2px] -translate-y-1/2 rounded-r bg-brand" />
  }

  return (
    <nav className="flex w-[52px] shrink-0 flex-col items-center border-r border-line bg-panel pb-2 pt-3">
      <button
        type="button"
        onClick={() => setView('workbench')}
        data-tooltip="OpsWharf"
        aria-label="OpsWharf 工作台"
        className="mb-3 grid h-8 w-8 place-items-center rounded-[10px] bg-brand text-brand-ink shadow-sm transition-transform hover:scale-105"
      >
        <Terminal size={16} strokeWidth={2.2} />
      </button>

      <div ref={rail} className="flex min-h-0 w-full flex-1 flex-col items-center gap-1 overflow-y-auto py-1 [scrollbar-width:thin]">
        {navigation.map(([id, label, Icon]) => {
          const count = id === 'alerts' ? unreadAlerts : 0
          const title = count ? `${label} · ${count} 条未读` : label
          return (
            <button key={id} type="button" title={title} aria-label={label}
              aria-current={view === id ? 'page' : undefined}
              onClick={() => setView(id)} className={navClass(view === id) + ' shrink-0'}>
              {renderIndicator(view === id)}
              <Icon size={17} />
              {count > 0 && <span className="absolute right-0 top-0 rounded-full bg-danger px-1 text-[12px] leading-4 text-white">
                {count > 99 ? '99+' : count}
              </span>}
            </button>
          )
        })}
      </div>
      <div className="flex shrink-0 flex-col items-center gap-1">
        <div className="my-2 h-px w-6 bg-line" role="separator" />
        <button
          type="button"
          onClick={toggleAi}
          data-tooltip={aiCollapsed ? '打开 AI 助手' : '收起 AI 助手'}
          aria-label="AI 助手"
          aria-pressed={!aiCollapsed}
          className={`icon-btn relative h-9 w-9 rounded-[10px] ${!aiCollapsed ? "border border-brand/40 text-brand" : ""}`}
        >

          <Sparkles size={17} />
        </button>
        <button
          type="button"
          onClick={() => setView('settings')}
          data-tooltip="设置"
          aria-label="设置"
          className={navClass(view === 'settings')}
        >
          {renderIndicator(view === 'settings')}
          <Settings2 size={17} />
        </button>
      </div>

      <div className="mt-auto flex flex-col items-center gap-1">
        <button
          type="button"
          onClick={() => openPalette()}
          data-tooltip="命令面板 · Ctrl K"
          aria-label="命令面板"
          className="icon-btn h-9 w-9"
        >
          <Command size={16} />
        </button>
        <button
          type="button"
          onClick={() => toggleTheme(resolved)}
          data-tooltip={resolved === 'dark' ? '切换到浅色' : '切换到深色'}
          aria-label="切换主题"
          className="icon-btn h-9 w-9"
        >
          {resolved === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
        </button>
      </div>
    </nav>
  )
}
