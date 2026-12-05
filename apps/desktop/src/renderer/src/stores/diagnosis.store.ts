import { create } from 'zustand'
import type { DiagnosisPlaybookSummary, DiagnosisReport, DiagnosisRunInput } from '@shared/api'

interface DiagnosisState {
  playbooks: DiagnosisPlaybookSummary[]
  report: DiagnosisReport | null
  loaded: boolean
  running: boolean
  error: string | null
  load: () => Promise<void>
  run: (input: DiagnosisRunInput) => Promise<void>
  applyReport: (report: DiagnosisReport) => void
  reset: () => void
}

export const useDiagnosisStore = create<DiagnosisState>((set) => ({
  playbooks: [],
  report: null,
  loaded: false,
  running: false,
  error: null,

  load: async () => {
    try {
      const playbooks = await window.api.diagnosis.playbooks()
      set({ playbooks, loaded: true, error: null })
    } catch (error) {
      set({
        loaded: true,
        error: error instanceof Error ? error.message : '加载诊断剧本失败'
      })
    }
  },

  run: async (input) => {
    set({ running: true, error: null })
    try {
      const report = await window.api.diagnosis.run(input)
      set({ report, running: false })
    } catch (error) {
      set({
        running: false,
        error: error instanceof Error ? error.message : '诊断执行失败'
      })
    }
  },

  applyReport: (report) => set({ report, error: null }),

  reset: () => set({ report: null, error: null })
}))
