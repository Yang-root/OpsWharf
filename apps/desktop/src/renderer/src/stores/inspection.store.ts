import { create } from 'zustand'
import type {
  InspectionExportFormat,
  InspectionReport,
  InspectionTemplateSummary
} from '@shared/api'

export const INSPECTION_MAX_CONNECTIONS = 10

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : '巡检失败'
}

interface InspectionState {
  templates: InspectionTemplateSummary[]
  templatesLoaded: boolean
  templateId: string | null
  selectedIds: string[]
  running: boolean
  error: string | null
  notice: string | null
  report: InspectionReport | null
  loadTemplates: () => Promise<void>
  selectTemplate: (id: string) => void
  toggleConnection: (id: string) => void
  setSelectedIds: (ids: string[]) => void
  run: () => Promise<void>
  exportReport: (format: InspectionExportFormat) => Promise<void>
  clearNotice: () => void
}

export const useInspectionStore = create<InspectionState>((set, get) => ({
  templates: [],
  templatesLoaded: false,
  templateId: null,
  selectedIds: [],
  running: false,
  error: null,
  notice: null,
  report: null,

  loadTemplates: async () => {
    if (get().templatesLoaded) return
    try {
      const templates = await window.api.inspection.templates()
      set((state) => ({
        templates,
        templatesLoaded: true,
        templateId:
          state.templateId && templates.some((item) => item.id === state.templateId)
            ? state.templateId
            : (templates[0]?.id ?? null)
      }))
    } catch (error) {
      set({ templatesLoaded: true, error: toMessage(error) })
    }
  },

  selectTemplate: (id) => {
    if (get().running) return
    const exists = get().templates.some((item) => item.id === id)
    if (!exists) return
    set({ templateId: id, selectedIds: [], report: null, error: null, notice: null })
  },

  toggleConnection: (id) => {
    if (get().running) return
    set((state) => {
      if (state.selectedIds.includes(id)) {
        return { selectedIds: state.selectedIds.filter((item) => item !== id), error: null }
      }
      if (state.selectedIds.length >= INSPECTION_MAX_CONNECTIONS) {
        return { error: `单次巡检最多 ${INSPECTION_MAX_CONNECTIONS} 个连接` }
      }
      return { selectedIds: [...state.selectedIds, id], error: null }
    })
  },

  setSelectedIds: (ids) => {
    if (get().running) return
    const unique = [...new Set(ids)]
    set({
      selectedIds: unique.slice(0, INSPECTION_MAX_CONNECTIONS),
      error:
        unique.length > INSPECTION_MAX_CONNECTIONS
          ? `单次巡检最多 ${INSPECTION_MAX_CONNECTIONS} 个连接`
          : null
    })
  },

  run: async () => {
    const { templateId, selectedIds, running } = get()
    if (running) return
    if (!templateId) {
      set({ error: '请先选择巡检模板' })
      return
    }
    if (selectedIds.length === 0) {
      set({ error: '请选择至少一个连接' })
      return
    }

    set({ running: true, error: null, notice: null })
    try {
      const report = await window.api.inspection.run({ templateId, connectionIds: selectedIds })
      set({ running: false, report })
    } catch (error) {
      set({ running: false, error: toMessage(error) })
    }
  },

  exportReport: async (format) => {
    const report = get().report
    if (!report) return
    set({ error: null, notice: null })
    try {
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')
      const result = await window.api.inspection.exportReport({
        defaultName: `inspection-${report.templateId}-${stamp}`,
        format,
        report
      })
      set({ notice: result.saved ? `已导出：${result.path}` : null })
    } catch (error) {
      set({ error: toMessage(error) })
    }
  },

  clearNotice: () => set({ notice: null })
}))
