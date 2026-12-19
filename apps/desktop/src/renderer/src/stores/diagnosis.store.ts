import { reportSession, type ReportSession } from './report-session'
import { create } from 'zustand'
import type { DiagnosisPlaybookSummary, DiagnosisReport, DiagnosisRunInput } from '@shared/api'

interface DiagnosisState extends ReportSession<DiagnosisReport> {
  playbooks: DiagnosisPlaybookSummary[]
  loaded: boolean
  load: () => Promise<void>
  run: (input: DiagnosisRunInput) => Promise<void>
  reset: () => void
}

export const useDiagnosisStore = create<DiagnosisState>((set, get) => ({
  playbooks: [],
  ...reportSession<DiagnosisReport>(set, get, '诊断执行失败'),
  loaded: false,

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

  run: input => get().execute(notify => window.api.diagnosis.run(input, notify)),
  reset: () => {
    if (!get().running) set({ report: null, error: null })
  }
}))
