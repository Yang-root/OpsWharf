import { create } from 'zustand'
import type { AlertNotification, AlertRule, AlertRuleInput } from '@shared/api'

function toMessage(error: unknown, fallback = '操作失败'): string {
  return error instanceof Error ? error.message : fallback
}

interface AlertsState {
  rules: AlertRule[]
  notifications: AlertNotification[]
  unreadCount: number
  loaded: boolean
  saving: boolean
  busyId: string | null
  error: string | null
  notice: string | null
  load: () => Promise<void>
  saveRule: (input: AlertRuleInput) => Promise<boolean>
  removeRule: (id: string) => Promise<void>
  setRuleEnabled: (id: string, enabled: boolean) => Promise<void>
  markRead: (ids: string[]) => Promise<void>
  markAllRead: () => Promise<void>
  clearNotifications: () => Promise<void>
  subscribe: () => () => void
  clearNotice: () => void
}

export const useAlertsStore = create<AlertsState>((set, get) => ({
  rules: [],
  notifications: [],
  unreadCount: 0,
  loaded: false,
  saving: false,
  busyId: null,
  error: null,
  notice: null,

  load: async () => {
    try {
      const [rules, list] = await Promise.all([
        window.api.alerts.listRules(),
        window.api.alerts.notifications({ limit: 200 })
      ])
      set({
        rules,
        notifications: list.items,
        unreadCount: list.unreadCount,
        loaded: true,
        error: null
      })
    } catch (error) {
      set({ loaded: true, error: toMessage(error, '加载告警数据失败') })
    }
  },

  saveRule: async (input) => {
    set({ saving: true, error: null, notice: null })
    try {
      const saved = await window.api.alerts.saveRule(input)
      set({ saving: false })
      await get().load()
      set({ notice: `已保存规则「${saved.name}」` })
      return true
    } catch (error) {
      set({ saving: false, error: toMessage(error, '保存规则失败') })
      return false
    }
  },

  removeRule: async (id) => {
    const rule = get().rules.find((item) => item.id === id)
    set({ error: null, notice: null })
    try {
      await window.api.alerts.removeRule(id)
      await get().load()
      set({ notice: rule ? `已删除规则「${rule.name}」` : '规则已删除' })
    } catch (error) {
      set({ error: toMessage(error, '删除规则失败') })
    }
  },

  setRuleEnabled: async (id, enabled) => {
    set({ busyId: id, error: null, notice: null })
    try {
      const saved = await window.api.alerts.setRuleEnabled({ id, enabled })
      set({ busyId: null })
      await get().load()
      set({ notice: saved.enabled ? `已启用规则「${saved.name}」` : `已暂停规则「${saved.name}」` })
    } catch (error) {
      set({ busyId: null, error: toMessage(error, '更新规则状态失败') })
    }
  },

  markRead: async (ids) => {
    if (ids.length === 0) return
    set({ error: null })
    try {
      const list = await window.api.alerts.markRead(ids)
      set({ notifications: list.items, unreadCount: list.unreadCount })
    } catch (error) {
      set({ error: toMessage(error, '标记已读失败') })
    }
  },

  markAllRead: async () => {
    set({ error: null, notice: null })
    try {
      const list = await window.api.alerts.markAllRead()
      set({ notifications: list.items, unreadCount: list.unreadCount })
    } catch (error) {
      set({ error: toMessage(error, '全部已读失败') })
    }
  },

  clearNotifications: async () => {
    set({ error: null, notice: null })
    try {
      const list = await window.api.alerts.clearNotifications()
      set({ notifications: list.items, unreadCount: list.unreadCount, notice: '已清空站内通知' })
    } catch (error) {
      set({ error: toMessage(error, '清空通知失败') })
    }
  },

  subscribe: () =>
    window.api.alerts.onChange(() => {
      void get().load()
    }),

  clearNotice: () => set({ notice: null })
}))
