import { create } from 'zustand'
import type {
  DashboardSaveResult,
  DashboardState,
  DashboardWidget,
  DashboardWidgetInput,
  QueryResult
} from '@shared/api'

export interface DashboardRuntime {
  result: QueryResult | null
  error: string | null
  loading: boolean
  /** 本次会话最近一次刷新时间，不落盘 */
  refreshedAt: string | null
}

interface DashboardStore {
  widgets: DashboardWidget[]
  refreshIntervalSeconds: number
  runtimes: Record<string, DashboardRuntime>
  loaded: boolean
  loading: boolean
  refreshingAll: boolean
  error: string | null
  notice: string | null
  load: () => Promise<void>
  saveWidget: (input: DashboardWidgetInput) => Promise<DashboardSaveResult>
  removeWidget: (id: string) => Promise<void>
  renameWidget: (id: string, title: string) => Promise<void>
  moveWidget: (id: string, direction: 'up' | 'down') => Promise<void>
  setRefreshInterval: (seconds: number) => Promise<void>
  refreshWidget: (id: string) => Promise<void>
  refreshAll: () => Promise<void>
  /** 仅刷新尚无结果的卡片；打开仪表盘时使用 */
  refreshPending: () => Promise<void>
  clearNotice: () => void
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

const EMPTY_RUNTIME: DashboardRuntime = {
  result: null,
  error: null,
  loading: false,
  refreshedAt: null
}

export const useDashboardStore = create<DashboardStore>((set, get) => {
  function applyState(state: DashboardState): void {
    set({
      widgets: state.widgets,
      refreshIntervalSeconds: state.refreshIntervalSeconds
    })
  }

  async function refreshWidget(id: string): Promise<void> {
    const widget = get().widgets.find((item) => item.id === id)
    if (!widget) return

    set((state) => ({
      runtimes: {
        ...state.runtimes,
        [id]: { ...(state.runtimes[id] ?? EMPTY_RUNTIME), loading: true, error: null }
      }
    }))

    try {
      const result = await window.api.query.run({
        connectionId: widget.connectionId,
        sql: widget.sql
      })
      set((state) => ({
        runtimes: {
          ...state.runtimes,
          [id]: {
            result,
            error: null,
            loading: false,
            refreshedAt: new Date().toISOString()
          }
        }
      }))
    } catch (error) {
      set((state) => ({
        runtimes: {
          ...state.runtimes,
          [id]: {
            ...(state.runtimes[id] ?? EMPTY_RUNTIME),
            loading: false,
            error: messageOf(error)
          }
        }
      }))
    }
  }

  return {
    widgets: [],
    refreshIntervalSeconds: 0,
    runtimes: {},
    loaded: false,
    loading: false,
    refreshingAll: false,
    error: null,
    notice: null,

    load: async () => {
      if (get().loading) return
      set({ loading: true, error: null })
      try {
        const state = await window.api.dashboard.list()
        applyState(state)
        set({ loaded: true, loading: false })
      } catch (error) {
        set({ loading: false, loaded: true, error: messageOf(error) })
      }
    },

    saveWidget: async (input) => {
      const result = await window.api.dashboard.saveWidget(input)
      applyState(result.state)
      set({
        loaded: true,
        notice: result.created ? '已加入仪表盘' : '已更新仪表盘卡片'
      })
      return result
    },

    removeWidget: async (id) => {
      const state = await window.api.dashboard.removeWidget(id)
      applyState(state)
      set((current) => {
        const runtimes = { ...current.runtimes }
        delete runtimes[id]
        return { runtimes, notice: '已删除卡片', error: null }
      })
    },

    renameWidget: async (id, title) => {
      const widget = get().widgets.find((item) => item.id === id)
      if (!widget) return
      const state = await window.api.dashboard.saveWidget({
        id,
        title,
        connectionId: widget.connectionId,
        sql: widget.sql,
        chart: widget.chart
      })
      applyState(state.state)
      set({ notice: '已重命名卡片' })
    },

    moveWidget: async (id, direction) => {
      const widgets = get().widgets
      const index = widgets.findIndex((item) => item.id === id)
      if (index === -1) return
      const target = direction === 'up' ? index - 1 : index + 1
      if (target < 0 || target >= widgets.length) return
      const ids = widgets.map((item) => item.id)
      const current = ids[index]
      ids[index] = ids[target]
      ids[target] = current
      const state = await window.api.dashboard.reorderWidgets(ids)
      applyState(state)
    },

    setRefreshInterval: async (seconds) => {
      const state = await window.api.dashboard.setRefreshInterval(seconds)
      applyState(state)
      set({
        notice: seconds === 0 ? '已关闭自动刷新' : `自动刷新已设为 ${seconds / 60} 分钟`
      })
    },

    refreshWidget,
    refreshAll: async () => {
      if (get().refreshingAll) return
      set({ refreshingAll: true, error: null })
      try {
        for (const widget of get().widgets) {
          await refreshWidget(widget.id)
        }
      } finally {
        set({ refreshingAll: false })
      }
    },

    refreshPending: async () => {
      const pending = get().widgets.filter((widget) => {
        const runtime = get().runtimes[widget.id]
        return !runtime?.result && !runtime?.loading
      })
      for (const widget of pending) {
        await refreshWidget(widget.id)
      }
    },

    clearNotice: () => set({ notice: null })
  }
})
