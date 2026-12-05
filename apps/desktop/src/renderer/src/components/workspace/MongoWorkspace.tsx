import {
  Boxes,
  Braces,
  Database,
  Download,
  FolderOpen,
  History,
  KeyRound,
  Loader2,
  Play,
  Table2,
  Trash2
} from 'lucide-react'
import { useEffect, useState } from 'react'
import type {
  MongoCollectionInfo,
  MongoDatabaseInfo,
  MongoIndexInfo,
  MongoOperation
} from '@shared/api'
import { useWorkspaceStore, type MongoTab } from '../../stores/workspace.store'
import { CellValueDialog } from './CellValueDialog'
import { notify } from '../../lib/feedback'
import type { QueryCell } from '@shared/api'

const OPERATION_LABEL: Record<MongoOperation, string> = {
  find: 'find',
  aggregate: 'aggregate',
  count: 'count',
  distinct: 'distinct'
}

const INPUT_TEMPLATES: Record<MongoOperation, string> = {
  find: '{}',
  aggregate: '[\n  { "$match": {} }\n]',
  count: '{}',
  distinct: '{}'
}

const PLACEHOLDER: Record<MongoOperation, string> = {
  find: '{ "status": "ok" }',
  aggregate: '[\n  { "$match": {} },\n  { "$limit": 20 }\n]',
  count: '{ "status": "ok" }',
  distinct: '{ "status": "ok" }'
}

interface MongoWorkspaceProps {
  tab: MongoTab
}

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'MongoDB 操作失败'
}

