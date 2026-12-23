import { create } from 'zustand'
import type {
  ChartSpec,
  ConnectionSummary,
  MongoOperation,
  MongoQueryResult,
  QueryResult,
  SqlOptimizationCompare,
  SqlOptimizationReport,
  SqlWriteKind
} from '@shared/api'
import { parseHistory, type HistoryEntry } from '../lib/history'
import { isPageableSql, type ResultFilter, type ResultSort } from '../lib/result-view'
import { splitSqlStatements } from '../lib/sql-split'
import { notify } from '../lib/feedback'
import {
  readPersistedWorkspace,
  writePersistedWorkspace,
  type PersistedSqlTab
} from '../lib/tab-persistence'

const HISTORY_KEY = 'ops:sql-history:v1'
const MONGO_HISTORY_KEY = 'ops:mongo-history:v1'
const MAX_HISTORY = 100

interface BaseTab {
  id: string
  connectionId: string
  /** 连接名称，写操作二次确认必须与它一致 */
  connectionName: string
  /** Tab 显示名，可重命名 */
  title: string
  readonly: boolean
  /** 固定标签后禁止关闭，防止误删 */
  pinned?: boolean
}

export interface PendingWrite {
  kind: SqlWriteKind
  statement: string
  estimatedRows: number | null
}

export interface QueryScriptItem {
  sql: string
  result: QueryResult | null
  error: string | null
  skipped: boolean
}

export interface SqlTab extends BaseTab {
  kind: 'sql'
  /** SQL 方言：决定标题与图标，不影响执行链路 */
  dialect: 'mysql' | 'postgres' | 'sqlite'
  sql: string
  /** 当前编辑器选中的片段，供 Copilot 上下文使用 */
  selection: string
  result: QueryResult | null
  error: string | null
  running: boolean
  /** 结果区展示表格还是图表 */
  resultView: 'table' | 'chart'
  /** 图表配置；null 时按结果列自动推导 */
  chart: ChartSpec | null
  /** 产生当前结果的 SQL，翻页使用它而不是编辑器最新内容 */
  lastSql: string | null
  sort: ResultSort | null
  filter: ResultFilter | null
  selectedCell: { row: number; column: number } | null
  /** 翻页请求进行中 */
  paging: boolean
  /** 翻页失败信息；保留原结果并提示 */
  pagingError: string | null
  /** 多语句只读脚本结果；null 表示普通单语句查询 */
  scriptResults: QueryScriptItem[] | null
  /** 当前展示的脚本语句索引 */
  scriptIndex: number | null
  /** 待确认的写语句；非空时界面显示确认弹窗 */
  pendingWrite: PendingWrite | null
  writeBusy: boolean
  writeNotice: string | null
  /** 最近一次 EXPLAIN 优化报告 */
  optimization: SqlOptimizationReport | null
  optimizationOpen: boolean
  optimizationBusy: boolean
  optimizationError: string | null
  optimizationCompare: SqlOptimizationCompare | null
  optimizationCompareBusy: boolean
  optimizationCompareError: string | null
}

/** Redis 标签传给 Copilot 的只读快照：不包含键值内容和完整命令输出。 */
export interface RedisCopilotContext {
  db: number
  pattern: string
  command: string
  selectedKey: string | null
  selectedType: string | null
  selectedTtl: number | null
  error: string | null
}

export interface RedisTab extends BaseTab {
  kind: 'redis'
  db: number
  /** AI 指定的 MATCH 模式，同步到 Redis 搜索框 */
  pattern: string
  /** AI 每次请求扫描时递增，用于触发重新扫描 */
  scanNonce: number
  /** 当前页面只读上下文快照，供 Copilot 使用 */
  copilot: RedisCopilotContext
}

export interface SshTab extends BaseTab {
  kind: 'ssh'
}

/** MongoDB 一次执行的快照，供历史与 AI 回填。 */
export interface MongoRunSnapshot {
  database: string
  collection: string
  operation: MongoOperation
  input: string
  field: string
  skip: number
  limit: number
}

export interface MongoTab extends BaseTab {
  kind: 'mongo'
  database: string
  collection: string
  operation: MongoOperation
  /** filter / pipeline JSON 文本；distinct 时无意义 */
  input: string
  /** distinct 的去重字段 */
  field: string
  skip: number
  limit: number
  result: MongoQueryResult | null
  error: string | null
  running: boolean
  resultView: 'table' | 'json'
  lastRun: MongoRunSnapshot | null
}

export interface MongoHistoryEntry extends MongoRunSnapshot {
  id: string
  connectionId: string
  connectionName: string
  at: number
}

export type WorkspaceTab = SqlTab | RedisTab | SshTab | MongoTab

