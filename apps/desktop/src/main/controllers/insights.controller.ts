import type { IpcMain } from 'electron'
import type { InsightsApi } from '../../shared/insights'
import { insightsService } from '../services/insights.service'
import { safeText } from '../services/insights-logs'

export function registerInsightsController(ipc: IpcMain): void {
  function register<T>(action: keyof InsightsApi, handler: (input: T) => Promise<unknown>) {
    ipc.handle('insights:' + action, async (_, input: T) => {
      try {
        return { ok: true, data: await handler(input) }
      } catch (error) {
        const message = error instanceof Error ? safeText(error.message).slice(0, 200) : '操作失败'
        return { ok: false, error: message }
      }
    })
  }
  register('state', insightsService.state)
  register('relations', insightsService.relations)
  register('draft', insightsService.draft)
  register('review', insightsService.review)
  register('run', insightsService.run)
  register('logs', insightsService.logs)
  register('link', insightsService.link)
  register('unlink', insightsService.unlink)
}
