import {
  AlertCircle,
  ChevronDown,
  ChevronUp,
  Loader2,
  Pencil,
  RefreshCw,
  Trash2
} from 'lucide-react'
import { useRef, useState } from 'react'
import type { DashboardWidget } from '@shared/api'
import { useDashboardStore, type DashboardRuntime } from '../../stores/dashboard.store'
import { ResultChart } from '../workspace/ResultChart'

interface DashboardCardProps {
  widget: DashboardWidget
  runtime?: DashboardRuntime
  canMoveUp: boolean
  canMoveDown: boolean
}

function formatTime(iso: string | null): string {
  if (!iso) return ''
  return new Date(iso).toLocaleTimeString('zh-CN', { hour12: false })
}

export function DashboardCard({
  widget,
  runtime,
  canMoveUp,
  canMoveDown
}: DashboardCardProps) {
  const refreshWidget = useDashboardStore((s) => s.refreshWidget)
  const removeWidget = useDashboardStore((s) => s.removeWidget)
  const renameWidget = useDashboardStore((s) => s.renameWidget)
  const moveWidget = useDashboardStore((s) => s.moveWidget)

  const cancelRef = useRef(false)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(widget.title)
  const [confirming, setConfirming] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)

  const busy = runtime?.loading === true
  const rows = runtime?.result?.rows.length

  function startEdit(): void {
    cancelRef.current = false
    setDraft(widget.title)
    setEditing(true)
    setActionError(null)
  }

  async function commitEdit(): Promise<void> {
    if (cancelRef.current) {
      cancelRef.current = false
      return
    }
    if (!editing) return
    setEditing(false)
    const title = draft.trim()
    if (!title || title === widget.title) return
    try {
      await renameWidget(widget.id, title)
    } catch (error) {
      setActionError(error instanceof Error ? error.message : '重命名失败')
    }
  }

  async function handleRemove(): Promise<void> {
    if (!confirming) {
      setConfirming(true)
      window.setTimeout(() => setConfirming(false), 3000)
      return
    }
    setConfirming(false)
    setActionError(null)
    try {
      await removeWidget(widget.id)
    } catch (error) {
      setActionError(error instanceof Error ? error.message : '删除失败')
    }
  }

  async function handleMove(direction: 'up' | 'down'): Promise<void> {
    setActionError(null)
    try {
      await moveWidget(widget.id, direction)
    } catch (error) {
      setActionError(error instanceof Error ? error.message : '排序失败')
    }
  }

  return (
    <section className="surface-hover flex h-[330px] flex-col overflow-hidden rounded-[20px] border border-line bg-panel shadow-[var(--app-shadow-card)] hover:shadow-[var(--app-shadow-hover)]">
      <header className="shrink-0 border-b border-line px-3.5 pb-2 pt-2.5">
        <div className="flex items-center gap-1">
          {editing ? (
            <input
              autoFocus
              value={draft}
              maxLength={60}
              onChange={(event) => setDraft(event.target.value)}
              onBlur={() => void commitEdit()}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  event.currentTarget.blur()
                } else if (event.key === 'Escape') {
                  cancelRef.current = true
                  setEditing(false)
                }
              }}
              spellCheck={false}
              className="field h-6 min-w-0 flex-1 px-1.5 text-[12px]"
            />
          ) : (
            <button
              type="button"
              onClick={startEdit}
              title="点击重命名"
              className="min-w-0 flex-1 truncate text-left text-[12px] font-medium text-ink hover:text-brand"
            >
              {widget.title}
            </button>
          )}

          <button
            type="button"
            onClick={() => void handleMove('up')}
            disabled={!canMoveUp}
            title="上移"
            className="grid h-6 w-6 shrink-0 place-items-center rounded text-muted transition-colors hover:bg-panel-soft hover:text-ink disabled:opacity-30"
          >
            <ChevronUp size={12} />
          </button>
          <button
            type="button"
            onClick={() => void handleMove('down')}
            disabled={!canMoveDown}
            title="下移"
            className="grid h-6 w-6 shrink-0 place-items-center rounded text-muted transition-colors hover:bg-panel-soft hover:text-ink disabled:opacity-30"
          >
            <ChevronDown size={12} />
          </button>
          <button
            type="button"
            onClick={() => void refreshWidget(widget.id)}
            disabled={busy}
            title="刷新"
            className="grid h-6 w-6 shrink-0 place-items-center rounded text-muted transition-colors hover:bg-panel-soft hover:text-ink disabled:opacity-40"
          >
            <RefreshCw size={12} className={busy ? 'animate-spin' : undefined} />
          </button>
          <button
            type="button"
            onClick={() => void handleRemove()}
            title={confirming ? '再次点击确认删除' : '删除卡片'}
            className={`flex h-6 shrink-0 items-center justify-center rounded px-1 transition-colors hover:bg-danger/10 ${
              confirming ? 'text-danger' : 'w-6 text-muted hover:text-danger'
            }`}
          >
            {confirming ? <span className="text-[12px]">确认删除</span> : <Trash2 size={12} />}
          </button>
        </div>

        <div className="mt-1 flex items-center gap-1.5 text-[12px] text-muted">
          <span className="chip max-w-32 shrink-0 truncate" title={widget.connectionName}>
            {widget.connectionName || '未知连接'}
          </span>
          {runtime?.refreshedAt && <span>刷新 {formatTime(runtime.refreshedAt)}</span>}
          {rows !== undefined && <span>· {rows} 行</span>}
          {!editing && (
            <button
              type="button"
              onClick={startEdit}
              title="重命名"
              className="ml-auto shrink-0 text-muted transition-colors hover:text-ink"
            >
              <Pencil size={10} />
            </button>
          )}
        </div>

        {actionError && (
          <p className="mt-1 flex items-start gap-1 text-[12px] text-danger">
            <AlertCircle size={10} className="mt-px shrink-0" />
            <span className="min-w-0 break-all">{actionError}</span>
          </p>
        )}
      </header>

      <div className="flex min-h-0 flex-1 flex-col">
        {runtime?.error && (
          <p className="mx-2 mt-1 max-h-12 shrink-0 overflow-auto whitespace-pre-wrap break-all rounded border border-danger/25 bg-danger/10 px-2 py-1 text-[12px] leading-4 text-danger">
            {runtime.error}
          </p>
        )}

        {runtime?.result ? (
          <ResultChart result={runtime.result} spec={widget.chart} compact />
        ) : runtime?.loading ? (
          <div className="flex h-full items-center justify-center gap-1.5 text-[12px] text-muted">
            <Loader2 size={12} className="animate-spin" />
            加载图表…
          </div>
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
            <p className="text-[12px] text-muted">
              {runtime?.error ? '刷新失败，可重试' : '尚未加载数据'}
            </p>
            <button
              type="button"
              onClick={() => void refreshWidget(widget.id)}
              className="btn btn-secondary h-6 px-2 text-[12px]"
            >
              <RefreshCw size={10} />
              刷新
            </button>
          </div>
        )}
      </div>
    </section>
  )
}
