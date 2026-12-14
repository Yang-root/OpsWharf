import {
  Bell,
  BookOpen,
  Boxes,
  CalendarClock,
  ClipboardCheck,
  Database,
  HardDrive,
  Layers,
  LayoutGrid,
  Moon,
  TrendingUp,
  PanelTop,
  Plus,
  Rocket,
  Search,
  Server,
  Settings2,
  Sparkles,
  SquareX,
  Stethoscope,
  Sun,
  Terminal,
  type LucideIcon
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useConnectionStore } from '../../stores/connection.store'
import { useLayoutStore } from '../../stores/layout.store'
import { useResolvedTheme, useSettingsStore } from '../../stores/settings.store'
import { useUiStore } from '../../stores/ui.store'
import { useWorkspaceStore } from '../../stores/workspace.store'

const KIND_ICON: Record<string, LucideIcon> = {
  mysql: Database,
  postgres: Database,
  redis: Layers,
  ssh: Server,
  sqlite: HardDrive,
  mongodb: Boxes
}

interface PaletteItem {
  id: string
  group: '连接' | '操作'
  label: string
  hint: string
  icon: ReactNode
  run: () => void
}

export function CommandPalette() {
  const open = useUiStore((s) => s.paletteOpen)
  const closePalette = useUiStore((s) => s.closePalette)
  const setView = useUiStore((s) => s.setView)
  const requestNewConnection = useUiStore((s) => s.requestNewConnection)

  const connections = useConnectionStore((s) => s.items)
  const loadConnections = useConnectionStore((s) => s.load)

  const setAiCollapsed = useLayoutStore((s) => s.setAiCollapsed)
  const toggleTheme = useSettingsStore((s) => s.toggleTheme)
  const resolved = useResolvedTheme()

  const openSqlTab = useWorkspaceStore((s) => s.openSqlTab)
  const openMongoTab = useWorkspaceStore((s) => s.openMongoTab)
  const openRedisTab = useWorkspaceStore((s) => s.openRedisTab)
  const openSshTab = useWorkspaceStore((s) => s.openSshTab)
  const closeTab = useWorkspaceStore((s) => s.closeTab)
  const activeId = useWorkspaceStore((s) => s.activeId)
  const activeTitle = useWorkspaceStore(
    (s) => s.tabs.find((tab) => tab.id === s.activeId)?.title ?? ''
  )

  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const selectedRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return
    setQuery('')
    setIndex(0)
    void loadConnections()
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const timer = window.setTimeout(() => inputRef.current?.focus(), 30)
    return () => {
      window.clearTimeout(timer)
      if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true })
    }
  }, [open, loadConnections])

  const items = useMemo<PaletteItem[]>(() => {
    const connectionItems: PaletteItem[] = connections.map((item) => {
      const Icon = KIND_ICON[item.type] ?? Database
      return {
        id: `conn-${item.id}`,
        group: '连接',
        label: item.name,
        hint:
          item.type === 'sqlite'
            ? `${item.filePath} · SQLITE`
            : `${item.host}:${item.port} · ${item.type.toUpperCase()}`,
        icon: (
          <span className={`conn-icon conn-icon-${item.type}`}>
            <Icon size={13} />
          </span>
        ),
        run: () => {
          if (
            item.type === 'mysql' ||
            item.type === 'postgres' ||
            item.type === 'sqlite'
          ) {
            openSqlTab(item)
          } else if (item.type === 'mongodb') openMongoTab(item)
          else if (item.type === 'redis') openRedisTab(item)
          else openSshTab(item)
          setView('workbench')
          closePalette()
        }
      }
    })

    const actions: PaletteItem[] = [
      {
        id: 'action-new-connection',
        group: '操作',
        label: '新建连接',
        hint: 'MySQL / PostgreSQL / SQLite / MongoDB / Redis / SSH',
        icon: (
          <span className="grid h-7 w-7 place-items-center rounded-lg bg-brand-soft text-brand">
            <Plus size={14} />
          </span>
        ),
        run: () => {
          requestNewConnection()
          closePalette()
        }
      },
      {
        id: 'action-ai',
        group: '操作',
        label: '打开 AI 助手',
        hint: '查询助手 / 排障助手',
        icon: (
          <span className="grid h-7 w-7 place-items-center rounded-lg bg-panel-soft text-ink">
            <Sparkles size={14} />
          </span>
        ),
        run: () => {
          setAiCollapsed(false)
          closePalette()
        }
      },
      {
        id: 'action-dashboard',
        group: '操作',
        label: '打开仪表盘',
        hint: '收藏图表 / 自动刷新',
        icon: (
          <span className="grid h-7 w-7 place-items-center rounded-lg bg-panel-soft text-ink">
            <LayoutGrid size={14} />
          </span>
        ),
        run: () => {
          setView('dashboard')
          closePalette()
        }
      },
      {
        id: 'action-trends',
        group: '操作',
        label: '打开趋势',
        hint: '任务运行 / 告警走势',
        icon: (
          <span className="grid h-7 w-7 place-items-center rounded-lg bg-panel-soft text-ink">
            <TrendingUp size={14} />
          </span>
        ),
        run: () => {
          setView('trends')
          closePalette()
        }
      },
      {
        id: 'action-inspection',
        group: '操作',
        label: '打开巡检中心',
        hint: '只读模板 / 批量报告',
        icon: (
          <span className="grid h-7 w-7 place-items-center rounded-lg bg-panel-soft text-ink">
            <ClipboardCheck size={14} />
          </span>
        ),
        run: () => {
          setView('inspection')
          closePalette()
        }
      },
      {
        id: 'action-runbooks',
        group: '操作',
        label: '打开处理手册',
        hint: '版本化步骤 / 前置条件 / 执行历史',
        icon: (
          <span className="grid h-7 w-7 place-items-center rounded-lg bg-panel-soft text-ink">
            <BookOpen size={14} />
          </span>
        ),
        run: () => {
          setView('runbooks')
          closePalette()
        }
      },
      {
        id: 'action-releases',
        group: '操作',
        label: '打开发布中心',
        hint: '应用发布 / 健康验证 / 回滚',
        icon: (
          <span className="grid h-7 w-7 place-items-center rounded-lg bg-panel-soft text-ink">
            <Rocket size={14} />
          </span>
        ),
        run: () => {
          setView('releases')
          closePalette()
        }
      },
      {
        id: 'action-diagnosis',
        group: '操作',
        label: '打开诊断剧本',
        hint: '主机指标 / 日志 / 数据库联合排查',
        icon: (
          <span className="grid h-7 w-7 place-items-center rounded-lg bg-panel-soft text-ink">
            <Stethoscope size={14} />
          </span>
        ),
        run: () => {
          setView('diagnosis')
          closePalette()
        }
      },
      {
        id: 'action-scheduled',
        group: '操作',
        label: '打开定时任务',
        hint: 'cron / 运行历史 / 失败重试',
        icon: (
          <span className="grid h-7 w-7 place-items-center rounded-lg bg-panel-soft text-ink">
            <CalendarClock size={14} />
          </span>
        ),
        run: () => {
          setView('scheduled')
          closePalette()
        }
      },
      {
        id: 'action-alerts',
        group: '操作',
        label: '打开告警与通知',
        hint: '阈值规则 / 站内通知 / 未读',
        icon: (
          <span className="grid h-7 w-7 place-items-center rounded-lg bg-panel-soft text-ink">
            <Bell size={14} />
          </span>
        ),
        run: () => {
          setView('alerts')
          closePalette()
        }
      },
      {
        id: 'action-theme',
        group: '操作',
        label: resolved === 'dark' ? '切换到浅色主题' : '切换到深色主题',
        hint: '外观',
        icon: (
          <span className="grid h-7 w-7 place-items-center rounded-lg bg-panel-soft text-ink">
            {resolved === 'dark' ? <Sun size={14} /> : <Moon size={14} />}
          </span>
        ),
        run: () => {
          toggleTheme(resolved)
          closePalette()
        }
      },
      {
        id: 'action-settings',
        group: '操作',
        label: '打开设置',
        hint: '外观 / 编辑器 / AI / 安全',
        icon: (
          <span className="grid h-7 w-7 place-items-center rounded-lg bg-panel-soft text-ink">
            <Settings2 size={14} />
          </span>
        ),
        run: () => {
          setView('settings')
          closePalette()
        }
      },
      {
        id: 'action-workbench',
        group: '操作',
        label: '回到工作台',
        hint: '连接与工作区',
        icon: (
          <span className="grid h-7 w-7 place-items-center rounded-lg bg-panel-soft text-ink">
            <PanelTop size={14} />
          </span>
        ),
        run: () => {
          setView('workbench')
          closePalette()
        }
      }
    ]

    if (activeId) {
      actions.push({
        id: 'action-close-tab',
        group: '操作',
        label: `关闭当前标签${activeTitle ? `：${activeTitle}` : ''}`,
        hint: 'SQL 标签关闭后可恢复；运行中的任务会保留',
        icon: (
          <span className="grid h-7 w-7 place-items-center rounded-lg bg-panel-soft text-muted">
            <SquareX size={14} />
          </span>
        ),
        run: () => {
          closeTab(activeId)
          closePalette()
        }
      })
    }

    return [...connectionItems, ...actions]
  }, [
    connections,
    activeId,
    activeTitle,
    resolved,
    closePalette,
    closeTab,
    openMongoTab,
    openRedisTab,
    openSqlTab,
    openSshTab,
    requestNewConnection,
    setAiCollapsed,
    setView,
    toggleTheme
  ])

  const results = useMemo(() => {
    const keyword = query.trim().toLowerCase()
    if (!keyword) return items
    return items.filter(
      (item) =>
        item.label.toLowerCase().includes(keyword) || item.hint.toLowerCase().includes(keyword)
    )
  }, [items, query])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !event.isComposing && event.keyCode !== 229) closePalette()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, closePalette])

  useEffect(() => {
    setIndex(0)
  }, [query])

  const selectedIndex = Math.min(index, Math.max(0, results.length - 1))

  useEffect(() => {
    selectedRef.current?.scrollIntoView({ block: 'nearest' })
  }, [selectedIndex, results])

  if (!open) return null

  return (
    <div
      className="fixed inset-0 z-[60] flex items-start justify-center bg-slate-900/30 px-4 pt-[14vh] backdrop-blur-[2px]"
      onMouseDown={closePalette}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="命令面板"
        className="flex max-h-[72vh] w-[560px] max-w-full flex-col overflow-hidden rounded-2xl border border-line bg-panel shadow-[var(--app-shadow-pop)]"
        onMouseDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === 'Tab') {
            event.preventDefault()
            inputRef.current?.focus()
          }
        }}
      >
        <div className="flex shrink-0 items-center gap-2.5 border-b border-line px-4 transition-colors focus-within:border-brand/40 focus-within:bg-brand-soft/40">
          <Search size={15} className="shrink-0 text-muted" />
          <input
            ref={inputRef}
            role="combobox"
            aria-label="搜索连接或操作"
            aria-autocomplete="list"
            aria-expanded="true"
            aria-controls="command-palette-results"
            aria-activedescendant={results.length > 0 ? `command-option-${selectedIndex}` : undefined}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
              if (event.key === 'ArrowDown') {
                event.preventDefault()
                setIndex((current) => Math.min(current + 1, Math.max(0, results.length - 1)))
              } else if (event.key === 'ArrowUp') {
                event.preventDefault()
                setIndex((current) => Math.max(current - 1, 0))
              } else if (event.key === 'Enter') {
                event.preventDefault()
                results[selectedIndex]?.run()
              } else if (event.key === 'Escape') {
                event.preventDefault()
                event.stopPropagation()
                closePalette()
              }
            }}
            placeholder="搜索连接或执行操作…"
            spellCheck={false}
            className="h-12 min-w-0 flex-1 bg-transparent text-[12px] text-ink placeholder:text-muted/60 focus:outline-none"
          />
          <span className="kbd">ESC</span>
        </div>

        <div id="command-palette-results" role="listbox" aria-label="连接与操作" className="min-h-0 max-h-[380px] overflow-y-auto overscroll-contain p-1.5">
          {results.length === 0 && (
            <div className="px-3 py-10 text-center">
              <p className="text-[12px] text-ink">没有匹配的结果</p>
              <p className="mt-1 text-[12px] text-muted">试试连接名、主机地址或「设置」</p>
            </div>
          )}

          {results.map((item, itemIndex) => {
            const showGroup = itemIndex === 0 || results[itemIndex - 1].group !== item.group
            const active = itemIndex === selectedIndex
            return (
              <div key={item.id} role="presentation">
                {showGroup && (
                  <p className="px-2.5 pb-1 pt-2.5 text-[12px] font-medium tracking-wide text-muted">
                    {item.group}
                  </p>
                )}
                <button
                  ref={active ? selectedRef : undefined}
                  id={`command-option-${itemIndex}`}
                  type="button"
                  role="option"
                  aria-selected={active}
                  tabIndex={-1}
                  onMouseDown={(event) => event.preventDefault()}
                  onMouseEnter={() => setIndex(itemIndex)}
                  onClick={item.run}
                  className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left transition-colors ${
                    active ? 'bg-brand-soft' : 'hover:bg-panel-soft'
                  }`}
                >
                  {item.icon}
                  <span className="min-w-0 flex-1">
                    <span
                      className={`block truncate text-[12px] ${active ? 'text-brand' : 'text-ink'}`}
                    >
                      {item.label}
                    </span>
                    <span className="block truncate text-[12px] text-muted">{item.hint}</span>
                  </span>
                  {active && <span className="kbd shrink-0">↵</span>}
                </button>
              </div>
            )
          })}
        </div>

        <div className="flex shrink-0 items-center gap-3 border-t border-line bg-panel-soft/50 px-4 py-2 text-[12px] text-muted">
          <span className="flex items-center gap-1">
            <span className="kbd">↑</span>
            <span className="kbd">↓</span>
            选择
          </span>
          <span className="flex items-center gap-1">
            <span className="kbd">↵</span>
            打开
          </span>
          <span className="ml-auto flex items-center gap-1">
            <Terminal size={10} />
            {connections.length} 个连接
          </span>
        </div>
      </div>
    </div>
  )
}
