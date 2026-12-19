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
  selection: number
  detailRequest: number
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
  create: (input: FaultCreateInput, runPlaybook?: boolean) => Promise<FaultEventDetail | null>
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
  selection: 0,
  detailRequest: 0,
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
      set({ events, policies, loading: false })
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

  select: async id => {
    set(state => ({ selection: state.selection + 1, selectedId: id, detail: null,
      preview: null, notice: null, error: null, detailLoading: false }))
    if (id) await get().loadDetail(id)
  },

  loadDetail: async id => {
    if (get().selectedId !== id) return
    const request = get().detailRequest + 1
    set({ detailLoading: true, detailRequest: request })
    try {
      const detail = await window.api.fault.detail(id)
      if (get().selectedId !== id || request !== get().detailRequest) return
      set({ detail, detailLoading: false, error: null })
    } catch (error) {
      if (get().selectedId !== id || request !== get().detailRequest) return
      set({ detailLoading: false, error: toMessage(error, '加载事件详情失败') })
    }
  },

  create: async (input, runPlaybook = false) => {
    if (get().busy) return null
    const selection = get().selection
    set({ busy: true, error: null, notice: null })
    try {
      const event = await window.api.fault.create(input)
      if (get().selection !== selection) {
        set({ busy: false })
        void get().load()
        return event
      }
      set(state => ({ busy: false, selection: selection + 1, detailRequest: state.detailRequest + 1,
        detailLoading: false, selectedId: event.id, detail: event, preview: null }))
      if (event.status === 'open') void get().diagnose(runPlaybook)
      else {
        set({ notice: '已打开已有事件，保留原诊断和处理进度' })
        void get().load()
      }
      return event
    } catch (error) {
      set({ busy: false, error: get().selection === selection ? toMessage(error, '建立故障事件失败') : null })
      return null
    }
  },

  diagnose: async runPlaybook => {
    const { detail: target, selection, busy, selectedId } = get()
    if (busy || !target || target.id !== selectedId || target.status !== 'open') return
    set({ busy: true, error: null, notice: null, preview: null })
    try {
      const detail = await window.api.fault.diagnose({
        eventId: target.id, runDiagnosisPlaybook: runPlaybook
      })
      if (get().selection === selection && detail.id === target.id) {
        set(state => ({ detail, detailRequest: state.detailRequest + 1, detailLoading: false,
          notice: detail.status === 'waiting-confirm' ? '诊断完成，请核对证据和恢复方案' : null,
          error: detail.status === 'failed' ? detail.conclusion || '诊断失败' : null }))
      }
      void get().load()
    } catch (error) {
      if (get().selection === selection) set({ error: toMessage(error, '诊断失败') })
    } finally {
      set({ busy: false })
    }
  },

  prepare: async () => {
    const eventId = get().detail?.id
    const selection = get().selection
    if (!eventId || get().busy) return
    set({ busy: true, error: null, notice: null })
    try {
      const preview = await window.api.fault.prepareRecover({ eventId })
      if (get().selection !== selection || preview.eventId !== eventId) { set({ busy: false }); return }
      set({ preview, busy: false })
      await get().loadDetail(eventId)
    } catch (error) {
      set({ busy: false, error: get().selection === selection ? toMessage(error, '生成恢复预览失败') : null })
    }
  },

  execute: async (confirmedName) => {
    const detail = get().detail
    const preview = get().preview
    const selection = get().selection
    if (get().busy || !detail || !preview || preview.eventId !== detail.id ||
      get().selectedId !== detail.id || detail.status !== 'waiting-confirm') return
    set({ busy: true, error: null, notice: null })
    try {
      const result = await window.api.fault.executeRecover({
        eventId: detail.id,
        previewId: preview.previewId,
        requireConfirm: true,
        ...(confirmedName ? { confirmedName } : {})
      })
      if (get().selection === selection) {
        set({ preview: null })
        await get().loadDetail(detail.id)
      }
      await get().load()
      if (get().selection !== selection) return
      if (result.ok) {
        set({ notice: result.message })
      } else {
        set({ error: result.message })
      }
    } catch (error) {
      if (get().selection === selection) {
        set({ preview: null })
        await get().loadDetail(detail.id)
      }
      if (get().selection === selection) set({ error: toMessage(error, '执行恢复失败') })
    } finally {
      set({ busy: false })
    }
  },

  stop: async (reason) => {
    const eventId = get().detail?.id
    const selection = get().selection
    if (!eventId) return
    set({ busy: true, error: null, notice: null })
    try {
      await window.api.fault.stop({ eventId, reason })
      if (get().selection !== selection) {
        set({ busy: false })
        void get().load()
        return
      }
      await get().loadDetail(eventId)
      await get().load()
      if (get().selection !== selection) return
      set({ busy: false, preview: null, notice: '已停止，转人工处理' })
    } catch (error) {
      set({ busy: false, error: get().selection === selection ? toMessage(error, '停止事件失败') : null })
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
