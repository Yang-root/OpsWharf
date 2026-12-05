import { create } from 'zustand'
import type { ScheduledRunRecord, ScheduledTask, ScheduledTaskInput } from '@shared/api'

function toMessage(error: unknown, fallback = '操作失败'): string {
  return error instanceof Error ? error.message : fallback
}

let runsRequest = 0

interface ScheduledState {
  tasks: ScheduledTask[]
  loaded: boolean
  selectedId: string | null
  runs: ScheduledRunRecord[]
  runsLoading: boolean
  saving: boolean
  busyId: string | null
  error: string | null
  notice: string | null
  load: () => Promise<void>
  select: (id: string | null) => void
  loadRuns: (taskId?: string) => Promise<void>
  save: (input: ScheduledTaskInput) => Promise<boolean>
  remove: (id: string) => Promise<void>
  setEnabled: (id: string, enabled: boolean) => Promise<void>
  runNow: (id: string) => Promise<void>
  subscribe: () => () => void
  clearNotice: () => void
}

export const useScheduledStore = create<ScheduledState>((set, get) => ({
  tasks: [],
  loaded: false,
  selectedId: null,
  runs: [],
  runsLoading: false,
  saving: false,
  busyId: null,
  error: null,
  notice: null,

  load: async () => {
    try {
      const tasks = await window.api.scheduled.list()
      const current = get().selectedId
      const selectedId =
        current && tasks.some((item) => item.id === current) ? current : (tasks[0]?.id ?? null)
      set({ tasks, loaded: true, selectedId, error: null })
      await get().loadRuns(selectedId ?? undefined)
    } catch (error) {
      set({ loaded: true, error: toMessage(error, '加载定时任务失败') })
    }
  },

  select: (id) => {
    if (get().selectedId === id) return
    set({ selectedId: id, runs: [] })
    if (id) void get().loadRuns(id)
  },

  loadRuns: async (taskId) => {
    const id = taskId ?? get().selectedId
    if (!id) {
      set({ runs: [], runsLoading: false })
      return
    }
    const request = ++runsRequest
    set({ runsLoading: true })
    try {
      const runs = await window.api.scheduled.runs({ taskId: id, limit: 50 })
      if (request !== runsRequest) return
      set({ runs, runsLoading: false })
    } catch (error) {
      if (request !== runsRequest) return
      set({ runsLoading: false, error: toMessage(error, '加载运行历史失败') })
    }
  },

  save: async (input) => {
    set({ saving: true, error: null, notice: null })
    try {
      const saved = await window.api.scheduled.save(input)
      set({ saving: false, selectedId: saved.id })
      await get().load()
      set({ notice: `已保存任务「${saved.name}」` })
      return true
    } catch (error) {
      set({ saving: false, error: toMessage(error, '保存任务失败') })
      return false
    }
  },

  remove: async (id) => {
    const task = get().tasks.find((item) => item.id === id)
    set({ error: null, notice: null })
    try {
      await window.api.scheduled.remove(id)
      if (get().selectedId === id) set({ selectedId: null })
      await get().load()
      set({ notice: task ? `已删除任务「${task.name}」` : '任务已删除' })
    } catch (error) {
      set({ error: toMessage(error, '删除任务失败') })
    }
  },

  setEnabled: async (id, enabled) => {
    set({ busyId: id, error: null, notice: null })
    try {
      const saved = await window.api.scheduled.setEnabled({ id, enabled })
      set({ busyId: null })
      await get().load()
      set({ notice: saved.enabled ? `已恢复任务「${saved.name}」` : `已暂停任务「${saved.name}」` })
    } catch (error) {
      set({ busyId: null, error: toMessage(error, '更新任务状态失败') })
    }
  },

  runNow: async (id) => {
    set({ busyId: id, error: null, notice: null })
    try {
      const result = await window.api.scheduled.run(id)
      set({ busyId: null })
      if (result.accepted) {
        set({ notice: '任务已触发，运行完成后会出现在历史记录中' })
      } else {
        set({ error: result.message ?? '任务未能启动' })
      }
    } catch (error) {
      set({ busyId: null, error: toMessage(error, '触发任务失败') })
    }
  },

  subscribe: () =>
    window.api.scheduled.onChange(() => {
      void get().load()
    }),

  clearNotice: () => set({ notice: null })
}))
