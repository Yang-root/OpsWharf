import { X } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { BatchMetricsItem, BatchMysqlItem, ConnectionSummary } from '@shared/api'

type BatchMode = 'mysql' | 'ssh'

interface BatchDialogProps {
  open: boolean
  connections: ConnectionSummary[]
  onClose: () => void
}

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : '批量执行失败'
}

function percent(used: number | null | undefined, total: number | null | undefined): string {
  if (used === null || used === undefined || total === null || total === undefined || total <= 0) {
    return '—'
  }
  return `${((used / total) * 100).toFixed(0)}%`
}

function firstRowPreview(item: BatchMysqlItem): string {
  const result = item.result
  if (!result || result.rows.length === 0) return ''
  const cells = result.rows[0].map((cell) => (cell === null ? 'NULL' : String(cell)))
  return cells.join(' | ').slice(0, 120)
}

/** 批量只读执行：MySQL 只跑 SELECT，SSH 固定采集指标，逐台展示成功或失败。 */
export function BatchDialog({ open, connections, onClose }: BatchDialogProps) {
  const [mode, setMode] = useState<BatchMode>('mysql')
  const [selected, setSelected] = useState<string[]>([])
  const [sql, setSql] = useState('SELECT 1;')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [mysqlItems, setMysqlItems] = useState<BatchMysqlItem[]>([])
  const [metricItems, setMetricItems] = useState<BatchMetricsItem[]>([])

  const candidates = connections.filter((item) => item.type === mode)

  useEffect(() => {
    if (!open) return
    setSelected([])
    setError(null)
    setMysqlItems([])
    setMetricItems([])
  }, [open, mode])

  if (!open) return null

  function toggle(id: string): void {
    setSelected((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    )
  }

  async function handleRun(): Promise<void> {
    if (selected.length === 0 || busy) return
    setBusy(true)
    setError(null)
    setMysqlItems([])
    setMetricItems([])

    try {
      if (mode === 'mysql') {
        const result = await window.api.query.batch({ connectionIds: selected, sql })
        setMysqlItems(result.items)
      } else {
        const result = await window.api.ssh.batchMetrics({ connectionIds: selected })
        setMetricItems(result.items)
      }
    } catch (cause) {
      setError(toMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-6">
      <div className="w-[640px] max-w-full rounded-xl border border-line bg-panel p-4 shadow-2xl">
        <div className="mb-3 flex items-center justify-between">
          <div>
            <h2 className="text-[14px] font-medium">批量多主机</h2>
            <p className="mt-0.5 text-[11px] text-muted">
              MySQL 仅允许只读查询；SSH 固定采集主机指标，不接受自定义命令。
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="grid h-6 w-6 place-items-center rounded text-muted hover:text-ink"
          >
            <X size={14} />
          </button>
        </div>

        <div className="flex gap-1">
          {(['mysql', 'ssh'] as BatchMode[]).map((item) => (
            <button
              key={item}
              type="button"
              onClick={() => setMode(item)}
              className={`rounded px-2.5 py-1 text-[11px] transition-colors ${
                mode === item ? 'bg-brand/15 text-brand' : 'text-muted hover:text-ink'
              }`}
            >
              {item === 'mysql' ? 'MySQL 查询' : 'SSH 指标'}
            </button>
          ))}
        </div>

        <div className="mt-2 max-h-36 overflow-y-auto rounded border border-line bg-canvas p-1">
          {candidates.length === 0 && (
            <p className="px-2 py-3 text-[11px] text-muted/60">没有可用的 {mode.toUpperCase()} 连接</p>
          )}
          {candidates.map((item) => (
            <label
              key={item.id}
              className="flex cursor-pointer items-center gap-2 rounded px-2 py-1 text-[11px] text-muted hover:bg-panel-soft"
            >
              <input
                type="checkbox"
                checked={selected.includes(item.id)}
                onChange={() => toggle(item.id)}
              />
              <span className="min-w-0 flex-1 truncate text-ink">{item.name}</span>
              <span className="shrink-0 font-mono text-[10px] text-muted/60">
                {item.host}:{item.port}
              </span>
              {item.readonly && <span className="shrink-0 text-[10px] text-brand">只读</span>}
            </label>
          ))}
        </div>

        {mode === 'mysql' && (
          <textarea
            value={sql}
            onChange={(event) => setSql(event.target.value)}
            spellCheck={false}
            rows={3}
            placeholder="SELECT ..."
            className="mt-2 w-full resize-none rounded border border-line bg-canvas px-2 py-1.5 font-mono text-[11px] text-ink placeholder:text-muted/40 focus:border-brand/50 focus:outline-none"
          />
        )}

        <div className="mt-2 flex items-center gap-2">
          <button
            type="button"
            onClick={() => void handleRun()}
            disabled={busy || selected.length === 0}
            className="rounded bg-brand px-3 py-1 text-[11px] font-medium text-[#04331c] disabled:opacity-40"
          >
            {busy ? '执行中…' : `执行（${selected.length}）`}
          </button>
          <span className="text-[10px] text-muted/60">最多 10 台，逐台串行执行</span>
        </div>

        {error && <p className="mt-2 text-[11px] text-danger">{error}</p>}

        <div className="mt-2 max-h-56 overflow-y-auto rounded border border-line bg-canvas">
          {mysqlItems.length === 0 && metricItems.length === 0 && !error && (
            <p className="px-2 py-4 text-center text-[11px] text-muted/50">执行后在此显示逐台结果</p>
          )}

          {mysqlItems.map((item) => (
            <div key={item.connectionId} className="border-b border-line/60 px-2 py-1.5 last:border-b-0">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="truncate text-ink">{item.name}</span>
                {item.ok ? (
                  <span className="shrink-0 text-brand">
                    {item.result?.rows.length ?? 0} 行 · {item.durationMs}ms
                    {item.result?.truncated ? ' · 已截断' : ''}
                  </span>
                ) : (
                  <span className="max-w-[320px] shrink-0 truncate text-danger">{item.error}</span>
                )}
              </div>
              {item.ok && firstRowPreview(item) && (
                <p className="mt-0.5 truncate font-mono text-[10px] text-muted/60">{firstRowPreview(item)}</p>
              )}
            </div>
          ))}

          {metricItems.map((item) => (
            <div key={item.connectionId} className="border-b border-line/60 px-2 py-1.5 last:border-b-0">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="truncate text-ink">{item.name}</span>
                {item.ok ? (
                  <span className="shrink-0 font-mono text-[10px] text-muted">
                    负载 {item.metrics?.load1?.toFixed(2) ?? '—'} · 内存{' '}
                    {percent(item.metrics?.memoryUsed, item.metrics?.memoryTotal)} · 磁盘{' '}
                    {percent(item.metrics?.diskUsed, item.metrics?.diskTotal)}
                  </span>
                ) : (
                  <span className="max-w-[320px] shrink-0 truncate text-danger">{item.error}</span>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
