import {
  Database,
  Download,
  Folder,
  Layers,
  List,
  Pencil,
  Plus,
  Server,
  Trash2,
  Upload,
  type LucideIcon
} from 'lucide-react'
import { useEffect, useState } from 'react'
import type { ConnectionSummary, Environment } from '@shared/api'
import { useConnectionStore } from '../../stores/connection.store'
import { useWorkspaceStore } from '../../stores/workspace.store'
import { BatchDialog } from './BatchDialog'
import { ConnectionDialog } from './ConnectionDialog'

const ENV_GROUPS: { env: Environment; label: string }[] = [
  { env: 'prod', label: '生产' },
  { env: 'test', label: '测试' },
  { env: 'local', label: '本地' }
]

const KIND_ICON: Record<ConnectionSummary['type'], LucideIcon> = {
  mysql: Database,
  redis: Layers,
  ssh: Server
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
  const openRedisTab = useWorkspaceStore((s) => s.openRedisTab)
  const openSshTab = useWorkspaceStore((s) => s.openSshTab)

  const [activeId, setActiveId] = useState<string | null>(null)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editing, setEditing] = useState<ConnectionSummary | null>(null)
  const [batchOpen, setBatchOpen] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [actionNotice, setActionNotice] = useState<string | null>(null)

  useEffect(() => {
    void load()
  }, [load])

  const groups = buildGroups(items)

  function openCreate(): void {
    setEditing(null)
    setDialogOpen(true)
  }

  function openEdit(item: ConnectionSummary): void {
    setEditing(item)
    setDialogOpen(true)
  }

  async function handleRemove(item: ConnectionSummary): Promise<void> {
    if (!window.confirm(`确定删除连接「${item.name}」？`)) return
    setActionError(null)
    try {
      await remove(item.id)
      if (activeId === item.id) setActiveId(null)
    } catch (error) {
      setActionError(error instanceof Error ? error.message : '删除失败')
    }
  }

  async function handleExportConfig(): Promise<void> {
    setActionError(null)
    setActionNotice(null)
    try {
      const result = await exportConfig()
      setActionNotice(result.saved ? `已导出 ${result.count} 个连接` : '已取消导出')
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
      <div className="flex h-9 shrink-0 items-center justify-between px-3">
        <span className="text-[11px] font-medium tracking-wide text-muted">
          连接{items.length > 0 ? ` · ${items.length}` : ''}
        </span>
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={() => setBatchOpen(true)}
            title="批量多主机"
            aria-label="批量多主机"
            className="grid h-5 w-5 place-items-center rounded text-muted transition-colors hover:bg-panel-soft hover:text-ink"
          >
            <List size={12} />
          </button>
          <button
            type="button"
            onClick={() => void handleImportConfig()}
            title="导入连接配置（不含密码）"
            aria-label="导入连接配置"
            className="grid h-5 w-5 place-items-center rounded text-muted transition-colors hover:bg-panel-soft hover:text-ink"
          >
            <Upload size={12} />
          </button>
          <button
            type="button"
            onClick={() => void handleExportConfig()}
            title="导出连接配置（不含密码）"
            aria-label="导出连接配置"
            className="grid h-5 w-5 place-items-center rounded text-muted transition-colors hover:bg-panel-soft hover:text-ink"
          >
            <Download size={12} />
          </button>
          <button
            type="button"
            onClick={openCreate}
            title="新建连接"
            className="grid h-5 w-5 place-items-center rounded text-muted transition-colors hover:bg-panel-soft hover:text-ink"
          >
            <Plus size={13} />
          </button>
        </div>
      </div>

      {(loadError || actionError) && (
        <p className="mx-2 mb-2 rounded border border-danger/30 bg-danger/10 px-2 py-1 text-[11px] text-danger">
          {loadError ?? actionError}
        </p>
      )}
      {actionNotice && (
        <p className="mx-2 mb-2 rounded border border-brand/25 bg-brand/10 px-2 py-1 text-[11px] text-brand">
          {actionNotice}
        </p>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto pb-2">
        {!loaded && <p className="px-3 py-4 text-[11px] text-muted">加载中…</p>}

        {loaded && items.length === 0 && (
          <div className="px-3 py-6 text-center text-[11px] leading-5 text-muted/70">
            还没有连接
            <br />
            点击上方 + 新建
          </div>
        )}

        {groups.map((group) => (
          <div key={group.key} className="mb-1">
            <div className="flex items-center gap-1 px-2 py-1 text-[11px] text-muted">
              {group.env ? (
                <span className={`h-1.5 w-1.5 rounded-full ${ENV_COLOR[group.env]}`} />
              ) : (
                <Folder size={11} className="text-muted/70" />
              )}
              <span className="truncate">{group.label}</span>
              {!group.env && <span className="text-[10px] text-muted/40">{group.items.length}</span>}
            </div>

            {group.items.map((item) => {
              const Icon = KIND_ICON[item.type]
              const isActive = item.id === activeId

              return (
                <div
                  key={item.id}
                  className={`group flex w-full items-center ${
                    isActive ? 'bg-panel-soft' : 'hover:bg-panel-soft/60'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setActiveId(item.id)
                      if (item.type === 'mysql') openSqlTab(item)
                      else if (item.type === 'redis') openRedisTab(item)
                      else openSshTab(item)
                    }}
                    className={`flex min-w-0 flex-1 items-center gap-2 px-3 py-1.5 text-left text-[12px] transition-colors ${
                      isActive ? 'text-ink' : 'text-muted hover:text-ink'
                    }`}
                  >
                    <Icon size={14} className="shrink-0" />
                    <span className="truncate">{item.name}</span>
                    {((item.type === 'mysql' && !item.hasSecret) ||
                      (item.type === 'ssh' && !item.hasSecret && !item.hasPrivateKey)) && (
                      <span className="shrink-0 text-[10px] text-warn" title="未设置密码或私钥">
                        !
                      </span>
                    )}
                  </button>

                  <div className="flex shrink-0 items-center gap-1 pr-2 opacity-0 transition-opacity group-hover:opacity-100">
                    <button
                      type="button"
                      onClick={() => openEdit(item)}
                      title="编辑"
                      aria-label="编辑连接"
                      className="grid h-5 w-5 place-items-center rounded text-muted hover:bg-canvas hover:text-ink"
                    >
                      <Pencil size={12} />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleRemove(item)}
                      title="删除"
                      aria-label="删除连接"
                      className="grid h-5 w-5 place-items-center rounded text-muted hover:bg-canvas hover:text-danger"
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        ))}
      </div>

      <ConnectionDialog open={dialogOpen} editing={editing} onClose={() => setDialogOpen(false)} />
      <BatchDialog open={batchOpen} connections={items} onClose={() => setBatchOpen(false)} />
    </div>
  )
}