interface WorkspaceState {
  tabs: WorkspaceTab[]
  activeId: string | null
  history: HistoryEntry[]
  openSqlTab: (connection: ConnectionSummary, forceNew?: boolean) => void
  duplicateSqlTab: (id: string) => void
  openRedisTab: (
    connection: ConnectionSummary,
    options?: { db?: number; pattern?: string }
  ) => void
  updateRedisContext: (id: string, context: RedisCopilotContext) => void
  openSshTab: (connection: ConnectionSummary) => void
  openMongoTab: (connection: ConnectionSummary, options?: Partial<MongoRunSnapshot>) => void
  updateMongoTab: (
    id: string,
    patch: Partial<
      Pick<
        MongoTab,
        'database' | 'collection' | 'operation' | 'input' | 'field' | 'skip' | 'limit'
      >
    >
  ) => void
  runMongo: (id: string) => Promise<void>
  applyMongoResult: (
    id: string,
    payload: MongoRunSnapshot & { result?: MongoQueryResult | null; error?: string | null }
  ) => void
  setMongoResultView: (id: string, view: 'table' | 'json') => void
  mongoHistory: MongoHistoryEntry[]
  applyMongoHistory: (entry: MongoHistoryEntry) => void
  clearMongoHistory: () => void
  closeTab: (id: string) => void
  /** 最近关闭的标签（SQL / SSH / Redis / Mongo 全部记录），供「恢复标签」找回 */
  closedTabs: WorkspaceTab[]
  restoreClosedTab: () => void
  /** 一次性恢复全部已关闭的标签（欢迎页「恢复标签」按钮使用），按关闭先后正序回填，激活最后关闭的那个 */
  restoreAllClosedTabs: () => void
  setActive: (id: string) => void
  renameTab: (id: string, title: string) => void
  setTabPinned: (id: string, pinned: boolean) => void
  moveTab: (id: string, toIndex: number) => void
  updateSql: (id: string, sql: string) => void
  updateSelection: (id: string, selection: string) => void
  /** 直接注入已执行结果，用于 AI 工具把数据落到结果表 */
  applySqlResult: (
    id: string,
    payload: { sql: string; result?: QueryResult | null; error?: string | null }
  ) => void
  /** 直接注入查询结果并打开图表视图 */
  applyChartResult: (
    id: string,
    payload: { sql: string; result: QueryResult; chart: ChartSpec }
  ) => void
  setResultView: (id: string, view: 'table' | 'chart') => void
  setChartSpec: (id: string, chart: ChartSpec) => void
  setSort: (id: string, sort: ResultSort | null) => void
  setFilter: (id: string, filter: ResultFilter | null) => void
  selectCell: (id: string, cell: { row: number; column: number } | null) => void
  selectScriptResult: (id: string, index: number) => void
  fetchPage: (id: string, offset: number) => Promise<void>
  openSqlOptimization: (id: string) => void
  closeSqlOptimization: (id: string) => void
  analyzeSqlOptimization: (id: string) => Promise<void>
  compareSqlOptimization: (id: string, candidateSql: string) => Promise<void>
  applySqlOptimization: (
    id: string,
    payload: { report: SqlOptimizationReport; compare?: SqlOptimizationCompare }
  ) => void
  run: (id: string) => Promise<void>
  confirmWrite: (id: string, confirmText: string) => Promise<void>
  cancelWrite: (id: string) => void
  applyHistory: (sql: string) => void
  clearHistory: () => void
}

let tabSeq = 0
let historySeq = 0

function restoreSqlTab(item: PersistedSqlTab): SqlTab {
  return {
    kind: 'sql',
    id: item.id,
    connectionId: item.connectionId,
    connectionName: item.connectionName,
    title: item.title,
    readonly: item.readonly,
    pinned: item.pinned === true,
    dialect: item.dialect,
    sql: item.sql,
    selection: '',
    result: null,
    error: null,
    running: false,
    resultView: 'table',
    chart: null,
    lastSql: null,
    sort: null,
    filter: null,
    selectedCell: null,
    paging: false,
    pagingError: null,
    scriptResults: null,
    scriptIndex: null,
    pendingWrite: null,
    writeBusy: false,
    writeNotice: null,
    optimization: null,
    optimizationOpen: false,
    optimizationBusy: false,
    optimizationError: null,
    optimizationCompare: null,
    optimizationCompareBusy: false,
    optimizationCompareError: null
  }
}

const restoredWorkspace = readPersistedWorkspace()
const restoredTabs: SqlTab[] = restoredWorkspace.tabs.map(restoreSqlTab)
for (const tab of restoredTabs) {
  const match = /-(\d+)$/.exec(tab.id)
  const sequence = match ? Number(match[1]) : 0
  if (Number.isFinite(sequence)) tabSeq = Math.max(tabSeq, sequence)
}

function patchTab(tabs: WorkspaceTab[], id: string, patch: Partial<SqlTab>): WorkspaceTab[] {
  return tabs.map((tab) => (tab.id === id && tab.kind === 'sql' ? { ...tab, ...patch } : tab))
}

function readStoredHistory(): HistoryEntry[] {
  if (typeof localStorage === 'undefined') return []
  try {
    return parseHistory(localStorage.getItem(HISTORY_KEY))
  } catch {
    return []
  }
}

function persistHistory(entries: HistoryEntry[]): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(entries))
  } catch {
    // 容量不足或隐私模式失败时保持内存历史
  }
}

function pushHistory(history: HistoryEntry[], tab: SqlTab, sql: string): HistoryEntry[] {
  if (history[0]?.connectionId === tab.connectionId && history[0]?.sql === sql) return history
  historySeq += 1
  const next = [
    {
      id: `h-${Date.now()}-${historySeq}`,
      connectionId: tab.connectionId,
      connectionName: tab.connectionName,
      sql,
      at: Date.now()
    },
    ...history
  ].slice(0, MAX_HISTORY)
  persistHistory(next)
  return next
}

