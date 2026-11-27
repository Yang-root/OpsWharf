import { Database, Download, History, Plus, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { ExportFormat, QueryCell } from '@shared/api'
import { filterHistory } from '../../lib/history'
import { useWorkspaceStore, type SqlTab } from '../../stores/workspace.store'
import { SqlEditor } from './SqlEditor'

interface SqlWorkspaceProps {
  tab: SqlTab
}

function formatCell(value: QueryCell): string {
  return value === null ? 'NULL' : String(value)
}

export function SqlWorkspace({ tab }: SqlWorkspaceProps) {
  const updateSql = useWorkspaceStore((s) => s.updateSql)
  const updateSelection = useWorkspaceStore((s) => s.updateSelection)
  const run = useWorkspaceStore((s) => s.run)
  const history = useWorkspaceStore((s) => s.history)
  const applyHistory = useWorkspaceStore((s) => s.applyHistory)
  const clearHistory = useWorkspaceStore((s) => s.clearHistory)
  const duplicateSqlTab = useWorkspaceStore((s) => s.duplicateSqlTab)
  const confirmWrite = useWorkspaceStore((s) => s.confirmWrite)
  const cancelWrite = useWorkspaceStore((s) => s.cancelWrite)

  const [historyOpen, setHistoryOpen] = useState(false)
  const [historyQuery, setHistoryQuery] = useState('')
  const [notice, setNotice] = useState<string | null>(null)
  const [confirmText, setConfirmText] = useState('')

  const filteredHistory = filterHistory(history, historyQuery)
  const result = tab.result
  const pendingWrite = tab.pendingWrite

  useEffect(() => {
    setConfirmText('')
  }, [pendingWrite])

  const writeKindLabel =
    pendingWrite?.kind === 'insert' ? 'INSERT' : pendingWrite?.kind === 'update' ? 'UPDATE' : 'DELETE'
  const confirmMatched = confirmText.trim() === tab.connectionName.trim()

  function handleRun(): void {
    void run(tab.id)
  }

  async function handleExport(format: ExportFormat): Promise<void> {
    if (!result) return
    setNotice(null)
    try {
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')
      const exported = await window.api.query.exportResult({
        defaultName: `${tab.title}-${stamp}.${format}`,
        format,
        columns: result.columns,
        rows: result.rows
      })
      setNotice(exported.saved ? `已导出：${exported.path}` : '已取消导出')
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '导出失败')
    }
  }

  return (
    <div className="relative flex h-full flex-col">
      <div className="relative flex h-9 shrink-0 items-center gap-2 border-b border-line bg-panel px-3">
        <Database size={13} className="text-muted" />
        <span className="text-[12px] text-ink">{tab.title}</span>
        <span
          className={`rounded border px-1.5 text-[10px] ${
            tab.readonly
              ? 'border-brand/25 bg-brand/10 text-brand'
              : 'border-warn/30 bg-warn/10 text-warn'
          }`}
        >
          {tab.readonly ? '只读' : '可写'}
        </span>

        <div className="ml-auto flex items-center gap-1">
          <button
            type="button"
            onClick={() => duplicateSqlTab(tab.id)}
            title="新建同连接 SQL Tab"
            aria-label="新建 SQL Tab"
            className="grid h-6 w-6 place-items-center rounded-md border border-line text-muted transition-colors hover:border-brand/40 hover:text-ink"
          >
            <Plus size={12} />
          </button>
          <button
            type="button"
            onClick={() => setHistoryOpen((open) => !open)}
            className="flex items-center gap-1 rounded-md border border-line px-2 py-1 text-[11px] text-muted transition-colors hover:border-brand/40 hover:text-ink"
          >
            <History size={12} />
            历史
          </button>
          <button
            type="button"
            onClick={() => void handleExport('csv')}
            disabled={!result || result.rows.length === 0}
            className="flex items-center gap-1 rounded-md border border-line px-2 py-1 text-[11px] text-muted transition-colors hover:border-brand/40 hover:text-ink disabled:opacity-40"
          >
            <Download size={12} />
            CSV
          </button>
          <button
            type="button"
            onClick={() => void handleExport('json')}
            disabled={!result || result.rows.length === 0}
            className="rounded-md border border-line px-2 py-1 text-[11px] text-muted transition-colors hover:border-brand/40 hover:text-ink disabled:opacity-40"
          >
            JSON
          </button>
          <button
            type="button"
            onClick={handleRun}
            disabled={tab.running}
            className="rounded-md bg-brand px-3 py-1 text-[11px] font-medium text-[#04331c] transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            {tab.running ? '执行中…' : '执行  Ctrl↵'}
          </button>
        </div>

        {historyOpen && (
          <div className="absolute right-2 top-9 z-20 w-[420px] rounded-md border border-line bg-panel shadow-xl">
            <div className="flex items-center justify-between border-b border-line px-2 py-1.5 text-[11px] text-muted">
              <span>查询历史 · {history.length} 条</span>
              <button
                type="button"
                onClick={() => {
                  if (window.confirm('确定清空全部查询历史？')) clearHistory()
                }}
                disabled={history.length === 0}
                className="flex items-center gap-1 rounded px-1 text-[10px] text-muted transition-colors hover:text-danger disabled:opacity-40"
              >
                <Trash2 size={10} />
                清空
              </button>
            </div>
            <div className="border-b border-line px-2 py-1.5">
              <input
                value={historyQuery}
                onChange={(event) => setHistoryQuery(event.target.value)}
                placeholder="搜索 SQL 或连接名"
                spellCheck={false}
                className="h-6 w-full rounded border border-line bg-canvas px-2 text-[11px] text-ink placeholder:text-muted/50 focus:border-brand/50 focus:outline-none"
              />
            </div>
            <div className="max-h-64 overflow-y-auto">
              {filteredHistory.length === 0 && (
                <p className="px-2 py-3 text-[11px] text-muted/70">
                  {history.length === 0 ? '暂无记录' : '没有匹配的记录'}
                </p>
              )}
              {filteredHistory.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  onClick={() => {
                    applyHistory(entry.sql)
                    setHistoryOpen(false)
                  }}
                  className="block w-full border-b border-line/50 px-2 py-1.5 text-left transition-colors hover:bg-panel-soft"
                  title={entry.sql}
                >
                  <span className="flex items-center justify-between gap-2 text-[10px] text-muted/60">
                    <span className="truncate">{entry.connectionName}</span>
                    <span className="shrink-0">
                      {new Date(entry.at).toLocaleString('zh-CN', {
                        month: '2-digit',
                        day: '2-digit',
                        hour: '2-digit',
                        minute: '2-digit'
                      })}
                    </span>
                  </span>
                  <span className="mt-0.5 block truncate font-mono text-[11px] text-muted">
                    {entry.sql}
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {tab.writeNotice && (
        <p className="border-b border-brand/20 bg-brand/10 px-3 py-1.5 text-[11px] text-brand">
          {tab.writeNotice}
        </p>
      )}

      <div className="min-h-0 flex-1">
        <SqlEditor
          value={tab.sql}
          onChange={(value) => updateSql(tab.id, value)}
          onRun={handleRun}
          onSelectionChange={(selection) => updateSelection(tab.id, selection)}
        />
      </div>

      <div className="flex h-[45%] min-h-[140px] flex-col border-t border-line bg-canvas">
        {tab.error && (
          <p className="border-b border-danger/20 bg-danger/10 px-3 py-2 text-[11px] text-danger">{tab.error}</p>
        )}

        {!tab.error && !result && (
          <div className="flex flex-1 items-center justify-center text-[11px] text-muted/60">
            {tab.running ? '执行中…' : '执行查询后在此显示结果'}
          </div>
        )}

        {!tab.error && result && (
          <>
            <div className="min-h-0 flex-1 overflow-auto">
              <table className="min-w-full border-collapse text-[12px]">
                <thead className="sticky top-0 z-10 bg-panel-soft">
                  <tr>
                    {result.columns.map((column) => (
                      <th
                        key={column}
                        className="whitespace-nowrap border-b border-line px-3 py-1.5 text-left font-medium text-muted"
                      >
                        {column}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {result.rows.map((row, rowIndex) => (
                    <tr key={rowIndex} className="border-b border-line/40 hover:bg-panel-soft/40">
                      {row.map((cell, cellIndex) => (
                        <td
                          key={cellIndex}
                          className={`whitespace-nowrap px-3 py-1 ${
                            cell === null ? 'text-muted/50' : 'text-ink'
                          }`}
                        >
                          {formatCell(cell)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex h-7 shrink-0 items-center gap-3 border-t border-line px-3 text-[11px] text-muted">
              <span>
                {result.rows.length} 行{result.truncated ? ` / 共 ${result.rowCount} 行` : ''}
              </span>
              <span>{result.durationMs}ms</span>
              {result.truncated && <span className="text-warn">已截断至 500 行</span>}
              {notice && <span className="ml-auto truncate text-muted/80">{notice}</span>}
            </div>
          </>
        )}
      </div>

      {pendingWrite && (
        <div className="absolute inset-0 z-30 flex items-center justify-center bg-black/60 p-6">
          <div className="w-full max-w-lg rounded-lg border border-line bg-panel shadow-2xl">
            <div className="border-b border-line px-4 py-2.5">
              <p className="text-[13px] text-ink">确认执行写操作</p>
              <p className="mt-0.5 text-[11px] text-muted">
                {tab.connectionName} · {writeKindLabel} · 预估影响 {pendingWrite.estimatedRows ?? '无法预估'} 行
              </p>
            </div>

            <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all border-b border-line bg-canvas px-4 py-3 font-mono text-[11px] leading-5 text-ink">
              {pendingWrite.statement}
            </pre>

            <div className="px-4 py-3">
              <p className="text-[11px] text-muted">
                输入连接名 <span className="text-ink">{tab.connectionName}</span> 以确认
              </p>
              <input
                value={confirmText}
                onChange={(event) => setConfirmText(event.target.value)}
                autoFocus
                spellCheck={false}
                placeholder={tab.connectionName}
                className="mt-1.5 w-full rounded border border-line bg-canvas px-2 py-1.5 font-mono text-[12px] text-ink placeholder:text-muted/40 focus:border-brand/50 focus:outline-none"
              />
              {tab.readonly && (
                <p className="mt-2 text-[11px] text-danger">该连接为只读，写操作会被拒绝。</p>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-line px-4 py-2">
              <button
                type="button"
                onClick={() => cancelWrite(tab.id)}
                className="rounded px-2.5 py-1 text-[11px] text-muted transition-colors hover:text-ink"
              >
                取消
              </button>
              <button
                type="button"
                disabled={!confirmMatched || tab.writeBusy}
                onClick={() => void confirmWrite(tab.id, confirmText)}
                className="rounded bg-brand px-3 py-1 text-[11px] font-medium text-[#04331c] transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {tab.writeBusy ? '执行中…' : '确认执行'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
