import { create } from 'zustand'
import type {
  FaultCreateInput,
  FaultEventDetail,
  FaultEventSummary,
  FaultPolicy,
  FaultPolicyInput,
  FaultRecoveryPreview
} from '@shared/api'

function toMessage(error: unknown, fallback = '操作失败'): string {
  return error instanceof Error ? error.message : fallback
}

export interface FaultCreateRequest {
  connectionId?: string
  project?: string
}

interface FaultState {
  events: FaultEventSummary[]
  policies: FaultPolicy[]
  selectedId: string | null
  detail: FaultEventDetail | null
  preview: FaultRecoveryPreview | null
  createRequest: FaultCreateRequest | null
  loading: boolean
  detailLoading: boolean
  busy: boolean
  error: string | null
  notice: string | null
  load: () => Promise<void>
  loadPolicies: () => Promise<void>
  select: (id: string | null) => Promise<void>
  loadDetail: (id: string) => Promise<void>
  create: (input: FaultCreateInput) => Promise<FaultEventDetail | null>
  diagnose: (runPlaybook: boolean) => Promise<void>
  prepare: () => Promise<void>
  execute: (confirmedName?: string) => Promise<void>
  stop: (reason: string) => Promise<void>
  savePolicy: (input: FaultPolicyInput) => Promise<boolean>
  removePolicy: (id: string) => Promise<void>
  requestCreate: (prefill: FaultCreateRequest) => void
  clearCreateRequest: () => void
  clearPreview: () => void
  subscribe: () => () => void
  clearNotice: () => void
  clearError: () => void
}

export const useFaultStore = create<FaultState>((set, get) => ({
  events: [],
  policies: [],
  selectedId: null,
  detail: null,
  preview: null,
  createRequest: null,
  loading: false,
  detailLoading: false,
  busy: false,
  error: null,
  notice: null,

  load: async () => {
    set({ loading: true })
    try {
      const [events, policies] = await Promise.all([
        window.api.fault.listEvents({ limit: 200, includeAllActive: true }),
        window.api.fault.listPolicies()
      ])
      set({ events, policies, loading: false, error: null })
    } catch (error) {
      set({ loading: false, error: toMessage(error, '加载故障事件失败') })
    }
  },

  loadPolicies: async () => {
    try {
      set({ policies: await window.api.fault.listPolicies(), error: null })
    } catch (error) {
      set({ error: toMessage(error, '加载故障策略失败') })
    }
  },

  select: async (id) => {
    if (!id) {
      set({ selectedId: null, detail: null, preview: null })
      return
    }
    set({ selectedId: id, detail: null, preview: null })
    await get().loadDetail(id)
  },

  loadDetail: async (id) => {
    set({ detailLoading: true })
    try {
      const detail = await window.api.fault.detail(id)
      if (get().selectedId !== id) return
      set({ detail, detailLoading: false, error: null })
    } catch (error) {
      if (get().selectedId !== id) return
      set({ detailLoading: false, error: toMessage(error, '加载事件详情失败') })
    }
  },

  create: async (input) => {
    set({ busy: true, error: null, notice: null })
    try {
      const event = await window.api.fault.create(input)
      set({ busy: false, selectedId: event.id, detail: event })
      await get().load()
      // 建立后立即诊断，避免用户多点一步
      await get().loadDetail(event.id)
      void get().diagnose(false)
      return event
    } catch (error) {
      set({ busy: false, error: toMessage(error, '建立故障事件失败') })
      return null
    }
  },

  diagnose: async (runPlaybook) => {
    const eventId = get().detail?.id
    if (!eventId) return
    set({ busy: true, error: null, notice: null })
    try {
      const detail = await window.api.fault.diagnose({
        eventId,
        runDiagnosisPlaybook: runPlaybook
      })
      if (get().selectedId === eventId) set({ detail })
      await get().load()
      set({ busy: false, notice: '诊断完成，请确认恢复方案' })
    } catch (error) {
      set({ busy: false, error: toMessage(error, '诊断失败') })
    }
  },

  prepare: async () => {
    const eventId = get().detail?.id
    if (!eventId) return
    set({ busy: true, error: null, notice: null })
    try {
      const preview = await window.api.fault.prepareRecover({ eventId })
      if (get().selectedId !== eventId) { set({ busy: false }); return }
      set({ preview, busy: false })
      await get().loadDetail(eventId)
    } catch (error) {
      set({ busy: false, error: toMessage(error, '生成恢复预览失败') })
    }
  },

  execute: async (confirmedName) => {
    const detail = get().detail
    const preview = get().preview
    if (!detail || !preview) return
    set({ busy: true, error: null, notice: null })
    try {
      const result = await window.api.fault.executeRecover({
        eventId: detail.id,
        previewId: preview.previewId,
        requireConfirm: true,
        ...(confirmedName ? { confirmedName } : {})
      })
      set({ preview: null, busy: false })
      await get().loadDetail(detail.id)
      await get().load()
      if (result.ok) {
        set({ notice: result.message })
      } else {
        set({ error: result.message })
      }
    } catch (error) {
      if (get().selectedId === detail.id) {
        set({ preview: null })
        await get().loadDetail(detail.id)
      }
      set({ busy: false, error: toMessage(error, '执行恢复失败') })
    }
  },

  stop: async (reason) => {
    const eventId = get().detail?.id
    if (!eventId) return
    set({ busy: true, error: null, notice: null })
    try {
      await window.api.fault.stop({ eventId, reason })
      await get().loadDetail(eventId)
      await get().load()
      set({ busy: false, preview: null, notice: '已停止，转人工处理' })
    } catch (error) {
      set({ busy: false, error: toMessage(error, '停止事件失败') })
    }
  },

  savePolicy: async (input) => {
    set({ busy: true, error: null, notice: null })
    try {
      const saved = await window.api.fault.savePolicy(input)
      set({ busy: false, notice: `已保存策略：${saved.connectionName}` })
      await get().loadPolicies()
      return true
    } catch (error) {
      set({ busy: false, error: toMessage(error, '保存策略失败') })
      return false
    }
  },

  removePolicy: async (id) => {
    set({ busy: true, error: null, notice: null })
    try {
      await window.api.fault.removePolicy(id)
      set({ busy: false, notice: '策略已删除' })
      await get().loadPolicies()
    } catch (error) {
      set({ busy: false, error: toMessage(error, '删除策略失败') })
    }
  },

  requestCreate: (prefill) => set({ createRequest: prefill }),
  clearCreateRequest: () => set({ createRequest: null }),
  clearPreview: () => set({ preview: null }),
  clearNotice: () => set({ notice: null }),
  clearError: () => set({ error: null }),

  subscribe: () =>
    window.api.fault.onEvent((event) => {
      void get().load()
      if (get().selectedId === event.eventId) {
        void get().loadDetail(event.eventId)
      }
    })
}))
