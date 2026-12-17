import { notify } from '../../lib/feedback'
import {
  AlertTriangle,
  ChevronDown,
  Database,
  Download,
  Boxes,
  Folder,
  HardDrive,
  Layers,
  List,
  Pencil,
  Plus,
  Search,
  Server,
  Trash2,
  Upload,
  X,
  type LucideIcon
} from 'lucide-react'
import { useEffect, useState } from 'react'
import type { ConnectionSummary, Environment } from '@shared/api'
import { useConnectionStore } from '../../stores/connection.store'
import { useUiStore } from '../../stores/ui.store'
import { useWorkspaceStore } from '../../stores/workspace.store'
import { BatchDialog } from './BatchDialog'
import { ConnectionDialog } from './ConnectionDialog'
import { confirmAction } from '../../lib/feedback'

const ENV_GROUPS: { env: Environment; label: string }[] = [
  { env: 'prod', label: '生产' },
  { env: 'test', label: '测试' },
  { env: 'local', label: '本地' }
]

const KIND_ICON: Record<ConnectionSummary['type'], LucideIcon> = {
  mysql: Database,
  postgres: Database,
  redis: Layers,
  ssh: Server,
  sqlite: HardDrive,
  mongodb: Boxes
}

const ENV_COLOR: Record<Environment, string> = {
  prod: 'bg-danger',
  test: 'bg-warn',
  local: 'bg-muted/50'
}

interface TreeGroup {
  key: string
  label: string
  env?: Environment
  items: ConnectionSummary[]
}

function buildGroups(items: ConnectionSummary[]): TreeGroup[] {
  const custom = new Map<string, ConnectionSummary[]>()
  for (const item of items) {
    const label = item.group?.trim()
    if (!label) continue
    const bucket = custom.get(label) ?? []
    bucket.push(item)
    custom.set(label, bucket)
  }

  const groups: TreeGroup[] = [...custom.entries()]
    .sort(([a], [b]) => a.localeCompare(b, 'zh-CN'))
    .map(([label, groupItems]) => ({
      key: `custom:${label}`,
      label,
      items: groupItems
    }))

  for (const group of ENV_GROUPS) {
    const groupItems = items.filter((item) => !item.group?.trim() && item.env === group.env)
    if (groupItems.length > 0) {
      groups.push({ key: group.env, label: group.label, env: group.env, items: groupItems })
    }
  }

  return groups
}

