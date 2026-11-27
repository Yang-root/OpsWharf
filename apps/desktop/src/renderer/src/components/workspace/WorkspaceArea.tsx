import { Database, Download, Layers, Server, X } from 'lucide-react'
import { useState } from 'react'
import { useWorkspaceStore, type SqlTab } from '../../stores/workspace.store'
import { RedisWorkspace } from './RedisWorkspace'
import { SqlWorkspace } from './SqlWorkspace'
import { SshWorkspace } from './SshWorkspace'

export function WorkspaceArea() {
  const tabs = useWorkspaceStore((s) => s.tabs)
  const activeId = useWorkspaceStore((s) => s.activeId)
  const setActive = useWorkspaceStore((s) => s.setActive)
  const closeTab = useWorkspaceStore((s) => s.closeTab)
  const renameTab = useWorkspaceStore((s) => s.renameTab)

  const [editingId, setEditingId] = useState<string | null>(null)
  const [draftTitle, setDraftTitle] = useState('')
  const [notice, setNotice] = useState<string | null>(null)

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
      setNotice(result.saved ? `已导出全部结果：${result.path}` : '已取消导出')
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '导出失败')
    }
  }

  if (tabs.length === 0) {
    return (
      <div className="flex h-full items-center justify-center">
        <div className="max-w-sm px-6 text-center">
          <div className="mx-auto mb-3 grid h-11 w-11 place-items-center rounded-xl border border-line bg-panel-soft text-muted">
            <Database size={20} />
          </div>
          <p className="text-[13px] text-ink">还没有打开的工作区</p>
          <p className="mt-1 text-[12px] leading-5 text-muted">从左侧选择一个 MySQL / Redis / SSH 连接开始。</p>
        </div>
      </div>
    )
  }

  return (
    <div className="relative flex h-full flex-col">
      <div className="flex h-9 shrink-0 items-stretch border-b border-line bg-panel">
        <div className="flex min-w-0 flex-1 items-stretch overflow-x-auto">
          {tabs.map((tab) => {
            const isActive = tab.id === activeId
            const Icon = tab.kind === 'redis' ? Layers : tab.kind === 'ssh' ? Server : Database
            return (
              <div
                key={tab.id}
                className={`flex shrink-0 items-center border-r border-line ${
                  isActive ? 'border-b-2 border-b-brand bg-canvas' : 'hover:bg-panel-soft/60'
                }`}
              >
                {editingId === tab.id && tab.kind === 'sql' ? (
                  <input
                    value={draftTitle}
                    onChange={(event) => setDraftTitle(event.target.value)}
                    onBlur={commitRename}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') commitRename()
                      if (event.key === 'Escape') setEditingId(null)
                    }}
                    autoFocus
                    spellCheck={false}
                    className="mx-1 h-6 w-28 rounded border border-brand/50 bg-canvas px-1.5 text-[12px] text-ink focus:outline-none"
                  />
                ) : (
                  <button
                    type="button"
                    onClick={() => setActive(tab.id)}
                    onDoubleClick={() => {
                      if (tab.kind === 'sql') beginRename(tab.id, tab.title)
                    }}
                    title={tab.kind === 'sql' ? '双击重命名' : tab.title}
                    className={`flex items-center gap-1.5 py-0 pl-3 pr-1.5 text-[12px] transition-colors ${
                      isActive ? 'text-ink' : 'text-muted hover:text-ink'
                    }`}
                  >
                    <Icon size={13} />
                    <span className="max-w-40 truncate">{tab.title}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => closeTab(tab.id)}
                  aria-label="关闭标签"
                  className="mr-1.5 grid h-4 w-4 place-items-center rounded text-muted/60 transition-colors hover:bg-panel-soft hover:text-ink"
                >
                  <X size={11} />
                </button>
              </div>
            )
          })}
        </div>

        <button
          type="button"
          onClick={() => void handleExportAll()}
          disabled={exportable.length === 0}
          title="导出全部 SQL 结果（JSON）"
          aria-label="导出全部 SQL 结果"
          className="grid w-9 shrink-0 place-items-center border-l border-line text-muted transition-colors hover:text-ink disabled:opacity-30"
        >
          <Download size={13} />
        </button>
      </div>

      <div className="min-h-0 flex-1">
        {tabs.map((tab) => {
          const isActive = tab.id === activeId
          return (
            <div key={tab.id} className={isActive ? 'h-full' : 'hidden'}>
              {tab.kind === 'sql' && isActive && <SqlWorkspace tab={tab} />}
              {tab.kind === 'redis' && <RedisWorkspace tab={tab} />}
              {tab.kind === 'ssh' && <SshWorkspace tab={tab} active={isActive} />}
            </div>
          )
        })}
      </div>

      {notice && (
        <div className="absolute bottom-2 right-2 z-30 flex max-w-sm items-center gap-2 rounded border border-line bg-panel px-2 py-1 text-[10px] text-muted shadow-lg">
          <span className="truncate">{notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="shrink-0 text-muted/60 hover:text-ink"
          >
            <X size={11} />
          </button>
        </div>
      )}
    </div>
  )
}