function readStoredMongoHistory(): MongoHistoryEntry[] {
  if (typeof localStorage === 'undefined') return []
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(MONGO_HISTORY_KEY) ?? '[]')
    if (!Array.isArray(parsed)) return []
    return parsed.filter((item): item is MongoHistoryEntry => {
      if (!item || typeof item !== 'object') return false
      const entry = item as Record<string, unknown>
      return (
        typeof entry.id === 'string' &&
        typeof entry.connectionId === 'string' &&
        typeof entry.connectionName === 'string' &&
        typeof entry.database === 'string' &&
        typeof entry.collection === 'string' &&
        (entry.operation === 'find' ||
          entry.operation === 'aggregate' ||
          entry.operation === 'count' ||
          entry.operation === 'distinct') &&
        typeof entry.input === 'string' &&
        typeof entry.field === 'string' &&
        typeof entry.skip === 'number' &&
        typeof entry.limit === 'number' &&
        typeof entry.at === 'number'
      )
    })
  } catch {
    return []
  }
}

function persistMongoHistory(entries: MongoHistoryEntry[]): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(MONGO_HISTORY_KEY, JSON.stringify(entries))
  } catch {
    // 容量不足或隐私模式失败时保持内存历史
  }
}

function pushMongoHistory(
  history: MongoHistoryEntry[],
  tab: MongoTab,
  snapshot: MongoRunSnapshot
): MongoHistoryEntry[] {
  const first = history[0]
  if (
    first &&
    first.connectionId === tab.connectionId &&
    first.database === snapshot.database &&
    first.collection === snapshot.collection &&
    first.operation === snapshot.operation &&
    first.input === snapshot.input &&
    first.field === snapshot.field
  ) {
    return history
  }
  historySeq += 1
  const next: MongoHistoryEntry[] = [
    {
      ...snapshot,
      id: `mh-${Date.now()}-${historySeq}`,
      connectionId: tab.connectionId,
      connectionName: tab.connectionName,
      at: Date.now()
    },
    ...history
  ].slice(0, MAX_HISTORY)
  persistMongoHistory(next)
  return next
}

function patchMongoTab(
  tabs: WorkspaceTab[],
  id: string,
  patch: Partial<MongoTab>
): WorkspaceTab[] {
  return tabs.map((tab) => (tab.id === id && tab.kind === 'mongo' ? { ...tab, ...patch } : tab))
}

function parseMongoFilter(text: string): Record<string, unknown> {
  const raw = text.trim()
  if (!raw) return {}
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch (error) {
    const message = error instanceof Error ? error.message : '格式错误'
    throw new Error(`filter 不是合法 JSON：${message}`)
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('filter 必须是 JSON 对象')
  }
  return value as Record<string, unknown>
}

function parseMongoPipeline(text: string): Record<string, unknown>[] {
  const raw = text.trim()
  if (!raw) throw new Error('请填写聚合管道 JSON')
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch (error) {
    const message = error instanceof Error ? error.message : '格式错误'
    throw new Error(`pipeline 不是合法 JSON：${message}`)
  }
  if (!Array.isArray(value)) throw new Error('pipeline 必须是 JSON 数组')
  if (value.length > 30) throw new Error('pipeline 阶段过多（上限 30）')
  return value.map((stage, index) => {
    if (!stage || typeof stage !== 'object' || Array.isArray(stage)) {
      throw new Error(`pipeline 第 ${index + 1} 阶段必须是 JSON 对象`)
    }
    return stage as Record<string, unknown>
  })
}

function uniqueTitle(tabs: WorkspaceTab[], desired: string): string {
  if (!tabs.some((tab) => tab.title === desired)) return desired
  let index = 2
  while (tabs.some((tab) => tab.title === `${desired} #${index}`)) index += 1
  return `${desired} #${index}`
}

function isSameSqlText(left: string, right: string): boolean {
  return (
    left.trim().replace(/;+\s*$/, '') === right.trim().replace(/;+\s*$/, '')
  )
}

