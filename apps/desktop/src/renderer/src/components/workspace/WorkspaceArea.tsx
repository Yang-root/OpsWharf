import appIcon from '../../../../../resources/icons/opswharf.svg'
import { ContinueTasks } from '../layout/ContinueTasks'
import {
  Boxes,
  Command,
  Database,
  Download,
  Layers,
  RotateCcw,
  Loader2,
  Plus,
  Server,
  Settings2,
  Sparkles,
  X
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { notify } from '../../lib/feedback'
import { useConnectionStore } from '../../stores/connection.store'
import { useLayoutStore } from '../../stores/layout.store'
import { useUiStore } from '../../stores/ui.store'
import { useWorkspaceStore, type SqlTab } from '../../stores/workspace.store'
import { MongoWorkspace } from './MongoWorkspace'
import { RedisWorkspace } from './RedisWorkspace'
import { SqlWorkspace } from './SqlWorkspace'
import { SshWorkspace } from './SshWorkspace'

function WelcomeHome() {
  const visible = useUiStore(s => s.view === 'workbench')
  const items = useConnectionStore((s) => s.items)
  const openSqlTab = useWorkspaceStore((s) => s.openSqlTab)
  const openRedisTab = useWorkspaceStore((s) => s.openRedisTab)
  const openSshTab = useWorkspaceStore((s) => s.openSshTab)
  const openMongoTab = useWorkspaceStore((s) => s.openMongoTab)
  const requestNewConnection = useUiStore((s) => s.requestNewConnection)
  const openPalette = useUiStore((s) => s.openPalette)
  const setView = useUiStore((s) => s.setView)
  const setAiCollapsed = useLayoutStore((s) => s.setAiCollapsed)

  const recent = items.slice(0, 4)

  const actions = [
    {
      label: '新建连接',
      hint: '数据库、Redis 或 SSH 主机',
      icon: Plus,
      run: requestNewConnection
    },
    {
      label: '命令面板',
      hint: 'Ctrl K 快速跳转',
      icon: Command,
      run: openPalette
    },
    {
      label: 'AI 助手',
      hint: 'Copilot / Agent',
      icon: Sparkles,
      run: () => setAiCollapsed(false)
    },
    {
      label: '设置',
      hint: '外观、编辑器与安全',
      icon: Settings2,
      run: () => setView('settings')
    }
  ]

  return (
    <div className="flex h-full justify-center overflow-y-auto p-6">
      <div className="my-auto w-full max-w-[560px]">
        <div className="text-center">
          {visible && <img src={appIcon} alt="" width={56} height={56} draggable={false} className="mx-auto mb-4" />}
          <h1 className="text-[18px] font-semibold tracking-tight text-ink">OpsWharf</h1>
          <p className="mx-auto mt-1.5 max-w-sm text-[12px] leading-5 text-muted">
            本地直连的 AI 运维工作台
          </p>
        </div>

        <div className="mt-7 grid grid-cols-2 gap-2.5">
          {actions.map((action) => {
            const Icon = action.icon
            return (
              <button
                key={action.label}
                type="button"
                onClick={action.run}
                className="group flex items-start gap-3 rounded-xl border border-line bg-panel p-3.5 text-left shadow-[var(--app-shadow-card)] transition-all hover:-translate-y-px hover:border-brand/40 hover:shadow-md"
              >
                <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-brand-soft text-brand">
                  <Icon size={15} />
                </span>
                <span className="min-w-0">
                  <span className="block text-[12px] font-medium text-ink">{action.label}</span>
                  <span className="mt-0.5 block truncate text-[12px] text-muted">{action.hint}</span>
                </span>
              </button>
            )
          })}
        </div>

        {visible && <ContinueTasks hideEmpty />}
        {recent.length > 0 && (
          <div className="mt-8">
            <p className="mb-2 text-[12px] font-medium tracking-wide text-muted">快速连接</p>
            <div className="flex flex-wrap gap-2">
              {recent.map((item) => {
                const Icon =
                  item.type === 'mongodb'
                    ? Boxes
                    : item.type === 'mysql' ||
                        item.type === 'postgres' ||
                        item.type === 'sqlite'
                      ? Database
                      : item.type === 'redis'
                        ? Layers
                        : Server
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setView('workbench')
                      if (
                        item.type === 'mysql' ||
                        item.type === 'postgres' ||
                        item.type === 'sqlite'
                      ) {
                        openSqlTab(item)
                      } else if (item.type === 'mongodb') openMongoTab(item)
                      else if (item.type === 'redis') openRedisTab(item)
                      else openSshTab(item)
                    }}
                    className="flex items-center gap-2 rounded-lg border border-line bg-panel py-1.5 pl-1.5 pr-2.5 text-[12px] text-muted transition-colors hover:border-brand/40 hover:text-ink"
                  >
                    <span className={`conn-icon conn-icon-${item.type} h-6 w-6`}>
                      <Icon size={12} />
                    </span>
                    <span className="max-w-40 truncate">{item.name}</span>
                  </button>
                )
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

export function WorkspaceArea() {
  const tabs = useWorkspaceStore((s) => s.tabs)
  const activeId = useWorkspaceStore((s) => s.activeId)
  const setActive = useWorkspaceStore((s) => s.setActive)
  const closeTab = useWorkspaceStore((s) => s.closeTab)
  const closedSqlTabs = useWorkspaceStore((s) => s.closedSqlTabs)
  const restoreClosedTab = useWorkspaceStore((s) => s.restoreClosedTab)
  const view = useUiStore((s) => s.view)
  const renameTab = useWorkspaceStore((s) => s.renameTab)
  const setAiCollapsed = useLayoutStore((s) => s.setAiCollapsed)

  const [editingId, setEditingId] = useState<string | null>(null)
  const [draftTitle, setDraftTitle] = useState('')
  const setNotice = (message: string | null, kind: 'success' | 'error' = 'success'): void => { if (message) notify(message, kind) }
  const tabListRef = useRef<HTMLDivElement>(null)
  const [visited, setVisited] = useState<Set<string>>(() => new Set(activeId ? [activeId] : []))

  useEffect(() => { if (activeId) setVisited((previous) => previous.has(activeId) ? previous : new Set([...previous, activeId])) }, [activeId])
  useEffect(() => {
    const key = (event: KeyboardEvent): void => {
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 't' && !document.querySelector('[aria-modal="true"]')) {
        event.preventDefault(); restoreClosedTab()
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [restoreClosedTab])

  useEffect(() => {
    const node = tabListRef.current
    if (!node) return
    const reveal = (): void => { const selected = node.querySelector('[aria-selected="true"]'); selected?.parentElement?.scrollIntoView({ block: 'nearest', inline: 'nearest' }) }
    reveal()
    const observer = new ResizeObserver(reveal)
    observer.observe(node)
    return () => observer.disconnect()
  }, [activeId, tabs.length])

  const exportable = tabs.filter(
    (tab): tab is SqlTab => tab.kind === 'sql' && tab.result !== null
  )

  function beginRename(id: string, title: string): void {
    setEditingId(id)
    setDraftTitle(title)
  }

  function commitRename(): void {
    if (editingId) renameTab(editingId, draftTitle)
    setEditingId(null)
  }

  async function handleExportAll(): Promise<void> {
    if (exportable.length === 0) return
    setNotice(null)
    try {
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')
      const result = await window.api.query.exportAll({
        defaultName: `sql-results-${stamp}.json`,
        datasets: exportable.map((tab) => ({
          name: tab.title,
          columns: tab.result?.columns ?? [],
          rows: tab.result?.rows ?? []
        }))
      })
      setNotice(result.saved ? `已导出全部结果：${result.path}` : null)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '导出失败', 'error')
    }
  }

  if (tabs.length === 0) {
    return <div className="relative h-full">{closedSqlTabs.length > 0 && <button type="button" onClick={restoreClosedTab} className="btn btn-secondary absolute right-4 top-4"><RotateCcw size={14} />恢复标签</button>}<WelcomeHome /></div>
  }

  return (
    <div className="relative flex h-full flex-col">
      <div className="flex h-10 shrink-0 items-stretch border-b border-line bg-canvas px-2">
        <div ref={tabListRef} role="tablist" aria-label="工作区标签" className="scrollbar-none flex min-w-0 flex-1 items-center gap-1 overflow-x-auto py-1">
          {tabs.map((tab, tabIndex) => {
            const isActive = tab.id === activeId
            const Icon =
              tab.kind === 'mongo'
                ? Boxes
                : tab.kind === 'redis'
                  ? Layers
                  : tab.kind === 'ssh'
                    ? Server
                    : Database
            return (
              <div
                key={tab.id}
                role="presentation"
                className={`group relative flex h-8 shrink-0 items-center rounded-lg border transition-colors ${
                  isActive
                    ? 'border-line bg-panel text-ink shadow-[var(--app-shadow-card)]'
                    : 'border-transparent text-muted hover:bg-panel/70 hover:text-ink'
                }`}
              >
                {isActive && (
                  <span className="absolute inset-x-2.5 bottom-0 h-[2px] rounded-full bg-brand" />
                )}
                {editingId === tab.id && tab.kind === 'sql' ? (
                  <input
                    value={draftTitle}
                    onChange={(event) => setDraftTitle(event.target.value)}
                    onBlur={commitRename}
                    onKeyDown={(event) => {
                      if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
                      if (event.key === 'Enter') commitRename()
                      if (event.key === 'Escape') {
                        event.stopPropagation()
                        setEditingId(null)
                      }
                    }}
                    autoFocus
                    spellCheck={false}
                    className="mx-1 h-6 w-28 rounded border border-brand/40 bg-panel px-1.5 text-[12px] text-ink focus:outline-none"
                  />
                ) : (
                  <button
                    type="button"
                    role="tab"
                    aria-label={tab.title}
                    id={`workspace-tab-${tab.id}`}
                    aria-selected={isActive}
                    aria-controls={`workspace-panel-${tab.id}`}
                    tabIndex={isActive ? 0 : -1}
                    onClick={() => setActive(tab.id)}
                    onKeyDown={(event) => {
                      if (event.nativeEvent.isComposing) return
                      let next: number
                      if (event.key === 'ArrowRight') next = (tabIndex + 1) % tabs.length
                      else if (event.key === 'ArrowLeft') next = (tabIndex + tabs.length - 1) % tabs.length
                      else if (event.key === 'Home') next = 0
                      else if (event.key === 'End') next = tabs.length - 1
                      else return
                      event.preventDefault()
                      setActive(tabs[next].id)
                      tabListRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus({ preventScroll: true })
                    }}
                    onDoubleClick={() => {
                      if (tab.kind === 'sql') beginRename(tab.id, tab.title)
                    }}
                    title={tab.kind === 'sql' ? `${tab.title} · 双击重命名` : tab.title}
                    className="flex h-full items-center gap-1.5 pl-2.5 pr-1 text-[12px]"
                  >
                    <Icon size={13} className={isActive ? 'text-brand' : ''} />
                    <span className="max-w-40 truncate">{tab.title}</span>
                    {tab.kind === 'sql' && (tab.running ? <Loader2 size={12} className="animate-spin text-brand" /> : tab.sql.trim() !== (tab.lastSql ?? 'SELECT 1;').trim() && <span title="有未执行的编辑" aria-label="有未执行的编辑" className="h-1.5 w-1.5 rounded-full bg-warn" />)}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => closeTab(tab.id)}
                  aria-label={`关闭标签：${tab.title}`}
                  title={`关闭 ${tab.title}`}
                  className={`mr-1 grid h-6 w-6 shrink-0 place-items-center rounded-md text-muted transition-colors hover:bg-panel-soft hover:text-ink focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 ${isActive ? 'opacity-100' : 'opacity-0'}`}
                >
                  <X size={11} />
                </button>
              </div>
            )
          })}
        </div>

        <div className="flex shrink-0 items-center gap-0.5 border-l border-line pl-1.5">
          <button type="button" onClick={restoreClosedTab} disabled={closedSqlTabs.length === 0} aria-label="恢复最近关闭的查询标签" title="恢复最近关闭的查询标签 · Ctrl + Shift + T" className="icon-btn"><RotateCcw size={14} /></button>
          <button
            type="button"
            onClick={() => setAiCollapsed(false)}
            title="打开 AI 助手"
            aria-label="打开 AI 助手"
            className="icon-btn"
          >
            <Sparkles size={14} />
          </button>
          <button
            type="button"
            onClick={() => void handleExportAll()}
            disabled={exportable.length === 0}
            title="导出全部 SQL 结果（JSON）"
            aria-label="导出全部 SQL 结果"
            className="icon-btn"
          >
            <Download size={14} />
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1">
        {tabs.map((tab) => {
          const isActive = tab.id === activeId
          return (
            <div key={tab.id} role="tabpanel" id={`workspace-panel-${tab.id}`} aria-labelledby={`workspace-tab-${tab.id}`} className={isActive ? 'h-full' : 'hidden'}>
              {tab.kind === 'sql' && (isActive || visited.has(tab.id)) && <SqlWorkspace tab={tab} active={isActive && view === 'workbench'} />}
              {tab.kind === 'mongo' && <MongoWorkspace tab={tab} />}
              {tab.kind === 'redis' && <RedisWorkspace tab={tab} />}
              {tab.kind === 'ssh' && <SshWorkspace tab={tab} active={isActive && view === 'workbench'} />}
            </div>
          )
        })}
      </div>


    </div>
  )
}