export function MongoWorkspace({ tab }: MongoWorkspaceProps) {
  const updateMongoTab = useWorkspaceStore((s) => s.updateMongoTab)
  const runMongo = useWorkspaceStore((s) => s.runMongo)
  const applyMongoHistory = useWorkspaceStore((s) => s.applyMongoHistory)
  const clearMongoHistory = useWorkspaceStore((s) => s.clearMongoHistory)
  const mongoHistory = useWorkspaceStore((s) => s.mongoHistory)

  const [databases, setDatabases] = useState<MongoDatabaseInfo[]>([])
  const [collections, setCollections] = useState<MongoCollectionInfo[]>([])
  const [indexes, setIndexes] = useState<MongoIndexInfo[]>([])
  const [objectsOpen, setObjectsOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [objectsLoading, setObjectsLoading] = useState(false)
  const [objectError, setObjectError] = useState<string | null>(null)
  const [exportError, setExportError] = useState<string | null>(null)
  const [cellValue, setCellValue] = useState<{ value: QueryCell; label: string } | null>(null)

  const histories = mongoHistory.filter((item) => item.connectionId === tab.connectionId)

  useEffect(() => {
    let alive = true
    setObjectsLoading(true)
    setObjectError(null)
    window.api.mongodb
      .databases({ connectionId: tab.connectionId })
      .then((items) => {
        if (!alive) return
        setDatabases(items)
        if (!tab.database && items[0]) {
          updateMongoTab(tab.id, { database: items[0].name })
        }
      })
      .catch((error) => {
        if (alive) setObjectError(toMessage(error))
      })
      .finally(() => {
        if (alive) setObjectsLoading(false)
      })
    return () => {
      alive = false
    }
    // 仅连接变化时重新拉取数据库
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab.connectionId])

  useEffect(() => {
    if (!tab.database) {
      setCollections([])
      return
    }
    let alive = true
    setObjectError(null)
    window.api.mongodb
      .collections({ connectionId: tab.connectionId, database: tab.database })
      .then((items) => {
        if (!alive) return
        setCollections(items)
        if (items.length > 0 && !items.some((item) => item.name === tab.collection)) {
          updateMongoTab(tab.id, { collection: items[0].name })
        }
      })
      .catch((error) => {
        if (alive) setObjectError(toMessage(error))
      })
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab.connectionId, tab.database])

  async function loadIndexes(): Promise<void> {
    if (!tab.database || !tab.collection) return
    setObjectError(null)
    try {
      const items = await window.api.mongodb.indexes({
        connectionId: tab.connectionId,
        database: tab.database,
        collection: tab.collection
      })
      setIndexes(items)
    } catch (error) {
      setObjectError(toMessage(error))
    }
  }

  function changeOperation(operation: MongoOperation): void {
    const current = tab.input.trim()
    const shouldTemplate =
      !current || current === INPUT_TEMPLATES[tab.operation] || current === '{}'
    updateMongoTab(tab.id, {
      operation,
      ...(shouldTemplate ? { input: INPUT_TEMPLATES[operation] } : {})
    })
  }

  function selectDatabase(name: string): void {
    updateMongoTab(tab.id, { database: name, collection: '' })
    setIndexes([])
  }

  function selectCollection(name: string): void {
    updateMongoTab(tab.id, { collection: name })
    setIndexes([])
  }

  async function exportJson(): Promise<void> {
    if (!tab.result) return
    setExportError(null)
    try {
      const exported = await window.api.mongodb.exportJson({
        defaultName: `${tab.connectionName}-${tab.database}-${tab.collection}`,
        json: tab.result.json
      })
      if (exported.saved) notify('已导出 MongoDB JSON 结果')
    } catch (error) {
      setExportError(toMessage(error))
    }
  }

  async function exportCsv(): Promise<void> {
    if (!tab.result) return
    setExportError(null)
    try {
      const exported = await window.api.query.exportResult({
        defaultName: `${tab.connectionName}-${tab.database}-${tab.collection}`,
        format: 'csv',
        columns: tab.result.columns,
        rows: tab.result.rows
      })
      if (exported.saved) notify(`已导出 ${tab.result.rows.length} 行 CSV`)
    } catch (error) {
      setExportError(toMessage(error))
    }
  }

  const result = tab.result
  const editorLabel =
    tab.operation === 'aggregate'
      ? '聚合管道（Pipeline）'
      : tab.operation === 'distinct'
        ? '筛选条件（可选）'
        : '筛选条件（Filter）'

  return (
    <div className="flex h-full min-h-0 flex-col bg-panel">
      <div className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-1.5">
        <Boxes size={14} className="text-brand" />
        <span className="text-xs font-medium">MongoDB</span>
        <span className="truncate text-[12px] text-muted">· {tab.connectionName}</span>
        <span className="chip shrink-0">只读</span>
        <div className="ml-auto flex items-center gap-1">
          <button
            type="button"
            className={`btn btn-ghost h-7 px-2 ${objectsOpen ? 'bg-panel-soft text-ink' : ''}`}
            onClick={() => {
              setObjectsOpen((open) => !open)
              setHistoryOpen(false)
            }}
          >
            <Database size={13} />
            对象浏览
          </button>
          <button
            type="button"
            className={`btn btn-ghost h-7 px-2 ${historyOpen ? 'bg-panel-soft text-ink' : ''}`}
            onClick={() => {
              setHistoryOpen((open) => !open)
              setObjectsOpen(false)
            }}
          >
            <History size={13} />
            历史
          </button>
          <button
            type="button"
            className="btn btn-primary h-7 px-2"
            onClick={() => void runMongo(tab.id)}
            disabled={tab.running}
          >
            {tab.running ? (
              <Loader2 size={13} className="animate-spin" />
            ) : (
              <Play size={13} />
            )}
            执行
          </button>
        </div>
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-3 py-1.5 text-[12px]">
        <select
          className="field h-7 w-40 text-xs"
          value={tab.database}
          onChange={(e) => selectDatabase(e.target.value)}
        >
          {!tab.database && <option value="">选择数据库</option>}
          {tab.database && !databases.some((item) => item.name === tab.database) && (
            <option value={tab.database}>{tab.database}</option>
          )}
          {databases.map((item) => (
            <option key={item.name} value={item.name}>
              {item.name}
              {item.fallback ? '（默认）' : ''}
            </option>
          ))}
        </select>
        <select
          className="field h-7 w-44 text-xs"
          value={tab.collection}
          onChange={(e) => selectCollection(e.target.value)}
        >
          {!tab.collection && <option value="">选择集合</option>}
          {tab.collection && !collections.some((item) => item.name === tab.collection) && (
            <option value={tab.collection}>{tab.collection}</option>
          )}
          {collections.map((item) => (
            <option key={item.name} value={item.name}>
              {item.name}
              {item.type === 'view' ? '（视图）' : ''}
            </option>
          ))}
        </select>
        <select
          className="field h-7 w-28 text-xs"
          value={tab.operation}
          onChange={(e) => changeOperation(e.target.value as MongoOperation)}
        >
          {(Object.keys(OPERATION_LABEL) as MongoOperation[]).map((operation) => (
            <option key={operation} value={operation}>
              {OPERATION_LABEL[operation]}
            </option>
          ))}
        </select>
        {tab.operation === 'distinct' && (
          <input
            className="field h-7 w-36 font-mono text-xs"
            value={tab.field}
            placeholder="去重字段"
            onChange={(e) => updateMongoTab(tab.id, { field: e.target.value })}
          />
        )}
        {tab.operation === 'find' && (
          <label className="flex items-center gap-1 text-muted">
            跳过条数
            <input
              type="number"
              className="field h-7 w-16 font-mono text-xs"
              value={tab.skip}
              min={0}
              onChange={(e) => updateMongoTab(tab.id, { skip: Number(e.target.value) })}
            />
          </label>
        )}
        {tab.operation !== 'count' && (
          <label className="flex items-center gap-1 text-muted">
            返回上限
            <input
              type="number"
              className="field h-7 w-16 font-mono text-xs"
              value={tab.limit}
              min={1}
              max={2000}
              onChange={(e) => updateMongoTab(tab.id, { limit: Number(e.target.value) })}
            />
          </label>
        )}
        <span className="ml-auto text-muted">Ctrl/⌘ + Enter 执行</span>
      </div>

      <div className="flex min-h-0 flex-1">
        {(objectsOpen || historyOpen) && (
          <aside className="w-64 shrink-0 overflow-auto border-r border-line bg-panel-soft/30 p-2">
            {objectsOpen && (
              <>
                <div className="mb-1 flex items-center justify-between text-[12px] text-muted">
                  <span>数据库 / 集合</span>
                  {objectsLoading && <Loader2 size={12} className="animate-spin" />}
                </div>
                <div className="space-y-0.5">
                  {databases.map((item) => (
                    <button
                      key={item.name}
                      type="button"
                      onClick={() => selectDatabase(item.name)}
                      className={`flex w-full items-center gap-1 rounded px-1.5 py-1 text-left text-xs ${
                        item.name === tab.database ? 'bg-panel-soft text-ink' : 'text-muted'
                      }`}
                    >
                      <Database size={12} />
                      <span className="truncate">{item.name}</span>
                    </button>
                  ))}
                </div>

                <div className="mt-3 space-y-0.5">
                  {collections.map((item) => (
                    <button
                      key={item.name}
                      type="button"
                      onClick={() => selectCollection(item.name)}
                      className={`flex w-full items-center gap-1 rounded px-1.5 py-1 text-left text-xs ${
                        item.name === tab.collection ? 'bg-panel-soft text-ink' : 'text-muted'
                      }`}
                    >
                      <FolderOpen size={12} />
                      <span className="truncate">{item.name}</span>
                      {item.type === 'view' && <span className="chip ml-auto">视图</span>}
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  className="btn btn-ghost mt-3 h-7 w-full justify-start px-1.5 text-xs"
                  onClick={() => void loadIndexes()}
                  disabled={!tab.collection}
                >
                  <KeyRound size={12} />
                  查看索引
                </button>
                {indexes.length > 0 && (
                  <div className="mt-1 space-y-1 text-[12px] text-muted">
                    {indexes.map((item) => (
                      <div key={item.name} className="rounded bg-panel-soft/60 px-1.5 py-1">
                        <div className="truncate font-mono text-ink">{item.name}</div>
                        <div className="truncate">{item.keys}</div>
                        {item.unique && <span className="chip">唯一</span>}
                      </div>
                    ))}
                  </div>
                )}
                {objectError && <p className="mt-2 text-[12px] text-danger">{objectError}</p>}
              </>
            )}

            {historyOpen && (
              <>
                <div className="mb-1 flex items-center justify-between text-[12px] text-muted">
                  <span>执行历史</span>
                  <button
                    type="button"
                    className="btn btn-ghost h-6 px-1"
                    onClick={clearMongoHistory}
                    disabled={histories.length === 0}
                  >
                    <Trash2 size={11} />
                  </button>
                </div>
                <div className="space-y-1">
                  {histories.map((entry) => (
                    <button
                      key={entry.id}
                      type="button"
                      onClick={() => {
                        applyMongoHistory(entry)
                        setHistoryOpen(false)
                      }}
                      className="w-full rounded px-1.5 py-1 text-left text-[12px] hover:bg-panel-soft"
                    >
                      <div className="flex items-center gap-1 text-ink">
                        <span className="chip">{entry.operation}</span>
                        <span className="truncate">
                          {entry.database}.{entry.collection}
                        </span>
                      </div>
                      <div className="mt-0.5 truncate font-mono text-muted">
                        {entry.input.replace(/\s+/g, ' ').slice(0, 60) || '—'}
                      </div>
                    </button>
                  ))}
                  {histories.length === 0 && <p className="text-[12px] text-muted">暂无记录</p>}
                </div>
              </>
            )}
          </aside>
        )}

        <div className="flex min-w-0 flex-1 flex-col">
          <div className="shrink-0 border-b border-line p-2">
            <div className="mb-1 text-[12px] text-muted">{editorLabel}</div>
            <textarea
              className="field h-28 w-full resize-y font-mono text-xs leading-5"
              value={tab.input}
              placeholder={PLACEHOLDER[tab.operation]}
              onChange={(e) => updateMongoTab(tab.id, { input: e.target.value })}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                  e.preventDefault()
                  void runMongo(tab.id)
                }
              }}
            />
            {tab.error && <p className="mt-1 text-[12px] text-danger">{tab.error}</p>}
            {exportError && <p className="mt-1 text-[12px] text-danger">{exportError}</p>}
          </div>

          <div className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-1 text-[12px] text-muted">
            <span>
              {tab.running
                ? '执行中…'
                : result
                  ? `${result.rowCount} 条 · ${result.durationMs}ms${result.truncated ? ' · 已截断' : ''}`
                  : '尚未执行'}
            </span>
            <div className="ml-auto flex items-center gap-1">
              <button
                type="button"
                className={`btn btn-ghost h-6 px-1.5 ${tab.resultView === 'table' ? 'bg-panel-soft text-ink' : ''}`}
                onClick={() => useWorkspaceStore.getState().setMongoResultView(tab.id, 'table')}
              >
                <Table2 size={12} />
                表格
              </button>
              <button
                type="button"
                className={`btn btn-ghost h-6 px-1.5 ${tab.resultView === 'json' ? 'bg-panel-soft text-ink' : ''}`}
                onClick={() => useWorkspaceStore.getState().setMongoResultView(tab.id, 'json')}
              >
                <Braces size={12} />
                JSON
              </button>
              <button
                type="button"
                className="btn btn-ghost h-6 px-1.5"
                onClick={() => void exportJson()}
                disabled={!result || result.rows.length === 0}
              >
                <Download size={12} />
                JSON
              </button>
              <button
                type="button"
                className="btn btn-ghost h-6 px-1.5"
                onClick={() => void exportCsv()}
                disabled={!result || result.rows.length === 0}
              >
                <Download size={12} />
                CSV
              </button>
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-auto">
            {!result && (
              <div className="flex h-full items-center justify-center px-6 text-center text-xs text-muted">
                {tab.operation === 'aggregate'
                  ? '选择集合并填写聚合管道后执行'
                  : tab.operation === 'distinct'
                    ? '选择集合、填写去重字段后执行'
                    : '选择数据库与集合后执行只读查询'}
              </div>
            )}
            {result && tab.resultView === 'json' && (
              <pre className="whitespace-pre-wrap break-all p-3 font-mono text-xs leading-5">
                {result.json}
              </pre>
            )}
            {result && tab.resultView === 'table' && (
              <table className="w-full border-collapse text-left text-xs">
                <thead className="sticky top-0 z-10 bg-panel-soft text-[12px] text-muted">
                  <tr>
                    {result.columns.map((column) => (
                      <th key={column} className="border-b border-line px-2 py-1 font-medium">
                        {column}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="font-mono">
                  {result.rows.map((row, rowIndex) => (
                    <tr key={rowIndex} className="border-b border-line/60">
                      {row.map((cell, cellIndex) => (
                        <td
                          key={cellIndex}
                          className="max-w-[320px] truncate px-2 py-1 align-top"
                          title={cell === null ? '' : String(cell)}
                          tabIndex={0}
                          onDoubleClick={() => setCellValue({ value: cell, label: result.columns[cellIndex] })}
                          onKeyDown={(event) => { if (event.key === 'Enter') setCellValue({ value: cell, label: result.columns[cellIndex] }) }}
                        >
                          {cell === null ? (
                            <span className="text-muted italic">NULL</span>
                          ) : (
                            <span className="block max-w-80 truncate" title="双击或 Enter 查看完整值">{cell === '' ? '（空字符串）' : String(cell)}</span>
                          )}
                        </td>
                      ))}
                    </tr>
                  ))}
                  {result.rows.length === 0 && (
                    <tr>
                      <td className="px-2 py-3 text-muted" colSpan={Math.max(1, result.columns.length)}>
                        无匹配文档
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            )}
          </div>
        </div>
      </div>
      {cellValue && <CellValueDialog value={cellValue.value} label={cellValue.label} onClose={() => setCellValue(null)} />}
    </div>
  )
}