export const useWorkspaceStore = create<WorkspaceState>((set, get) => ({
  tabs: restoredTabs,
  activeId: restoredWorkspace.activeId,
  history: readStoredHistory(),
  mongoHistory: readStoredMongoHistory(),
  closedTabs: [],
  restoreClosedTab: () => {
    const [tab, ...remaining] = get().closedTabs
    if (!tab) return
    set((state) => ({ tabs: [...state.tabs, tab], activeId: tab.id, closedTabs: remaining }))
  },
  restoreAllClosedTabs: () => {
    const closed = get().closedTabs
    if (closed.length === 0) return
    set((state) => ({
      tabs: [...state.tabs, ...closed.slice().reverse()],
      activeId: closed[0].id,
      closedTabs: []
    }))
  },

  openSqlTab: (connection, forceNew = false) => {
    if (!forceNew) {
      const existing = get().tabs.find((tab) => tab.connectionId === connection.id)
      if (existing) {
        set({ activeId: existing.id })
        return
      }
    }

    tabSeq += 1
    const title = uniqueTitle(
      get().tabs,
      `查询 ${tabSeq}`
    )
    const tab: SqlTab = {
      kind: 'sql',
      id: `sql-${connection.id}-${tabSeq}`,
      connectionId: connection.id,
      connectionName: connection.name,
      title,
      readonly: connection.readonly,
      dialect:
        connection.type === 'postgres'
          ? 'postgres'
          : connection.type === 'sqlite'
            ? 'sqlite'
            : 'mysql',
      sql: 'SELECT 1;',
      selection: '',
      result: null,
      error: null,
      running: false,
      resultView: 'table',
      chart: null,
      lastSql: null,
      sort: null,
      filter: null,
      selectedCell: null,
      paging: false,
      pagingError: null,
      scriptResults: null,
      scriptIndex: null,
      pendingWrite: null,
      writeBusy: false,
      writeNotice: null,
      optimization: null,
      optimizationOpen: false,
      optimizationBusy: false,
      optimizationError: null,
      optimizationCompare: null,
      optimizationCompareBusy: false,
      optimizationCompareError: null
    }
    set((state) => ({ tabs: [...state.tabs, tab], activeId: tab.id }))
  },

  duplicateSqlTab: (id) => {
    const source = get().tabs.find((tab) => tab.id === id)
    if (!source || source.kind !== 'sql') return

    tabSeq += 1
    const tab: SqlTab = {
      ...source,
      id: `sql-${source.connectionId}-${tabSeq}`,
      title: uniqueTitle(get().tabs, `查询 ${tabSeq}`),
      pinned: false,
      selection: '',
      result: null,
      error: null,
      running: false,
      resultView: 'table',
      chart: null,
      lastSql: null,
      sort: null,
      filter: null,
      selectedCell: null,
      paging: false,
      pagingError: null,
      scriptResults: null,
      scriptIndex: null,
      pendingWrite: null,
      writeBusy: false,
      writeNotice: null,
      optimization: null,
      optimizationOpen: false,
      optimizationBusy: false,
      optimizationError: null,
      optimizationCompare: null,
      optimizationCompareBusy: false,
      optimizationCompareError: null
    }
    set((state) => ({ tabs: [...state.tabs, tab], activeId: tab.id }))
  },

  openRedisTab: (connection, options) => {
    const existing = get().tabs.find((tab) => tab.connectionId === connection.id)
    if (existing) {
      if (existing.kind === 'redis' && options) {
        set((state) => ({
          tabs: state.tabs.map((tab) =>
            tab.id === existing.id && tab.kind === 'redis'
              ? {
                  ...tab,
                  db: options.db ?? tab.db,
                  pattern: options.pattern ?? tab.pattern,
                  scanNonce: tab.scanNonce + 1,
                  copilot: {
                    ...tab.copilot,
                    db: options.db ?? tab.db,
                    pattern: options.pattern ?? tab.pattern
                  }
                }
              : tab
          ),
          activeId: existing.id
        }))
      } else {
        set({ activeId: existing.id })
      }
      return
    }

    const parsedDb = Number.parseInt(connection.database || '0', 10)
    const db = options?.db ?? (Number.isInteger(parsedDb) && parsedDb >= 0 ? parsedDb : 0)
    tabSeq += 1
    const tab: RedisTab = {
      kind: 'redis',
      id: `redis-${connection.id}-${tabSeq}`,
      connectionId: connection.id,
      connectionName: connection.name,
      title: connection.name,
      readonly: connection.readonly,
      db,
      pattern: options?.pattern ?? '',
      scanNonce: options ? 1 : 0,
      copilot: {
        db,
        pattern: options?.pattern ?? '',
        command: '',
        selectedKey: null,
        selectedType: null,
        selectedTtl: null,
        error: null
      }
    }
    set((state) => ({ tabs: [...state.tabs, tab], activeId: tab.id }))
  },

  updateRedisContext: (id, context) => {
    const tab = get().tabs.find((item) => item.id === id)
    if (!tab || tab.kind !== 'redis') return
    const current = tab.copilot
    if (
      current.db === context.db &&
      current.pattern === context.pattern &&
      current.command === context.command &&
      current.selectedKey === context.selectedKey &&
      current.selectedType === context.selectedType &&
      current.selectedTtl === context.selectedTtl &&
      current.error === context.error
    ) {
      return
    }
    set((state) => ({
      tabs: state.tabs.map((item) =>
        item.id === id && item.kind === 'redis' ? { ...item, copilot: context } : item
      )
    }))
  },

  openSshTab: (connection) => {
    const existing = get().tabs.find((tab) => tab.connectionId === connection.id)
    if (existing) {
      set({ activeId: existing.id })
      return
    }

    tabSeq += 1
    const tab: SshTab = {
      kind: 'ssh',
      id: `ssh-${connection.id}-${tabSeq}`,
      connectionId: connection.id,
      connectionName: connection.name,
      title: connection.name,
      readonly: connection.readonly
    }
    set((state) => ({ tabs: [...state.tabs, tab], activeId: tab.id }))
  },

  openMongoTab: (connection, options) => {
    const existing = get().tabs.find(
      (tab) => tab.kind === 'mongo' && tab.connectionId === connection.id
    )
    if (existing && existing.kind === 'mongo') {
      set((state) => ({
        tabs: patchMongoTab(state.tabs, existing.id, {
          ...(options?.database !== undefined ? { database: options.database } : {}),
          ...(options?.collection !== undefined ? { collection: options.collection } : {}),
          ...(options?.operation !== undefined ? { operation: options.operation } : {}),
          ...(options?.input !== undefined ? { input: options.input } : {}),
          ...(options?.field !== undefined ? { field: options.field } : {}),
          ...(options?.skip !== undefined ? { skip: options.skip } : {}),
          ...(options?.limit !== undefined ? { limit: options.limit } : {})
        }),
        activeId: existing.id
      }))
      return
    }

    tabSeq += 1
    const snapshot: MongoRunSnapshot = {
      database: options?.database ?? connection.database ?? '',
      collection: options?.collection ?? '',
      operation: options?.operation ?? 'find',
      input:
        options?.input ??
        ((options?.operation ?? 'find') === 'aggregate' ? '[\n  { "$match": {} }\n]' : '{}'),
      field: options?.field ?? '',
      skip: options?.skip ?? 0,
      limit: options?.limit ?? 200
    }
    const tab: MongoTab = {
      kind: 'mongo',
      id: `mongo-${connection.id}-${tabSeq}`,
      connectionId: connection.id,
      connectionName: connection.name,
      title: connection.name,
      readonly: connection.readonly,
      ...snapshot,
      result: null,
      error: null,
      running: false,
      resultView: 'table',
      lastRun: null
    }
    set((state) => ({ tabs: [...state.tabs, tab], activeId: tab.id }))
  },

  updateMongoTab: (id, patch) => {
    const safe = {
      ...patch,
      ...(patch.limit !== undefined
        ? { limit: Math.min(2000, Math.max(1, Math.trunc(patch.limit))) }
        : {}),
      ...(patch.skip !== undefined ? { skip: Math.max(0, Math.trunc(patch.skip)) } : {})
    }
    set((state) => ({ tabs: patchMongoTab(state.tabs, id, safe) }))
  },

  runMongo: async (id) => {
    const tab = get().tabs.find((item) => item.id === id)
    if (!tab || tab.kind !== 'mongo' || tab.running) return

    let filter: Record<string, unknown> = {}
    let pipeline: Record<string, unknown>[] = []
    try {
      if (tab.operation === 'aggregate') {
        pipeline = parseMongoPipeline(tab.input)
      } else {
        filter = parseMongoFilter(tab.input)
      }
      if (!tab.database.trim()) throw new Error('请选择数据库')
      if (!tab.collection.trim()) throw new Error('请选择集合')
      if (tab.operation === 'distinct' && !tab.field.trim()) throw new Error('请填写去重字段')
    } catch (error) {
      set((state) => ({
        tabs: patchMongoTab(state.tabs, id, {
          error: error instanceof Error ? error.message : '查询参数不正确'
        })
      }))
      return
    }

    const snapshot: MongoRunSnapshot = {
      database: tab.database,
      collection: tab.collection,
      operation: tab.operation,
      input: tab.input,
      field: tab.field,
      skip: tab.skip,
      limit: tab.limit
    }
    const base = {
      connectionId: tab.connectionId,
      database: tab.database,
      collection: tab.collection
    }

    set((state) => ({ tabs: patchMongoTab(state.tabs, id, { running: true, error: null }) }))
    try {
      let result: MongoQueryResult
      if (tab.operation === 'aggregate') {
        result = await window.api.mongodb.aggregate({
          ...base,
          pipeline,
          limit: tab.limit
        })
      } else if (tab.operation === 'count') {
        result = await window.api.mongodb.count({ ...base, filter })
      } else if (tab.operation === 'distinct') {
        result = await window.api.mongodb.distinct({
          ...base,
          field: tab.field,
          filter,
          limit: tab.limit
        })
      } else {
        result = await window.api.mongodb.find({
          ...base,
          filter,
          limit: tab.limit,
          skip: tab.skip
        })
      }
      set((state) => ({
        tabs: patchMongoTab(state.tabs, id, {
          result,
          error: null,
          running: false,
          resultView: 'table',
          lastRun: snapshot
        }),
        mongoHistory: pushMongoHistory(state.mongoHistory, tab, snapshot)
      }))
    } catch (error) {
      set((state) => ({
        tabs: patchMongoTab(state.tabs, id, {
          running: false,
          error: error instanceof Error ? error.message : 'MongoDB 查询失败'
        })
      }))
    }
  },

  applyMongoResult: (id, payload) => {
    const tab = get().tabs.find((item) => item.id === id)
    if (!tab || tab.kind !== 'mongo') return
    const snapshot: MongoRunSnapshot = {
      database: payload.database,
      collection: payload.collection,
      operation: payload.operation,
      input: payload.input,
      field: payload.field,
      skip: payload.skip,
      limit: payload.limit
    }
    set((state) => ({
      tabs: patchMongoTab(state.tabs, id, {
        ...snapshot,
        result: payload.result ?? null,
        error: payload.error ?? null,
        running: false,
        resultView: 'table',
        lastRun: snapshot
      }),
      mongoHistory: payload.result
        ? pushMongoHistory(state.mongoHistory, tab, snapshot)
        : state.mongoHistory
    }))
  },

  setMongoResultView: (id, view) =>
    set((state) => ({ tabs: patchMongoTab(state.tabs, id, { resultView: view }) })),

  applyMongoHistory: (entry) => {
    const activeId = get().activeId
    if (!activeId) return
    set((state) => ({
      tabs: patchMongoTab(state.tabs, activeId, {
        database: entry.database,
        collection: entry.collection,
        operation: entry.operation,
        input: entry.input,
        field: entry.field,
        skip: entry.skip,
        limit: entry.limit,
        result: null,
        error: null,
        lastRun: null
      })
    }))
  },

  clearMongoHistory: () => {
    persistMongoHistory([])
    set({ mongoHistory: [] })
  },

  closeTab: (id) => {
    const closing = get().tabs.find((tab) => tab.id === id)
    if (!closing) return
    if (closing.pinned) {
      notify('该标签已固定，请先右键取消固定后再关闭', 'info')
      return
    }
    if ((closing.kind === 'sql' && (closing.running || closing.paging || closing.writeBusy || closing.optimizationBusy || closing.optimizationCompareBusy)) || (closing.kind === 'mongo' && closing.running)) {
      notify('当前任务仍在运行，请完成后再关闭标签', 'info')
      return
    }
    set((state) => {
      const index = state.tabs.findIndex((tab) => tab.id === id)
      const tabs = state.tabs.filter((tab) => tab.id !== id)
      let activeId = state.activeId
      if (activeId === id) {
        const next = tabs[index] ?? tabs[index - 1] ?? null
        activeId = next ? next.id : null
      }
      return { tabs, activeId, closedTabs: [closing, ...state.closedTabs.filter((tab) => tab.id !== id)].slice(0, 10) }
    })
    notify('标签已关闭，可通过“恢复标签”或 Ctrl + Shift + T 找回', 'info')
  },

  setActive: (id) => set({ activeId: id }),

  renameTab: (id, title) => {
    const text = title.trim().replace(/\s+/g, ' ').slice(0, 40)
    if (!text) return
    set((state) => ({
      tabs: state.tabs.map((tab) => (tab.id === id ? { ...tab, title: text } : tab))
    }))
  },

  setTabPinned: (id, pinned) =>
    set((state) => ({
      tabs: state.tabs.map((tab) => (tab.id === id ? { ...tab, pinned } : tab))
    })),

  moveTab: (id, toIndex) =>
    set((state) => {
      const fromIndex = state.tabs.findIndex((tab) => tab.id === id)
      if (fromIndex < 0) return state
      const rest = state.tabs.filter((tab) => tab.id !== id)
      const target = Math.max(0, Math.min(rest.length, toIndex))
      if (target === fromIndex) return state
      const next = [...rest.slice(0, target), state.tabs[fromIndex], ...rest.slice(target)]
      return { tabs: next }
    }),

  updateSql: (id, sql) => set((state) => ({ tabs: patchTab(state.tabs, id, { sql }) })),

  updateSelection: (id, selection) =>
    set((state) => ({ tabs: patchTab(state.tabs, id, { selection }) })),

  applySqlResult: (id, payload) => {
    const tab = get().tabs.find((item) => item.id === id)
    if (!tab || tab.kind !== 'sql') return
    const sql = payload.sql
    const error = payload.error ?? null
    set((state) => ({
      tabs: patchTab(state.tabs, id, {
        sql,
        lastSql: sql,
        result: payload.result ?? null,
        error,
        running: false,
        resultView: 'table',
        chart: null,
        sort: null,
        filter: null,
        selectedCell: null,
        paging: false,
        pagingError: null,
        scriptResults: null,
        scriptIndex: null,
        pendingWrite: null,
        writeBusy: false,
        writeNotice: null,
        optimization: null,
        optimizationOpen: false,
        optimizationBusy: false,
        optimizationError: null,
        optimizationCompare: null,
        optimizationCompareBusy: false,
        optimizationCompareError: null
      }),
      history: error ? state.history : pushHistory(state.history, tab, sql)
    }))
  },

  applyChartResult: (id, payload) => {
    const tab = get().tabs.find((item) => item.id === id)
    if (!tab || tab.kind !== 'sql') return
    set((state) => ({
      tabs: patchTab(state.tabs, id, {
        sql: payload.sql,
        lastSql: payload.sql,
        result: payload.result,
        error: null,
        running: false,
        resultView: 'chart',
        chart: payload.chart,
        sort: null,
        filter: null,
        selectedCell: null,
        paging: false,
        pagingError: null,
        scriptResults: null,
        scriptIndex: null,
        pendingWrite: null,
        writeBusy: false,
        writeNotice: null,
        optimization: null,
        optimizationOpen: false,
        optimizationBusy: false,
        optimizationError: null,
        optimizationCompare: null,
        optimizationCompareBusy: false,
        optimizationCompareError: null
      }),
      history: pushHistory(state.history, tab, payload.sql)
    }))
  },

  setResultView: (id, view) =>
    set((state) => ({ tabs: patchTab(state.tabs, id, { resultView: view }) })),

  setChartSpec: (id, chart) =>
    set((state) => ({ tabs: patchTab(state.tabs, id, { chart, resultView: 'chart' }) })),

  setSort: (id, sort) =>
    set((state) => ({ tabs: patchTab(state.tabs, id, { sort, selectedCell: null }) })),

  setFilter: (id, filter) =>
    set((state) => ({ tabs: patchTab(state.tabs, id, { filter, selectedCell: null }) })),

  selectCell: (id, cell) =>
    set((state) => ({ tabs: patchTab(state.tabs, id, { selectedCell: cell }) })),

  selectScriptResult: (id, index) => {
    const tab = get().tabs.find((item) => item.id === id)
    if (!tab || tab.kind !== 'sql' || !tab.scriptResults) return
    const item = tab.scriptResults[index]
    if (!item || item.skipped) return

    set((state) => ({
      tabs: patchTab(state.tabs, id, {
        scriptIndex: index,
        result: item.result,
        error: item.error ? `第 ${index + 1} 条语句失败：${item.error}` : null,
        lastSql: item.sql,
        resultView: 'table',
        sort: null,
        filter: null,
        selectedCell: null,
        paging: false,
        pagingError: null
      })
    }))
  },

  fetchPage: async (id, offset) => {
    const tab = get().tabs.find((item) => item.id === id)
    if (!tab || tab.kind !== 'sql' || !tab.lastSql || tab.running || tab.paging) return
    if (!(tab.result?.page?.pageable ?? isPageableSql(tab.lastSql))) return

    const limit = tab.result?.page?.limit ?? 500
    const safeOffset = Math.max(0, Math.trunc(offset))
    set((state) => ({
      tabs: patchTab(state.tabs, id, { paging: true, pagingError: null, selectedCell: null })
    }))

    try {
      const result = await window.api.query.page({
        connectionId: tab.connectionId,
        sql: tab.lastSql,
        offset: safeOffset,
        limit
      })
      set((state) => {
        const current = state.tabs.find((item) => item.id === id)
        const scriptResults =
          current && current.kind === 'sql' && current.scriptResults
            ? current.scriptResults.map((item, index) =>
                index === current.scriptIndex ? { ...item, result } : item
              )
            : undefined

        return {
          tabs: patchTab(state.tabs, id, {
            paging: false,
            result,
            pagingError: null,
            ...(scriptResults ? { scriptResults } : {})
          })
        }
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : '翻页失败'
      set((state) => ({
        tabs: patchTab(state.tabs, id, { paging: false, pagingError: message })
      }))
    }
  },

  openSqlOptimization: (id) => {
    const tab = get().tabs.find((item) => item.id === id)
    if (!tab || tab.kind !== 'sql' || !tab.sql.trim()) return

    set((state) => ({
      tabs: patchTab(state.tabs, id, { optimizationOpen: true, optimizationError: null })
    }))
    if (!tab.optimization || !isSameSqlText(tab.optimization.sql, tab.sql)) {
      void get().analyzeSqlOptimization(id)
    }
  },

  closeSqlOptimization: (id) =>
    set((state) => ({ tabs: patchTab(state.tabs, id, { optimizationOpen: false }) })),

  analyzeSqlOptimization: async (id) => {
    const tab = get().tabs.find((item) => item.id === id)
    if (!tab || tab.kind !== 'sql' || !tab.sql.trim() || tab.optimizationBusy) return

    set((state) => ({
      tabs: patchTab(state.tabs, id, {
        optimizationBusy: true,
        optimizationOpen: true,
        optimizationError: null
      })
    }))

    try {
      const report = await window.api.sqlOptimize.explain({
        connectionId: tab.connectionId,
        sql: tab.sql
      })
      set((state) => ({
        tabs: patchTab(state.tabs, id, {
          optimizationBusy: false,
          optimization: report,
          optimizationCompare: null,
          optimizationCompareBusy: false,
          optimizationCompareError: null
        })
      }))
    } catch (error) {
      const message = error instanceof Error ? error.message : 'EXPLAIN 分析失败'
      set((state) => ({
        tabs: patchTab(state.tabs, id, { optimizationBusy: false, optimizationError: message })
      }))
    }
  },

  compareSqlOptimization: async (id, candidateSql) => {
    const tab = get().tabs.find((item) => item.id === id)
    const candidate = candidateSql.trim()
    if (!tab || tab.kind !== 'sql' || !candidate || tab.optimizationCompareBusy) return
    if (!tab.sql.trim()) {
      set((state) => ({
        tabs: patchTab(state.tabs, id, { optimizationCompareError: '请先在编辑器中输入 SQL' })
      }))
      return
    }

    set((state) => ({
      tabs: patchTab(state.tabs, id, {
        optimizationCompareBusy: true,
        optimizationCompareError: null
      })
    }))

    try {
      const compare = await window.api.sqlOptimize.compare({
        connectionId: tab.connectionId,
        sql: tab.sql,
        candidateSql: candidate
      })
      set((state) => ({
        tabs: patchTab(state.tabs, id, {
          optimizationCompareBusy: false,
          optimizationCompare: compare
        })
      }))
    } catch (error) {
      const message = error instanceof Error ? error.message : '计划对比失败'
      set((state) => ({
        tabs: patchTab(state.tabs, id, {
          optimizationCompareBusy: false,
          optimizationCompareError: message
        })
      }))
    }
  },

  applySqlOptimization: (id, payload) => {
    const tab = get().tabs.find((item) => item.id === id)
    if (!tab || tab.kind !== 'sql') return
    set((state) => ({
      tabs: patchTab(state.tabs, id, {
        optimization: payload.report,
        optimizationOpen: true,
        optimizationBusy: false,
        optimizationError: null,
        optimizationCompare: payload.compare ?? null,
        optimizationCompareBusy: false,
        optimizationCompareError: null
      })
    }))
  },

  run: async (id) => {
    const tab = get().tabs.find((item) => item.id === id)
    if (!tab || tab.kind !== 'sql' || !tab.sql.trim() || tab.running || tab.paging) return

    set((state) => ({
      tabs: patchTab(state.tabs, id, {
        running: true,
        error: null,
        writeNotice: null,
        sort: null,
        filter: null,
        selectedCell: null,
        paging: false,
        pagingError: null,
        scriptResults: null,
        scriptIndex: null
      })
    }))

    const statements = splitSqlStatements(tab.sql)

    try {
      if (statements.length > 1) {
        // 先校验全部语句，避免脚本中混入写语句时前面的语句已经生效
        for (let index = 0; index < statements.length; index += 1) {
          try {
            const impact = await window.api.query.impact({
              connectionId: tab.connectionId,
              sql: statements[index]
            })
            if (impact.mode === 'write') throw new Error('包含写操作')
          } catch (error) {
            const message = error instanceof Error ? error.message : '校验失败'
            throw new Error(`第 ${index + 1} 条语句不可执行：${message}，脚本未执行`)
          }
        }

        const items: QueryScriptItem[] = []
        let failedIndex = -1

        for (let index = 0; index < statements.length; index += 1) {
          if (failedIndex >= 0) {
            items.push({ sql: statements[index], result: null, error: null, skipped: true })
            continue
          }
          try {
            const result = await window.api.query.run({
              connectionId: tab.connectionId,
              sql: statements[index]
            })
            items.push({ sql: statements[index], result, error: null, skipped: false })
          } catch (error) {
            failedIndex = index
            items.push({
              sql: statements[index],
              result: null,
              error: error instanceof Error ? error.message : '执行失败',
              skipped: false
            })
          }
        }

        const activeIndex = failedIndex >= 0 ? failedIndex : items.length - 1
        const active = items[activeIndex]
        set((state) => ({
          tabs: patchTab(state.tabs, id, {
            running: false,
            scriptResults: items,
            scriptIndex: activeIndex,
            result: active.result,
            error: active.error ? `第 ${activeIndex + 1} 条语句失败：${active.error}` : null,
            lastSql: active.sql,
            resultView: 'table',
            paging: false,
            pagingError: null
          }),
          history: pushHistory(state.history, tab, tab.sql)
        }))
        return
      }

      // 单语句：先分类，写语句只弹确认框，不在这里执行
      const impact = await window.api.query.impact({ connectionId: tab.connectionId, sql: tab.sql })
      if (impact.mode === 'write' && impact.kind) {
        set((state) => ({
          tabs: patchTab(state.tabs, id, {
            running: false,
            pendingWrite: {
              kind: impact.kind as SqlWriteKind,
              statement: impact.statement,
              estimatedRows: impact.estimatedRows
            }
          })
        }))
        return
      }

      const result = await window.api.query.run({ connectionId: tab.connectionId, sql: tab.sql })
      set((state) => ({
        tabs: patchTab(state.tabs, id, {
          running: false,
          result,
          error: null,
          lastSql: tab.sql,
          scriptResults: null,
          scriptIndex: null
        }),
        history: pushHistory(state.history, tab, tab.sql)
      }))
    } catch (error) {
      const message = error instanceof Error ? error.message : '查询失败'
      set((state) => ({ tabs: patchTab(state.tabs, id, { running: false, error: message }) }))
    }
  },

  confirmWrite: async (id, confirmText) => {
    const tab = get().tabs.find((item) => item.id === id)
    if (!tab || tab.kind !== 'sql' || !tab.pendingWrite || tab.writeBusy) return

    set((state) => ({ tabs: patchTab(state.tabs, id, { writeBusy: true }) }))
    try {
      const result = await window.api.query.write({
        connectionId: tab.connectionId,
        sql: tab.sql,
        confirmText
      })
      set((state) => ({
        tabs: patchTab(state.tabs, id, {
          writeBusy: false,
          pendingWrite: null,
          writeNotice: `已执行 ${result.kind.toUpperCase()}，影响 ${result.affectedRows} 行，耗时 ${result.durationMs}ms`
        }),
        history: pushHistory(state.history, tab, tab.sql)
      }))
    } catch (error) {
      const message = error instanceof Error ? error.message : '写操作失败'
      set((state) => ({
        tabs: patchTab(state.tabs, id, { writeBusy: false, pendingWrite: null, error: message })
      }))
    }
  },

  cancelWrite: (id) =>
    set((state) => ({ tabs: patchTab(state.tabs, id, { pendingWrite: null, writeBusy: false }) })),

  applyHistory: (sql) => {
    const activeId = get().activeId
    if (!activeId) return
    set((state) => ({ tabs: patchTab(state.tabs, activeId, { sql }) }))
  },

  clearHistory: () => {
    persistHistory([])
    set({ history: [] })
  }
}))

// SQL Tab 会话恢复：只持久化文本与连接信息，不保存查询结果；输入时防抖写入
let persistTimer: ReturnType<typeof setTimeout> | null = null
useWorkspaceStore.subscribe((state) => {
  if (typeof localStorage === 'undefined') return
  if (persistTimer) clearTimeout(persistTimer)
  persistTimer = setTimeout(() => {
    const sqlTabs: PersistedSqlTab[] = state.tabs
      .filter((tab): tab is SqlTab => tab.kind === 'sql')
      .map((tab) => ({
        id: tab.id,
        connectionId: tab.connectionId,
        connectionName: tab.connectionName,
        title: tab.title,
        readonly: tab.readonly,
        ...(tab.pinned ? { pinned: true } : {}),
        dialect: tab.dialect,
        sql: tab.sql.slice(0, 200_000)
      }))
    const active = state.tabs.find((tab) => tab.id === state.activeId)
    writePersistedWorkspace(sqlTabs, active?.kind === 'sql' ? active.id : (sqlTabs[0]?.id ?? null))
  }, 400)
})
