import { useEffect } from 'react'
import { useAlertsStore } from '../stores/alerts.store'
import { useDashboardStore } from '../stores/dashboard.store'
import { useInspectionStore } from '../stores/inspection.store'
import { useScheduledStore } from '../stores/scheduled.store'
import { notify } from './feedback'

/** 页面保留错误上下文，普通成功反馈统一为短提示。 */
export function useStoreFeedback(): void {
  useEffect(() => {
    const sources = [useAlertsStore, useDashboardStore, useInspectionStore, useScheduledStore]
    const unsubscribe = sources.map((source) => source.subscribe((state) => {
      if (!state.notice) return
      if (state.notice.startsWith('已取消')) { state.clearNotice(); return }
      notify(state.notice)
      state.clearNotice()
    }))
    return () => unsubscribe.forEach((stop) => stop())
  }, [])
}
