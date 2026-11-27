import { create } from 'zustand'
import type { ConnectionSummary, QueryResult, SqlWriteKind } from '@shared/api'
import { parseHistory, type HistoryEntry } from '../lib/history'

const HISTORY_KEY = 'ops:sql-history:v1'
const MAX_HISTORY = 100

interface BaseTab {
  id: string
  connectionId: string
  /** 连接名称，写操作二次确认必须与它一致 */
  connectionName: string
  /** Tab 显示名，可重命名 */
  title: string
  readonly: boolean
}

export interface PendingWrite {
  kind: SqlWriteKind
  statement: string
  estimatedRows: number | null
}

export interface SqlTab extends BaseTab {
  kind: 'sql'
  sql: string
  /** 当前编辑器选中的片段，供 Copilot 上下文使用 */
  selection: string
  result: QueryResult | null
  error: string | null
  running: boolean
  /** 待确认的写语句；非空时界面显示确认弹窗 */
  pendingWrite: PendingWrite | null
  writeBusy: boolean
  writeNotice: string | null
}

export interface RedisTab extends BaseTab {
  kind: 'redis'
  db: number
}

export interface SshTab extends BaseTab {
  kind: 'ssh'
}

export type WorkspaceTab = SqlTab | RedisTab | SshTab

interface WorkspaceState {
  tabs: WorkspaceTab[]
  activeId: string | null
  history: HistoryEntry[]
  openSqlTab: (connection: ConnectionSummary, forceNew?: boolean) => void
  duplicateSqlTab: (id: string) => void
  openRedisTab: (connection: ConnectionSummary) => void
  openSshTab: (connection: ConnectionSummary) => void
  closeTab: (id: string) => void
  setActive: (id: string) => void
  renameTab: (id: string, title: string) => void
  updateSql: (id: string, sql: string) => void
  updateSelection: (id: string, selection: string) => void
  run: (id: string) => Promise<void>
  confirmWrite: (id: string, confirmText: string) => Promise<void>
  cancelWrite: (id: string) => void
  applyHistory: (sql: string) => void
  clearHistory: () => void
}

let tabSeq = 0
let historySeq = 0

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

function uniqueTitle(tabs: WorkspaceTab[], desired: string): string {
  if (!tabs.some((tab) => tab.title === desired)) return desired
  let index = 2
  while (tabs.some((tab) => tab.title === `${desired} #${index}`)) index += 1
  return `${desired} #${index}`
}

function sqlTabCount(tabs: WorkspaceTab[], connectionId: string): number {
  return tabs.filter((tab) => tab.kind === 'sql' && tab.connectionId === connectionId).length
}

export const useWorkspaceStore = create<WorkspaceState>((set, get) => ({
  tabs: [],
  activeId: null,
  history: readStoredHistory(),

  openSqlTab: (connection, forceNew = false) => {
    if (!forceNew) {
      const existing = get().tabs.find((tab) => tab.connectionId === connection.id)
      if (existing) {
        set({ activeId: existing.id })
        return
      }
    }

    tabSeq += 1
    const count = sqlTabCount(get().tabs, connection.id)
    const title = uniqueTitle(
      get().tabs,
      count === 0 ? connection.name : `${connection.name} #${count + 1}`
    )
    const tab: SqlTab = {
      kind: 'sql',
      id: `sql-${connection.id}-${tabSeq}`,
      connectionId: connection.id,
      connectionName: connection.name,
      title,
      readonly: connection.readonly,
      sql: 'SELECT 1;',
      selection: '',
      result: null,
      error: null,
      running: false,
      pendingWrite: null,
      writeBusy: false,
      writeNotice: null
    }
    set((state) => ({ tabs: [...state.tabs, tab], activeId: tab.id }))
  },

  duplicateSqlTab: (id) => {
    const source = get().tabs.find((tab) => tab.id === id)
    if (!source || source.kind !== 'sql') return

    tabSeq += 1
    const count = sqlTabCount(get().tabs, source.connectionId)
    const tab: SqlTab = {
      ...source,
      id: `sql-${source.connectionId}-${tabSeq}`,
      title: uniqueTitle(get().tabs, `${source.connectionName} #${count + 1}`),
      selection: '',
      result: null,
      error: null,
      running: false,
      pendingWrite: null,
      writeBusy: false,
      writeNotice: null
    }
    set((state) => ({ tabs: [...state.tabs, tab], activeId: tab.id }))
  },

  openRedisTab: (connection) => {
    const existing = get().tabs.find((tab) => tab.connectionId === connection.id)
    if (existing) {
      set({ activeId: existing.id })
      return
    }

    const parsedDb = Number.parseInt(connection.database || '0', 10)
    tabSeq += 1
    const tab: RedisTab = {
      kind: 'redis',
      id: `redis-${connection.id}-${tabSeq}`,
      connectionId: connection.id,
      connectionName: connection.name,
      title: connection.name,
      readonly: connection.readonly,
      db: Number.isInteger(parsedDb) && parsedDb >= 0 ? parsedDb : 0
    }
    set((state) => ({ tabs: [...state.tabs, tab], activeId: tab.id }))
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

  closeTab: (id) => {
    set((state) => {
      const index = state.tabs.findIndex((tab) => tab.id === id)
      const tabs = state.tabs.filter((tab) => tab.id !== id)
      let activeId = state.activeId
      if (activeId === id) {
        const next = tabs[index] ?? tabs[index - 1] ?? null
        activeId = next ? next.id : null
      }
      return { tabs, activeId }
    })
  },

  setActive: (id) => set({ activeId: id }),

  renameTab: (id, title) => {
    const text = title.trim().replace(/\s+/g, ' ').slice(0, 40)
    if (!text) return
    set((state) => ({
      tabs: state.tabs.map((tab) =>
        tab.id === id && tab.kind === 'sql' ? { ...tab, title: text } : tab
      )
    }))
  },

  updateSql: (id, sql) => set((state) => ({ tabs: patchTab(state.tabs, id, { sql }) })),

  updateSelection: (id, selection) =>
    set((state) => ({ tabs: patchTab(state.tabs, id, { selection }) })),

  run: async (id) => {
    const tab = get().tabs.find((item) => item.id === id)
    if (!tab || tab.kind !== 'sql' || !tab.sql.trim() || tab.running) return

    set((state) => ({
      tabs: patchTab(state.tabs, id, { running: true, error: null, writeNotice: null })
    }))

    try {
      // 先分类：写语句只弹确认框，不在这里执行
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
        tabs: patchTab(state.tabs, id, { running: false, result, error: null }),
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
