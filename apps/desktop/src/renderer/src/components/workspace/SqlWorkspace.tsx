import { createPortal } from 'react-dom'
import {
  AlertCircle,
  AlignLeft,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  BarChart3,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  Database,
  Download,
  Filter,
  FolderTree,
  History,
  Loader2,
  MoreHorizontal,
  Eye,
  Maximize2,
  Minimize2,
  Play,
  Plus,
  Search,
  ShieldAlert,
  Sparkles,
  Star,
  Table2,
  Trash2,
  X
} from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import type { ChartSpec, ExportFormat, QueryCell } from '@shared/api'
import { filterHistory } from '../../lib/history'
import { applyResultView, isPageableSql, type ResultFilterOperator } from '../../lib/result-view'
import { formatSql } from '../../lib/sql-format'
import { splitSqlStatements } from '../../lib/sql-split'
import { useDashboardStore } from '../../stores/dashboard.store'
import { useWorkspaceStore, type SqlTab } from '../../stores/workspace.store'
import { ResultChart } from './ResultChart'
import { SqlEditor } from './SqlEditor'
import { SqlObjectBrowser } from './SqlObjectBrowser'
import { SqlOptimizePanel } from './SqlOptimizePanel'
import { SqlSnippetPanel } from './SqlSnippetPanel'
import { ActionMenu } from '../layout/ActionMenu'
import { CellValueDialog } from './CellValueDialog'
import { ErrorNotice } from '../layout/ErrorNotice'
import { confirmAction, notify } from '../../lib/feedback'
import { useConnectionStore } from '../../stores/connection.store'
import type { HistoryEntry } from '../../lib/history'

interface SqlWorkspaceProps {
  tab: SqlTab
  active?: boolean
}

const RESULT_HEIGHT_KEY = 'ops:sql-result-height:v1'
const DEFAULT_RESULT_HEIGHT = 45
const MIN_RESULT_HEIGHT = 20
const MAX_RESULT_HEIGHT = 80

function clampResultHeight(value: number): number {
  return Math.min(MAX_RESULT_HEIGHT, Math.max(MIN_RESULT_HEIGHT, value))
}

function readResultHeight(): number {
  if (typeof localStorage === 'undefined') return DEFAULT_RESULT_HEIGHT
  const parsed = Number(localStorage.getItem(RESULT_HEIGHT_KEY))
  return Number.isFinite(parsed) && parsed > 0 ? clampResultHeight(parsed) : DEFAULT_RESULT_HEIGHT
}

function persistResultHeight(value: number): void {
  try {
    localStorage.setItem(RESULT_HEIGHT_KEY, String(Math.round(value)))
  } catch {
    // 隐私模式或容量不足时只保留当前会话
  }
}

function formatCell(value: QueryCell): string {
  return value === null ? 'NULL' : String(value)
}

