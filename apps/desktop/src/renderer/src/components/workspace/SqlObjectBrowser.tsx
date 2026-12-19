import {
  ChevronDown,
  ChevronRight,
  Code2,
  Eye,
  FolderTree,
  Loader2,
  RefreshCw,
  Search,
  Table2,
  X
} from 'lucide-react'
import { useEffect, useState } from 'react'
import type { SqlObjectColumn, SqlObjectNamespace, SqlObjectTable } from '@shared/api'
import { buildSelectSql, namespaceLabel, type SqlDialect } from '../../lib/sql-objects'

interface SqlObjectBrowserProps {
  connectionId: string
  dialect: SqlDialect
  onClose: () => void
  onInsert: (sql: string) => void
}

export function SqlObjectBrowser({
  connectionId,
  dialect,
  onClose,
  onInsert
}: SqlObjectBrowserProps) {
  const [namespaces, setNamespaces] = useState<SqlObjectNamespace[]>([])
  const [namespace, setNamespace] = useState('')
  const [tables, setTables] = useState<SqlObjectTable[]>([])
  const [tableQuery, setTableQuery] = useState('')
  const [expanded, setExpanded] = useState<string | null>(null)
  const [columns, setColumns] = useState<Record<string, SqlObjectColumn[]>>({})
  const [loadingNamespaces, setLoadingNamespaces] = useState(false)
  const [loadingTables, setLoadingTables] = useState(false)
  const [loadingColumns, setLoadingColumns] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    void loadNamespaces()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connectionId, dialect])

  async function loadTables(target: string): Promise<void> {
    if (!target) {
      setTables([])
      return
    }
    setLoadingTables(true)
    setTables([])
    setExpanded(null)
    setColumns({})
    setError(null)
    try {
      const items = await window.api.sqlObjects.tables({ connectionId, namespace: target })
      setTables(items)
    } catch (cause) {
      setTables([])
      setError(cause instanceof Error ? cause.message : '加载表失败')
    } finally {
      setLoadingTables(false)
    }
  }

  async function loadNamespaces(): Promise<void> {
    setLoadingNamespaces(true)
    setError(null)
    try {
      const items = await window.api.sqlObjects.namespaces({ connectionId })
      setNamespaces(items)
      const current = items.find((item) => item.isCurrent)?.name ?? items[0]?.name ?? ''
      setNamespace(current)
      await loadTables(current)
    } catch (cause) {
      setNamespaces([])
      setTables([])
      setNamespace('')
      setError(cause instanceof Error ? cause.message : '加载命名空间失败')
    } finally {
      setLoadingNamespaces(false)
    }
  }

  async function toggleTable(name: string): Promise<void> {
    if (expanded === name) {
      setExpanded(null)
      return
    }

    setExpanded(name)
    if (columns[name]) return

    setLoadingColumns(name)
    setError(null)
    try {
      const items = await window.api.sqlObjects.columns({ connectionId, namespace, table: name })
      setColumns((previous) => ({ ...previous, [name]: items }))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '加载列失败')
    } finally {
      setLoadingColumns(null)
    }
  }

  const filteredTables = tables.filter((table) =>
    table.name.toLowerCase().includes(tableQuery.trim().toLowerCase())
  )

  return (
    <aside aria-label="对象浏览" className="flex h-full min-h-0 flex-col overflow-hidden rounded-2xl border border-line bg-panel shadow-[var(--app-shadow-pop)]">
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-line px-3">
        <span className="flex items-center gap-1.5 text-[12px] font-medium text-ink">
          <FolderTree size={12} className="text-muted" />
          对象
        </span>
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={() => void loadNamespaces()}
            disabled={loadingNamespaces}
            title="刷新"
            aria-label="刷新对象"
            className="grid h-6 w-6 place-items-center rounded text-muted transition-colors hover:bg-panel-soft hover:text-ink disabled:opacity-40"
          >
            <RefreshCw size={11} className={loadingNamespaces ? 'animate-spin' : ''} />
          </button>
          <button
            type="button"
            onClick={onClose}
            title="关闭对象浏览器"
            aria-label="关闭对象浏览器"
            className="grid h-6 w-6 place-items-center rounded text-muted transition-colors hover:bg-panel-soft hover:text-ink"
          >
            <X size={12} />
          </button>
        </div>
      </div>

      <div className="shrink-0 border-b border-line px-3 py-2">
        <span className="block text-[12px] text-muted">{namespaceLabel(dialect)}</span>
        <select
          value={namespace}
          onChange={(event) => {
            const next = event.target.value
            setNamespace(next)
            void loadTables(next)
          }}
          disabled={loadingNamespaces || namespaces.length === 0}
          className="field mt-1 h-7 w-full px-1 text-[12px]"
          aria-label={namespaceLabel(dialect)}
        >
          {namespaces.length === 0 && (
            <option value="">{loadingNamespaces ? '加载中…' : '无可用命名空间'}</option>
          )}
          {namespaces.map((item) => (
            <option key={item.name} value={item.name}>
              {item.name}
              {item.isCurrent ? '（当前）' : ''}
            </option>
          ))}
        </select>
      </div>

      <div className="shrink-0 border-b border-line px-2.5 py-2">
        <div className="relative">
          <Search
            size={11}
            className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-muted"
          />
          <input
            value={tableQuery}
            onChange={(event) => setTableQuery(event.target.value)}
            placeholder="搜索表 / 视图"
            spellCheck={false}
            className="field h-7 pl-7 text-[12px]"
          />
        </div>
      </div>

      {error && (
        <p className="shrink-0 border-b border-line bg-danger/10 px-3 py-1.5 text-[12px] leading-4 text-danger">
          {error}
        </p>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto p-1">
        {loadingTables && (
          <p className="flex items-center gap-1.5 px-2 py-4 text-[12px] text-muted">
            <Loader2 size={11} className="animate-spin" />
            加载表…
          </p>
        )}
        {!loadingTables && filteredTables.length === 0 && (
          <p className="px-2 py-4 text-center text-[12px] text-muted">
            {tables.length === 0 ? '该命名空间暂无表' : '没有匹配的表'}
          </p>
        )}
        {!loadingTables &&
          filteredTables.map((table) => (
            <div key={table.name}>
              <div
                className={`group flex items-center rounded-lg transition-colors ${
                  expanded === table.name ? 'bg-panel-soft' : 'hover:bg-panel-soft/60'
                }`}
              >
                <button
                  type="button"
                  onClick={() => void toggleTable(table.name)}
                  onDoubleClick={() =>
                    onInsert(buildSelectSql(namespace, table.name, dialect))
                  }
                  className="flex min-w-0 flex-1 items-center gap-1.5 px-2 py-1.5 text-left"
                  title="单击查看列，双击生成 SELECT"
                >
                  {expanded === table.name ? (
                    <ChevronDown size={10} className="shrink-0 text-muted" />
                  ) : (
                    <ChevronRight size={10} className="shrink-0 text-muted" />
                  )}
                  {table.type === 'view' ? (
                    <Eye size={11} className="shrink-0 text-muted" />
                  ) : (
                    <Table2 size={11} className="shrink-0 text-muted" />
                  )}
                  <span className="truncate text-[12px] text-ink">{table.name}</span>
                  {table.type === 'view' && (
                    <span className="shrink-0 rounded bg-panel-soft px-1 text-[12px] uppercase tracking-wide text-muted">
                      VIEW
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => onInsert(buildSelectSql(namespace, table.name, dialect))}
                  title="生成 SELECT"
                  aria-label={`生成 ${table.name} 的 SELECT`}
                  className="mr-1 grid h-5 w-5 shrink-0 place-items-center rounded text-muted opacity-0 transition-opacity hover:bg-panel hover:text-brand group-hover:opacity-100"
                >
                  <Code2 size={11} />
                </button>
              </div>

              {expanded === table.name && (
                <div className="ml-4 border-l border-line pl-2">
                  {loadingColumns === table.name && (
                    <p className="flex items-center gap-1 py-1 text-[12px] text-muted">
                      <Loader2 size={9} className="animate-spin" />
                      加载列…
                    </p>
                  )}
                  {loadingColumns !== table.name && columns[table.name]?.length === 0 && (
                    <p className="py-1 text-[12px] text-muted">无列信息</p>
                  )}
                  {columns[table.name]?.map((column) => (
                    <div
                      key={column.name}
                      className="flex items-center gap-1 py-0.5 text-[12px]"
                      title={`${column.name} · ${column.type}`}
                    >
                      <span className="min-w-0 truncate font-mono text-ink">{column.name}</span>
                      <span className="min-w-0 truncate text-muted">{column.type}</span>
                      {column.primaryKey && (
                        <span className="shrink-0 rounded bg-warn/10 px-1 text-[12px] font-medium text-warn">
                          PK
                        </span>
                      )}
                      {column.nullable && (
                        <span className="shrink-0 text-[12px] text-muted">NULL</span>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
      </div>

      <p className="shrink-0 border-t border-line px-3 py-1.5 text-[12px] text-muted">
        单击查看列，双击生成 SELECT
      </p>
    </aside>
  )
}