export function ConnectionTree() {
  const items = useConnectionStore((s) => s.items)
  const loaded = useConnectionStore((s) => s.loaded)
  const loadError = useConnectionStore((s) => s.error)
  const load = useConnectionStore((s) => s.load)
  const remove = useConnectionStore((s) => s.remove)
  const exportConfig = useConnectionStore((s) => s.exportConfig)
  const importConfig = useConnectionStore((s) => s.importConfig)

  const openSqlTab = useWorkspaceStore((s) => s.openSqlTab)
  const openMongoTab = useWorkspaceStore((s) => s.openMongoTab)
  const openRedisTab = useWorkspaceStore((s) => s.openRedisTab)
  const openSshTab = useWorkspaceStore((s) => s.openSshTab)
  const activeConnectionId = useWorkspaceStore(
    (s) => s.tabs.find((tab) => tab.id === s.activeId)?.connectionId ?? null
  )

  const pendingNewConnection = useUiStore((s) => s.pendingNewConnection)
  const consumeNewConnection = useUiStore((s) => s.consumeNewConnection)

  const [query, setQuery] = useState('')
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editing, setEditing] = useState<ConnectionSummary | null>(null)
  const [batchOpen, setBatchOpen] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const setActionNotice = (message: string | null): void => { if (message) notify(message, /失败|错误/.test(message) ? 'error' : 'success') }

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    if (!pendingNewConnection) return
    consumeNewConnection()
    setEditing(null)
    setDialogOpen(true)
  }, [pendingNewConnection, consumeNewConnection])

  const keyword = query.trim().toLowerCase()
  const filtered = keyword
    ? items.filter(
        (item) =>
          item.name.toLowerCase().includes(keyword) ||
          item.type.toLowerCase().includes(keyword) ||
          item.database.toLowerCase().includes(keyword) ||
          item.env.includes(keyword) ||
          ENV_GROUPS.find((group) => group.env === item.env)?.label.includes(keyword) ||
          item.host.toLowerCase().includes(keyword) ||
          item.filePath.toLowerCase().includes(keyword) ||
          item.mongoUri.toLowerCase().includes(keyword) ||
          (item.group ?? '').toLowerCase().includes(keyword)
      )
    : items
  const groups = buildGroups(filtered)

  function openCreate(): void {
    setEditing(null)
    setDialogOpen(true)
  }

  function openEdit(item: ConnectionSummary): void {
    setEditing(item)
    setDialogOpen(true)
  }

  function toggleGroup(key: string): void {
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  function openItem(item: ConnectionSummary): void {
    useUiStore.getState().setView('workbench')
    if (item.type === 'mysql' || item.type === 'postgres' || item.type === 'sqlite') {
      openSqlTab(item)
    } else if (item.type === 'mongodb') openMongoTab(item)
    else if (item.type === 'redis') openRedisTab(item)
    else openSshTab(item)
  }

  async function handleRemove(item: ConnectionSummary): Promise<void> {
    if (!await confirmAction({ title: '删除连接？', message: `将删除连接「${item.name}」的本地配置，不会删除远端数据。`, confirmLabel: '删除连接', danger: true })) return
    setActionError(null)
    try {
      await remove(item.id)
    } catch (error) {
      setActionError(error instanceof Error ? error.message : '删除失败')
    }
  }

  async function handleExportConfig(): Promise<void> {
    setActionError(null)
    setActionNotice(null)
    try {
      const result = await exportConfig()
      setActionNotice(result.saved ? `已导出 ${result.count} 个连接` : null)
    } catch (error) {
      setActionError(error instanceof Error ? error.message : '导出失败')
    }
  }

  async function handleImportConfig(): Promise<void> {
    setActionError(null)
    setActionNotice(null)
    try {
      const result = await importConfig()
      if (result.imported === 0 && result.skipped === 0) return
      setActionNotice(`导入 ${result.imported} 个，跳过 ${result.skipped} 个`)
    } catch (error) {
      setActionError(error instanceof Error ? error.message : '导入失败')
    }
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 items-start justify-between gap-2 px-4 pb-2.5 pt-4">
        <div className="min-w-0">
          <h2 className="flex items-center gap-1.5 text-[14px] font-semibold tracking-tight text-ink">
            连接
            {items.length > 0 && (
              <span className="rounded-full bg-panel-soft px-1.5 text-[12px] font-medium leading-4 text-muted">
                {items.length}
              </span>
            )}
          </h2>
          <p className="mt-0.5 truncate text-[12px] text-muted">单击连接打开工作区</p>
        </div>
        <button type="button" onClick={openCreate} className="btn btn-primary h-7 shrink-0 px-2.5">
          <Plus size={13} />
          新建
        </button>
      </div>

      <div className="shrink-0 px-3 pb-2">
        <div className="relative">
          <Search
            size={13}
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted"
          />
          <input
            aria-label="搜索连接"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
                event.stopPropagation()
                setQuery('')
              }
            }}
            placeholder="搜索名称、类型、数据库…"
            spellCheck={false}
            className="field h-8 pl-8 pr-7 text-[12px]"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label="清空搜索"
              className="absolute right-1.5 top-1/2 grid h-5 w-5 -translate-y-1/2 place-items-center rounded text-muted hover:text-ink"
            >
              <X size={11} />
            </button>
          )}
        </div>
      </div>

      {keyword && (
        <p role="status" className="shrink-0 px-4 pb-2 text-[12px] text-muted">
          找到 <span className="font-medium text-ink">{filtered.length}</span> 个连接
        </p>
      )}

      {(loadError || actionError) && (
        <p className="mx-3 mb-2 rounded-lg border border-danger/25 bg-danger/10 px-2 py-1 text-[12px] text-danger">
          {loadError ?? actionError}
        </p>
      )}


      <div className="min-h-0 flex-1 overflow-y-auto pb-2">
        {!loaded && <p className="px-4 py-4 text-[12px] text-muted">加载中…</p>}

        {loaded && items.length === 0 && (
          <div className="mx-3 mt-4 rounded-xl border border-dashed border-line px-4 py-8 text-center">
            <div className="mx-auto mb-3 grid h-10 w-10 place-items-center rounded-xl bg-panel-soft text-muted">
              <Database size={18} />
            </div>
            <p className="text-[12px] text-ink">还没有连接</p>
            <p className="mt-1 text-[12px] leading-4 text-muted">
              创建 MySQL、PostgreSQL、SQLite、MongoDB、Redis 或 SSH 连接开始工作。
            </p>
            <button type="button" onClick={openCreate} className="btn btn-secondary mt-3 h-7 text-[12px]">
              <Plus size={12} />
              新建连接
            </button>
          </div>
        )}

        {loaded && items.length > 0 && filtered.length === 0 && (
          <div className="px-4 py-8 text-center">
            <p className="text-[12px] text-ink">没有匹配的连接</p>
            <p className="mt-1 text-[12px] text-muted">换个名称或主机地址试试。</p>
            <button
              type="button"
              onClick={() => setQuery('')}
              className="btn btn-ghost mt-2 h-7 text-[12px]"
            >
              清空搜索
            </button>
          </div>
        )}

        {groups.map((group) => {
          const isCollapsed = !keyword && collapsed.has(group.key)
          return (
            <div key={group.key} className="mb-1">
              <button
                type="button"
                aria-expanded={!isCollapsed}
                disabled={Boolean(keyword)}
                onClick={() => toggleGroup(group.key)}
                className="flex w-full items-center gap-1.5 px-3.5 pb-1 pt-2 text-[12px] font-medium text-muted transition-colors hover:text-ink"
              >
                <ChevronDown
                  size={12}
                  className={`shrink-0 transition-transform ${isCollapsed ? '-rotate-90' : ''}`}
                />
                {group.env ? (
                  <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${ENV_COLOR[group.env]}`} />
                ) : (
                  <Folder size={11} className="shrink-0 text-muted" />
                )}
                <span className="truncate">{group.label}</span>
                <span className="ml-auto shrink-0 text-[12px] font-normal text-muted">
                  {group.items.length}
                </span>
              </button>

              {!isCollapsed &&
                group.items.map((item) => {
                  const Icon = KIND_ICON[item.type]
                  const isActive = item.id === activeConnectionId
                  const missingSecret =
                    ((item.type === 'mysql' || item.type === 'postgres') && !item.hasSecret) ||
                    (item.type === 'ssh' && !item.hasSecret && !item.hasPrivateKey)

                  return (
                    <div
                      key={item.id}
                      className={`group mx-2 flex items-center gap-2 rounded-lg py-1.5 pl-2 pr-1.5 transition-colors ${
                        isActive ? 'bg-brand-soft' : 'hover:bg-panel-soft'
                      }`}
                    >
                      <span className={`conn-icon conn-icon-${item.type}`}>
                        <Icon size={14} />
                      </span>

                      <button
                        type="button"
                        onClick={() => openItem(item)}
                        title={`${item.name}\n${item.type === 'sqlite' ? item.filePath : `${item.host}:${item.port}${item.database ? ` · ${item.database}` : ''}`}`}
                        aria-current={isActive ? 'true' : undefined}
                        className="min-w-0 flex-1 text-left"
                      >
                        <span className="flex items-center gap-1.5">
                          <span
                            className={`truncate text-[12px] ${
                              isActive ? 'font-medium text-brand' : 'text-ink'
                            }`}
                          >
                            {item.name}
                          </span>
                          <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${ENV_COLOR[item.env]}`} />
                          {missingSecret && (
                            <AlertTriangle
                              size={11}
                              className="shrink-0 text-warn"
                              aria-label="未设置密码或私钥"
                            />
                          )}
                        </span>
                        <span className="mt-0.5 block truncate font-mono text-[12px] text-muted">
                          {item.type === 'sqlite'
                            ? item.filePath
                            : `${item.host}:${item.port}${item.database ? ` · ${item.database}` : ''}`}
                        </span>
                      </button>

                      <div className="relative flex h-6 w-0 shrink-0 items-center justify-end overflow-hidden transition-[width] group-hover:w-14 group-focus-within:w-14">
                        <div className="absolute inset-y-0 right-0 flex items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
                          <button
                            type="button"
                            onClick={() => openEdit(item)}
                            title="编辑"
                            aria-label="编辑连接"
                            className="icon-btn h-6 w-6 hover:bg-panel"
                          >
                            <Pencil size={11} />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleRemove(item)}
                            title="删除"
                            aria-label="删除连接"
                            className="icon-btn h-6 w-6 hover:bg-panel hover:text-danger"
                          >
                            <Trash2 size={11} />
                          </button>
                        </div>
                      </div>
                    </div>
                  )
                })}
            </div>
          )
        })}
      </div>

      <div className="shrink-0 border-t border-line p-2">
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={() => setBatchOpen(true)}
            title="批量多主机"
            className="btn btn-ghost h-7 flex-1 px-1 text-[12px]"
          >
            <List size={12} />
            批量操作
          </button>
          <button
            type="button"
            onClick={() => void handleImportConfig()}
            title="导入连接配置（不含密码）"
            className="btn btn-ghost h-7 flex-1 px-1 text-[12px]"
          >
            <Upload size={12} />
            导入
          </button>
          <button
            type="button"
            onClick={() => void handleExportConfig()}
            title="导出连接配置（不含密码）"
            className="btn btn-ghost h-7 flex-1 px-1 text-[12px]"
          >
            <Download size={12} />
            导出
          </button>
        </div>
      </div>

      <ConnectionDialog open={dialogOpen} editing={editing} onClose={() => setDialogOpen(false)} />
      <BatchDialog open={batchOpen} connections={items} onClose={() => setBatchOpen(false)} />
    </div>
  )
}