export function SqlWorkspace({ tab, active = true }: SqlWorkspaceProps) {
  const connection = useConnectionStore((s) => s.items.find((item) => item.id === tab.connectionId))
  const updateSql = useWorkspaceStore((s) => s.updateSql)
  const updateSelection = useWorkspaceStore((s) => s.updateSelection)
  const run = useWorkspaceStore((s) => s.run)
  const history = useWorkspaceStore((s) => s.history)
  const clearHistory = useWorkspaceStore((s) => s.clearHistory)
  const duplicateSqlTab = useWorkspaceStore((s) => s.duplicateSqlTab)
  const confirmWrite = useWorkspaceStore((s) => s.confirmWrite)
  const cancelWrite = useWorkspaceStore((s) => s.cancelWrite)
  const setResultView = useWorkspaceStore((s) => s.setResultView)
  const setChartSpec = useWorkspaceStore((s) => s.setChartSpec)
  const setSort = useWorkspaceStore((s) => s.setSort)
  const setFilter = useWorkspaceStore((s) => s.setFilter)
  const selectCell = useWorkspaceStore((s) => s.selectCell)
  const selectScriptResult = useWorkspaceStore((s) => s.selectScriptResult)
  const fetchPage = useWorkspaceStore((s) => s.fetchPage)
  const openSqlOptimization = useWorkspaceStore((s) => s.openSqlOptimization)
  const closeSqlOptimization = useWorkspaceStore((s) => s.closeSqlOptimization)
  const saveDashboardWidget = useDashboardStore((s) => s.saveWidget)

  const [historyOpen, setHistoryOpen] = useState(false)
  const [historyQuery, setHistoryQuery] = useState('')
  const [allHistory, setAllHistory] = useState(false)
  const [cellValue, setCellValue] = useState<{ value: QueryCell; label: string } | null>(null)
  const [objectsOpen, setObjectsOpen] = useState(false)
  const [snippetsOpen, setSnippetsOpen] = useState(false)
  const setNotice = (message: string | null, kind: 'success' | 'error' = 'success'): void => { if (message) notify(message, kind) }
  const [confirmText, setConfirmText] = useState('')
  const containerRef = useRef<HTMLDivElement>(null)
  const toolbarRef = useRef<HTMLDivElement>(null)
  const objectsPanelRef = useRef<HTMLDivElement>(null)
  const historyPanelRef = useRef<HTMLDivElement>(null)
  const [popoverBounds, setPopoverBounds] = useState({ top: 0, height: 0 })
  const [resultHeight, setResultHeight] = useState(readResultHeight)
  const resultHeightRef = useRef(resultHeight)
  const dragRef = useRef<{ startY: number; startHeight: number; height: number } | null>(null)

  useLayoutEffect(() => {
    const container = containerRef.current
    const toolbar = toolbarRef.current
    if (!active || (!objectsOpen && !historyOpen) || !container || !toolbar) return
    const measure = (): void => {
      const top = toolbar.offsetHeight + 6
      setPopoverBounds({ top, height: Math.max(0, container.clientHeight - top - 6) })
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(container)
    observer.observe(toolbar)
    return () => observer.disconnect()
  }, [active, objectsOpen, historyOpen])

  useEffect(() => {
    if (!active) {
      setObjectsOpen(false)
      setHistoryOpen(false)
      return
    }
    if (!objectsOpen && !historyOpen) return
    const dismiss = (event: PointerEvent): void => {
      const target = event.target
      if (!(target instanceof Element) || target.closest('[aria-modal="true"], .dialog-backdrop')) return
      if (objectsOpen && !objectsPanelRef.current?.contains(target) &&
          !containerRef.current?.querySelector('[data-sql-popover-trigger="objects"]')?.contains(target)) {
        setObjectsOpen(false)
      }
      if (historyOpen && !historyPanelRef.current?.contains(target) &&
          !target.closest('[data-sql-popover-trigger="history"]')) {
        setHistoryOpen(false)
      }
    }
    document.addEventListener('pointerdown', dismiss, true)
    return () => document.removeEventListener('pointerdown', dismiss, true)
  }, [active, objectsOpen, historyOpen])

  function toggleHistory(): void {
    setHistoryOpen((open) => !open)
    setObjectsOpen(false)
    setSnippetsOpen(false)
    closeSqlOptimization(tab.id)
  }

  useEffect(() => {
    if (!active || (!historyOpen && !objectsOpen && !snippetsOpen && !tab.optimizationOpen)) return
    const key = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.isComposing || document.querySelector('[aria-modal="true"]')) return
      event.preventDefault(); event.stopImmediatePropagation()
      setHistoryOpen(false); setObjectsOpen(false); setSnippetsOpen(false); closeSqlOptimization(tab.id)
      containerRef.current?.querySelector<HTMLButtonElement>('[aria-label="更多"]')?.focus()
    }
    document.addEventListener('keydown', key, true)
    return () => document.removeEventListener('keydown', key, true)
  }, [active, historyOpen, objectsOpen, snippetsOpen, tab.optimizationOpen, tab.id, closeSqlOptimization])

  function applyResultHeight(value: number): void {
    const next = clampResultHeight(value)
    resultHeightRef.current = next
    setResultHeight(next)
  }

  function toggleResultHeight(): void {
    const next = resultHeight >= 65 ? DEFAULT_RESULT_HEIGHT : 72
    applyResultHeight(next)
    persistResultHeight(next)
  }

  function handleResizeStart(event: ReactPointerEvent<HTMLDivElement>): void {
    if (event.button !== 0) return
    const container = containerRef.current
    if (!container) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    dragRef.current = {
      startY: event.clientY,
      startHeight: resultHeightRef.current,
      height: container.clientHeight || 1
    }
  }

  function handleResizeMove(event: ReactPointerEvent<HTMLDivElement>): void {
    const drag = dragRef.current
    if (!drag) return
    const delta = ((drag.startY - event.clientY) / drag.height) * 100
    applyResultHeight(drag.startHeight + delta)
  }

  function handleResizeEnd(event: ReactPointerEvent<HTMLDivElement>): void {
    if (!dragRef.current) return
    dragRef.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    persistResultHeight(resultHeightRef.current)
  }

  const filteredHistory = filterHistory(allHistory ? history : history.filter((entry) => entry.connectionId === tab.connectionId), historyQuery)
  const result = tab.result
  const pendingWrite = tab.pendingWrite

  async function handleSaveChart(spec: ChartSpec): Promise<string> {
    const sql = (tab.lastSql ?? tab.sql).trim()
    if (!sql) return '请先执行查询'
    const saved = await saveDashboardWidget({
      connectionId: tab.connectionId,
      sql,
      chart: spec
    })
    return saved.created ? '已加入仪表盘' : '已更新仪表盘卡片'
  }

  const viewRows = result ? applyResultView(result.columns, result.rows, tab.sort, tab.filter) : []
  const exportRows = viewRows
  const page = result?.page
  const pageable = Boolean(
    page && tab.resultView === 'table' && tab.lastSql && (page.pageable ?? isPageableSql(tab.lastSql))
  )
  const selectedValue = tab.selectedCell
    ? viewRows[tab.selectedCell.row]?.[tab.selectedCell.column]
    : undefined
  const statementCount = splitSqlStatements(tab.sql).length

  async function applyHistoryEntry(entry: HistoryEntry): Promise<void> {
    const hasDraft = tab.sql.trim() !== (tab.lastSql ?? 'SELECT 1;').trim()
    if ((entry.connectionId !== tab.connectionId || hasDraft) && !await confirmAction({ title: '回填查询历史', message: `${entry.connectionId !== tab.connectionId ? `来源连接：${entry.connectionName}\n当前目标：${tab.connectionName}\n不会切换连接。\n` : ''}${hasDraft ? '回填将替换当前编辑内容。' : ''}`, confirmLabel: '回填到当前标签', cancelLabel: '保留当前内容' })) return
    updateSql(tab.id, entry.sql)
    updateSelection(tab.id, '')
    setHistoryOpen(false)
  }

  useEffect(() => {
    setConfirmText('')
  }, [pendingWrite])

  const writeKindLabel =
    pendingWrite?.kind === 'insert' ? 'INSERT' : pendingWrite?.kind === 'update' ? 'UPDATE' : 'DELETE'
  const confirmMatched = confirmText.trim() === tab.connectionName.trim()

  function handleRun(): void {
    void run(tab.id)
  }

  function handleFormat(): void {
    const formatted = formatSql(tab.sql, tab.dialect)
    if (formatted === tab.sql) {
      setNotice('SQL 已是格式化状态')
      return
    }
    updateSql(tab.id, formatted)
    updateSelection(tab.id, '')
    setNotice('已格式化 SQL')
  }

  function toggleSort(column: string): void {
    if (tab.sort?.column !== column) {
      setSort(tab.id, { column, direction: 'asc' })
      return
    }
    setSort(tab.id, tab.sort.direction === 'asc' ? { column, direction: 'desc' } : null)
  }

  function updateFilterColumn(column: string): void {
    if (!column) {
      setFilter(tab.id, null)
      return
    }
    setFilter(tab.id, {
      column,
      operator: tab.filter?.operator ?? 'contains',
      value: tab.filter?.value ?? ''
    })
  }

  function updateFilterOperator(operator: ResultFilterOperator): void {
    if (!tab.filter) return
    setFilter(tab.id, { ...tab.filter, operator })
  }

  function updateFilterValue(value: string): void {
    if (!tab.filter) return
    setFilter(tab.id, { ...tab.filter, value })
  }

  async function copyCell(value: QueryCell): Promise<void> {
    const text = formatCell(value)
    try {
      await navigator.clipboard.writeText(text)
      setNotice('已复制单元格')
    } catch {
      try {
        const helper = document.createElement('textarea')
        helper.value = text
        helper.style.position = 'fixed'
        helper.style.opacity = '0'
        document.body.appendChild(helper)
        helper.select()
        document.execCommand('copy')
        helper.remove()
        setNotice('已复制单元格')
      } catch {
        setNotice('复制失败：剪贴板不可用', 'error')
      }
    }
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
        rows: exportRows
      })
      setNotice(exported.saved ? `已导出：${exported.path}` : null)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '导出失败', 'error')
    }
  }

  return (
    <div ref={containerRef} className="sql-workspace relative flex h-full min-w-0 flex-col">
      <div ref={toolbarRef} className="sql-toolbar relative flex min-h-12 shrink-0 flex-wrap items-center gap-2 bg-panel px-4 pb-1 pt-2">
        <span className={`conn-icon conn-icon-${tab.dialect} h-7 w-7`}>
          <Database size={14} />
        </span>
        <div className="sql-toolbar-heading min-w-0 flex-1" title={`${tab.connectionName} · ${connection?.database || '默认数据库'}`}>
          <div className="flex items-center gap-1.5">
            <span className="truncate text-[13px] font-medium text-ink">{tab.connectionName}</span>
            {connection?.env === 'prod' && <span className="chip chip-danger">生产</span>}
            <span className={`chip ${tab.readonly ? 'chip-success' : 'chip-warn'}`}>
              {tab.readonly ? '只读' : '可写'}
            </span>
          </div>
          <span className="block truncate text-[12px] text-muted">
            {tab.dialect === 'postgres'
              ? 'PostgreSQL'
              : tab.dialect === 'sqlite'
                ? 'SQLite'
                : 'MySQL'}{' '}
            · {connection?.database || '默认数据库'}
          </span>
        </div>

        <div className="sql-toolbar-actions ml-auto flex shrink-0 items-center justify-end gap-0.5">
          <button type="button" data-sql-popover-trigger="objects" aria-expanded={objectsOpen} onClick={() => { setObjectsOpen((open) => !open); setHistoryOpen(false); setSnippetsOpen(false); closeSqlOptimization(tab.id) }} className={`btn btn-ghost ${objectsOpen ? 'is-active' : ''}`}><FolderTree size={14} />对象浏览</button>
          <button type="button" data-sql-popover-trigger="history" aria-expanded={historyOpen} className={`btn btn-ghost sql-extra-action ${historyOpen ? 'is-active' : ''}`} onClick={toggleHistory}><History size={14} />历史</button>
          <ActionMenu label="导出" icon={<Download size={14} />} disabled={!result || exportRows.length === 0}>
            <p className="px-3 py-2 text-[12px] leading-5 text-muted">导出当前已加载{tab.filter ? '并筛选后的' : '的'} {exportRows.length} 行，不包含未加载页面。</p>
            <button type="button" onClick={() => void handleExport('csv')}>导出 CSV · {exportRows.length} 行</button>
            <button type="button" onClick={() => void handleExport('json')}>导出 JSON · {exportRows.length} 行</button>
          </ActionMenu>
          <ActionMenu label="更多" icon={<MoreHorizontal size={14} />}>
            <button type="button" onClick={() => duplicateSqlTab(tab.id)}><Plus size={14} />新建查询标签</button>
            <button type="button" onClick={handleFormat}><AlignLeft size={14} />格式化 SQL</button>
            <button type="button" onClick={() => { setSnippetsOpen(!snippetsOpen); setHistoryOpen(false); setObjectsOpen(false); closeSqlOptimization(tab.id) }}><Star size={14} />收藏与模板</button>
            <button type="button" data-sql-popover-trigger="history" onClick={toggleHistory}><History size={14} />查询历史</button>
            {tab.dialect !== 'sqlite' && <button type="button" disabled={!tab.sql.trim()} onClick={() => { setObjectsOpen(false); setHistoryOpen(false); if (tab.optimizationOpen) closeSqlOptimization(tab.id); else openSqlOptimization(tab.id) }}><Sparkles size={14} />执行计划与优化</button>}
          </ActionMenu>
          <button type="button" onClick={handleRun} disabled={tab.running || tab.paging || !tab.sql.trim()} className="btn btn-primary ml-1" title="执行编辑器中的全部 SQL · Ctrl + Enter">
            {tab.running ? <Loader2 size={14} className="animate-spin" /> : <Play size={14} />}
            {tab.running ? '执行中…' : statementCount > 1 ? '执行脚本' : '执行'}
          </button>
        </div>

        {tab.optimizationOpen && (
          <SqlOptimizePanel tab={tab} onClose={() => closeSqlOptimization(tab.id)} />
        )}

        {snippetsOpen && (
          <SqlSnippetPanel
            dialect={tab.dialect}
            currentSql={tab.sql}
            onApply={(sql) => {
              updateSql(tab.id, sql)
              updateSelection(tab.id, '')
              setSnippetsOpen(false)
              setNotice('已应用 SQL')
            }}
            onClose={() => setSnippetsOpen(false)}
          />
        )}
      </div>

      {objectsOpen && (
        <div
          ref={objectsPanelRef}
          className="absolute left-3 z-30 w-[min(288px,calc(100%-24px))]"
          style={{ top: popoverBounds.top, height: Math.min(480, popoverBounds.height) }}
        >
          <SqlObjectBrowser
            connectionId={tab.connectionId}
            dialect={tab.dialect}
            onClose={() => setObjectsOpen(false)}
            onInsert={(sql) => {
              updateSql(tab.id, sql)
              updateSelection(tab.id, '')
              setObjectsOpen(false)
              setNotice('已生成查询')
            }}
          />
        </div>
      )}

      {historyOpen && (
        <div
          ref={historyPanelRef}
          role="region"
          aria-label="查询历史"
          className="absolute right-3 z-30 flex w-[min(420px,calc(100%-24px))] flex-col overflow-hidden rounded-2xl border border-line bg-panel shadow-[var(--app-shadow-pop)]"
          style={{ top: popoverBounds.top, maxHeight: popoverBounds.height }}
        >
          <div className="flex shrink-0 items-center justify-between border-b border-line px-3 py-2">
            <span className="text-[12px] font-medium text-ink">
              查询历史 <span className="font-normal text-muted">· {history.length} 条</span>
            </span>
            <button
              type="button"
              onClick={async () => {
                if (await confirmAction({ title: '清空查询历史？', message: '将清空所有连接的查询历史，现有编辑内容不会改变。', confirmLabel: '清空历史', danger: true })) clearHistory()
              }}
              disabled={history.length === 0}
              className="btn btn-ghost h-6 px-1.5 text-[12px] hover:text-danger"
            >
              <Trash2 size={10} />
              清空
            </button>
          </div>
          <div className="shrink-0 border-b border-line px-2.5 py-2">
            <label className="mb-2 flex items-center gap-2 text-[12px] text-muted"><input type="checkbox" checked={allHistory} onChange={(event) => setAllHistory(event.target.checked)} />显示所有连接的历史</label>
            <div className="relative">
              <Search
                size={11}
                className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-muted"
              />
              <input
                value={historyQuery}
                onChange={(event) => setHistoryQuery(event.target.value)}
                placeholder="搜索 SQL 或连接名"
                spellCheck={false}
                className="field h-7 pl-7 text-[12px]"
              />
            </div>
          </div>
          <div className="min-h-0 max-h-64 overflow-y-auto p-1">
            {filteredHistory.length === 0 && (
              <p className="px-2 py-4 text-center text-[12px] text-muted">
                {history.length === 0 ? '暂无记录' : '没有匹配的记录'}
              </p>
            )}
            {filteredHistory.map((entry) => (
              <button
                key={entry.id}
                type="button"
                onClick={() => void applyHistoryEntry(entry)}
                className="block w-full rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-panel-soft"
                title={entry.sql}
              >
                <span className="flex items-center justify-between gap-2 text-[12px] text-muted">
                  <span className="truncate">{entry.connectionName}</span>
                  <span className="flex shrink-0 items-center gap-1">
                    <Clock size={9} />
                    {new Date(entry.at).toLocaleString('zh-CN', {
                      month: '2-digit',
                      day: '2-digit',
                      hour: '2-digit',
                      minute: '2-digit'
                    })}
                  </span>
                </span>
                <span className="mt-0.5 block truncate font-mono text-[12px] text-muted">
                  {entry.sql}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      {tab.writeNotice && (
        <p className="flex shrink-0 items-center gap-1.5 border-b border-success/20 bg-success/10 px-3 py-1.5 text-[12px] text-success">
          <CheckCircle2 size={12} />
          {tab.writeNotice}
        </p>
      )}

      <div className="mx-3 mb-1 min-h-0 flex-1 overflow-hidden rounded-[20px] border border-line/70 bg-panel-inset transition-[border-color,box-shadow] focus-within:border-[var(--app-brand-focus)] focus-within:shadow-[0_0_0_3px_color-mix(in_oklab,var(--app-brand)_9%,transparent)]">
        <SqlEditor
          active={active}
          dialect={tab.dialect}
          value={tab.sql}
          onChange={(value) => updateSql(tab.id, value)}
          onRun={handleRun}
          onSelectionChange={(selection) => updateSelection(tab.id, selection)}
        />
      </div>

      <div
        role="separator"
        aria-orientation="horizontal"
        title="拖动调整结果区高度，双击还原"
        className="group relative z-10 flex h-2 shrink-0 touch-none cursor-row-resize items-center justify-center bg-panel"
        onPointerDown={handleResizeStart}
        onPointerMove={handleResizeMove}
        onPointerUp={handleResizeEnd}
        onPointerCancel={handleResizeEnd}
        onDoubleClick={() => {
          applyResultHeight(DEFAULT_RESULT_HEIGHT)
          persistResultHeight(DEFAULT_RESULT_HEIGHT)
        }}
      >
        <span className="h-px w-full bg-transparent transition-colors group-hover:bg-brand/30" />
        <span className="pointer-events-none absolute h-1 w-8 rounded-full bg-line-strong transition-colors group-hover:bg-brand/60" />
      </div>

      <div
        className="mx-3 mb-3 flex min-h-[150px] shrink-0 flex-col overflow-hidden rounded-[22px] border border-line/80 bg-panel"
        style={{ height: `${resultHeight}%` }}
      >
        <div className="flex h-10 shrink-0 items-center gap-2 border-b border-line/70 bg-panel px-3">
          <Table2 size={13} className="text-muted" />
          <span className="text-[12px] font-medium text-ink">结果</span>
          {tab.scriptResults && (
            <>
              <select
                value={tab.scriptIndex ?? 0}
                onChange={(event) => selectScriptResult(tab.id, Number(event.target.value))}
                title="选择脚本语句结果"
                className="field h-6 w-32 px-1 text-[12px]"
              >
                {tab.scriptResults.map((item, index) => (
                  <option key={index} value={index} disabled={item.skipped}>
                    语句 {index + 1}
                    {item.error ? '（失败）' : item.skipped ? '（跳过）' : ''}
                  </option>
                ))}
              </select>
              <span className="chip">{tab.scriptResults.length} 条</span>
            </>
          )}
          {result && (
            <>
              <span className="chip">{result.rows.length} 行</span>
              <span className="chip">{result.durationMs}ms</span>
              {result.truncated && (
                <span className="chip chip-warn">
                  {page && pageable ? `每页 ${page.limit} 行` : '已截断至 500 行'}
                </span>
              )}
              <div className="ml-1 flex items-center gap-0.5 rounded-md border border-line bg-panel-soft p-0.5">
                <button
                  type="button"
                  onClick={() => setResultView(tab.id, 'table')}
                  className={`flex h-6 items-center gap-1 rounded px-1.5 text-[12px] transition-colors ${
                    tab.resultView === 'table'
                      ? 'bg-panel text-brand shadow-sm'
                      : 'text-muted hover:text-ink'
                  }`}
                >
                  <Table2 size={11} />
                  表格
                </button>
                <button
                  type="button"
                  onClick={() => setResultView(tab.id, 'chart')}
                  className={`flex h-6 items-center gap-1 rounded px-1.5 text-[12px] transition-colors ${
                    tab.resultView === 'chart'
                      ? 'bg-panel text-brand shadow-sm'
                      : 'text-muted hover:text-ink'
                  }`}
                >
                  <BarChart3 size={11} />
                  图表
                </button>
              </div>
              <button
                type="button"
                disabled={!tab.selectedCell || selectedValue === undefined}
                onClick={() => { if (tab.selectedCell && selectedValue !== undefined) setCellValue({ value: selectedValue, label: result.columns[tab.selectedCell.column] }) }}
                title="查看选中单元格完整值"
                aria-label="查看选中单元格完整值"
                className="icon-btn"
              ><Eye size={14} /></button>
              <button
                type="button"
                disabled={!tab.selectedCell || selectedValue === undefined}
                onClick={() => {
                  if (selectedValue !== undefined) void copyCell(selectedValue)
                }}
                title="复制选中单元格"
                aria-label="复制选中单元格"
                className="grid h-6 w-6 place-items-center rounded text-muted transition-colors hover:bg-panel-soft hover:text-ink disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Copy size={11} />
              </button>
              <button
                type="button"
                onClick={toggleResultHeight}
                title={resultHeight >= 65 ? '还原结果区高度' : '展开结果区'}
                aria-label={resultHeight >= 65 ? '还原结果区高度' : '展开结果区'}
                className="ml-0.5 grid h-6 w-6 place-items-center rounded text-muted transition-colors hover:bg-panel-soft hover:text-ink"
              >
                {resultHeight >= 65 ? <Minimize2 size={11} /> : <Maximize2 size={11} />}
              </button>
            </>
          )}
        </div>

        {!tab.error && result && tab.resultView === 'table' && (
          <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-1.5 border-b border-line/70 px-3 py-2">
            <Filter size={11} className="shrink-0 text-muted" />
            <select
              value={tab.filter?.column ?? ''}
              onChange={(event) => updateFilterColumn(event.target.value)}
              className="field h-6 w-28 px-1 text-[12px]"
              aria-label="筛选列"
            >
              <option value="">筛选列…</option>
              {result.columns.map((column) => (
                <option key={column} value={column}>
                  {column}
                </option>
              ))}
            </select>
            <select
              value={tab.filter?.operator ?? 'contains'}
              onChange={(event) => updateFilterOperator(event.target.value as ResultFilterOperator)}
              disabled={!tab.filter}
              className="field h-6 w-20 px-1 text-[12px]"
              aria-label="筛选操作符"
            >
              <option value="contains">包含</option>
              <option value="equals">等于</option>
              <option value="notEquals">不等于</option>
              <option value="gt">大于</option>
              <option value="lt">小于</option>
            </select>
            <input
              value={tab.filter?.value ?? ''}
              onChange={(event) => updateFilterValue(event.target.value)}
              disabled={!tab.filter}
              placeholder="筛选当前已加载结果"
              spellCheck={false}
              className="field h-6 w-40 text-[12px]"
              aria-label="筛选值"
            />
            {tab.filter && tab.filter.value.trim() !== '' && (
              <span className="shrink-0 whitespace-nowrap text-[12px] text-muted">
                {viewRows.length}/{result.rows.length} 行
              </span>
            )}
            {tab.filter && (
              <button
                type="button"
                onClick={() => setFilter(tab.id, null)}
                className="btn btn-ghost h-6 px-1.5 text-[12px]"
              >
                <X size={10} />
                清除
              </button>
            )}
          </div>
        )}

        {tab.pagingError && (
          <p className="shrink-0 border-b border-danger/20 bg-danger/10 px-3 py-1.5 text-[12px] text-danger">
            {tab.pagingError}
          </p>
        )}

        {tab.error ? (
          <div className="min-h-0 flex-1 overflow-auto p-3">
            <div className="flex items-start gap-2 rounded-lg border border-danger/25 bg-danger/10 px-3 py-2.5">
              <AlertCircle size={14} className="mt-px shrink-0 text-danger" />
              <div className="min-w-0">
                <p className="text-[12px] font-medium text-danger">执行失败</p>
                <ErrorNotice message={tab.error} />
              </div>
            </div>
          </div>
        ) : !result ? (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1.5 text-center">
            <div
              className={`mb-1.5 grid h-12 w-12 place-items-center rounded-2xl ${
                tab.running ? 'brand-tile' : 'tone-blue'
              }`}
            >
              {tab.running ? <Loader2 size={18} className="animate-spin" /> : <Table2 size={18} />}
            </div>
            <p className="text-body font-medium text-ink">
              {tab.running ? '正在执行查询…' : '运行查询后在此显示结果'}
            </p>
            {!tab.running && (
              <p className="text-[12px] text-muted">
                {tab.sql.trim() ? '按 Ctrl + Enter 或点击右上角「执行」' : '在上方编辑器中输入 SQL'}
              </p>
            )}
          </div>
        ) : tab.resultView === 'chart' && result ? (
          <ResultChart
            result={{ ...result, rows: viewRows, rowCount: viewRows.length }}
            spec={tab.chart}
            onSpecChange={(chart) => setChartSpec(tab.id, chart)}
            onSaveToDashboard={handleSaveChart}
          />
        ) : (
          <>
            <div className="min-h-0 flex-1 overflow-auto">
              <table className="min-w-full border-collapse text-[12px]">
                <thead className="sticky top-0 z-10 bg-panel-soft/90 backdrop-blur-sm">
                  <tr>
                    <th className="w-10 whitespace-nowrap border-b border-line/70 px-3 py-2.5 text-right text-[12px] font-medium text-muted">
                      #
                    </th>
                    {result.columns.map((column) => {
                      const sorted = tab.sort?.column === column
                      const SortIcon = sorted
                        ? tab.sort?.direction === 'asc'
                          ? ArrowUp
                          : ArrowDown
                        : ArrowUpDown
                      return (
                        <th
                          key={column}
                          className="whitespace-nowrap border-b border-line/70 px-3 py-2.5 text-left text-[12px] font-medium text-muted"
                        >
                          <button
                            type="button"
                            onClick={() => toggleSort(column)}
                            title="点击切换排序"
                            className="flex items-center gap-1 transition-colors hover:text-ink"
                          >
                            {column}
                            <SortIcon
                              size={10}
                              className={sorted ? 'text-brand' : 'text-muted'}
                            />
                          </button>
                        </th>
                      )
                    })}
                  </tr>
                </thead>
                <tbody>
                  {viewRows.map((row, rowIndex) => (
                    <tr
                      key={rowIndex}
                      className="border-b border-line/50 transition-colors hover:bg-panel-soft/80"
                    >
                      <td className="px-3 py-[7px] text-right font-mono text-[12px] text-muted">
                        {page ? page.offset + rowIndex + 1 : rowIndex + 1}
                      </td>
                      {row.map((cell, cellIndex) => {
                        const selected =
                          tab.selectedCell?.row === rowIndex &&
                          tab.selectedCell?.column === cellIndex
                        return (
                          <td
                            key={cellIndex}
                            onClick={() => selectCell(tab.id, { row: rowIndex, column: cellIndex })}
                            onDoubleClick={() => void copyCell(cell)}
                            onContextMenu={(event) => { event.preventDefault(); setCellValue({ value: cell, label: result.columns[cellIndex] }) }}
                            tabIndex={0}
                            onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); setCellValue({ value: cell, label: result.columns[cellIndex] }) } }}
                            title="单击选中，双击复制，右键或 Enter 查看完整值"
                            className={`cursor-copy whitespace-nowrap px-3 py-[7px] font-mono transition-colors ${
                              selected
                                ? 'bg-brand-soft text-brand'
                                : cell === null
                                  ? 'italic text-muted'
                                  : 'text-ink'
                            }`}
                          >
                            <span className="block max-w-80 truncate">{cell === '' ? '（空字符串）' : formatCell(cell)}</span>
                          </td>
                        )
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
              {viewRows.length === 0 && (
                <p className="px-3 py-6 text-center text-[12px] text-muted">{tab.filter ? '当前筛选无匹配结果' : '查询成功，未返回记录'}</p>
              )}
            </div>

            <div className="sql-result-footer flex min-h-9 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-t border-line/70 px-3 py-2 text-[12px] text-muted">
              <span className="whitespace-nowrap">
                {page && page.offset > 0
                  ? `第 ${page.offset + 1}–${page.offset + result.rows.length} 行`
                  : `已加载 ${result.rows.length} 行${tab.filter ? ` · 筛选后 ${viewRows.length} 行` : ''}${result.truncated ? ` / 共 ${result.rowCount} 行` : ''}`}
              </span>
              <span className="h-3 w-px bg-line" />
              <span>{result.durationMs}ms</span>
              {result.truncated && (
                <span className="text-warn">
                  {page && pageable ? '还有更多' : '已截断至 500 行'}
                </span>
              )}
              <div className="ml-auto flex items-center gap-1">
                {page && pageable && (
                  <>
                    <button
                      type="button"
                      onClick={() => void fetchPage(tab.id, Math.max(0, page.offset - page.limit))}
                      disabled={page.offset === 0 || tab.paging}
                      className="flex h-6 items-center gap-0.5 rounded-2xl border border-line bg-panel shadow-[var(--app-shadow-card)] px-2 text-[12px] text-muted shadow-[var(--app-shadow-card)] transition-colors hover:bg-panel-soft hover:text-ink disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <ChevronLeft size={10} />
                      上一页
                    </button>
                    <span className="px-1 text-muted">
                      第 {Math.floor(page.offset / page.limit) + 1} 页
                    </span>
                    <button
                      type="button"
                      onClick={() => void fetchPage(tab.id, page.offset + page.limit)}
                      disabled={!page.hasMore || tab.paging}
                      className="flex h-6 items-center gap-0.5 rounded-2xl border border-line bg-panel shadow-[var(--app-shadow-card)] px-2 text-[12px] text-muted shadow-[var(--app-shadow-card)] transition-colors hover:bg-panel-soft hover:text-ink disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      {tab.paging && <Loader2 size={10} className="animate-spin" />}
                      下一页
                      <ChevronRight size={10} />
                    </button>
                  </>
                )}
                {!pageable && <span className="text-muted">{result.columns.length} 列</span>}
              </div>
            </div>
          </>
        )}
      </div>

      {pendingWrite && createPortal(
        <div className="dialog-backdrop">
          <div className="w-full max-w-lg overflow-hidden rounded-2xl border border-line bg-panel shadow-[var(--app-shadow-pop)]">
            <div className="flex items-start gap-3 border-b border-line px-4 py-3.5">
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-warn/10 text-warn">
                <ShieldAlert size={18} />
              </span>
              <div className="min-w-0">
                <p className="text-[12px] font-semibold text-ink">确认执行写操作</p>
                <p className="mt-0.5 text-[12px] text-muted">
                  {tab.connectionName} · {writeKindLabel} · 预估影响{' '}
                  {pendingWrite.estimatedRows ?? '无法预估'} 行
                </p>
              </div>
            </div>

            <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all border-b border-line bg-panel-soft px-4 py-3 font-mono text-[12px] leading-5 text-ink">
              {pendingWrite.statement}
            </pre>

            <div className="px-4 py-3">
              <p className="text-[12px] text-muted">
                输入连接名 <span className="font-medium text-ink">{tab.connectionName}</span> 以确认
              </p>
              <input
                value={confirmText}
                onChange={(event) => setConfirmText(event.target.value)}
                autoFocus
                spellCheck={false}
                placeholder={tab.connectionName}
                className="field mt-2 font-mono"
              />
              {tab.readonly && (
                <p className="mt-2 text-[12px] text-danger">该连接为只读，写操作会被拒绝。</p>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-line bg-panel-soft/40 px-4 py-2.5">
              <button type="button" onClick={() => cancelWrite(tab.id)} className="btn btn-ghost">
                取消
              </button>
              <button
                type="button"
                disabled={!confirmMatched || tab.writeBusy}
                onClick={() => void confirmWrite(tab.id, confirmText)}
                className="btn btn-primary"
              >
                {tab.writeBusy ? '执行中…' : '确认执行'}
              </button>
            </div>
          </div>
        </div>
      , document.body)}

      {cellValue && <CellValueDialog value={cellValue.value} label={cellValue.label} onClose={() => setCellValue(null)} />}
    </div>
  )
}
