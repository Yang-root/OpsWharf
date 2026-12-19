import type { ProgressListener, TaskProgress } from '../../../shared/task-progress'

export interface ReportSession<R> {
  running: boolean
  error: string | null
  report: R | null
  progress: TaskProgress | null
  history: R[]
  openReport: (index: number) => void
  clearHistory: () => void
  applyReport: (report: R) => void
  execute: (operation: (notify: ProgressListener) => Promise<R>) => Promise<void>
}

type Snapshot<R> = Pick<ReportSession<R>, 'running' | 'error' | 'report' | 'history' | 'progress'>

/** 窗口级只读报告。任务完成、切换快照和 AI 打开报告均不回填执行参数。 */
export function reportSession<R>(
  set: (patch: Partial<Snapshot<R>>) => void,
  get: () => Snapshot<R>,
  failure: string
): ReportSession<R> {
  let generation = 0
  const applyReport = (report: R) => {
    generation++
    const history = [report, ...get().history.filter(item => item !== report)].slice(0, 5)
    set({ report, history, error: null, progress: null, running: false })
  }
  return {
    running: false, report: null, error: null, history: [], progress: null,
    applyReport,
    openReport(index) {
      const { running, history } = get()
      if (!running && history[index]) set({ report: history[index], error: null })
    },
    clearHistory() {
      if (!get().running) set({ history: [], report: null })
    },
    async execute(operation) {
      if (get().running) return
      const current = ++generation
      set({ running: true, error: null, progress: null, report: null })
      try {
        const report = await operation(progress => {
          if (current === generation) set({ progress })
        })
        if (current === generation) applyReport(report)
      } catch (error) {
        if (current !== generation) return
        generation++
        set({ running: false, progress: null, error: error instanceof Error ? error.message : failure })
      }
    }
  }
}
