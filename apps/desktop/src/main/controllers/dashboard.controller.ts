import type { IpcMain } from 'electron'
import type { DashboardWidgetInput } from '../../shared/api'
import {
  listDashboard,
  removeDashboardWidget,
  reorderDashboardWidgets,
  saveDashboardWidget,
  setDashboardRefreshInterval
} from '../services/dashboard.service'

export function registerDashboardController(ipc: IpcMain): void {
  ipc.handle('dashboard:list', () => listDashboard())
  ipc.handle('dashboard:saveWidget', (_event, input: DashboardWidgetInput) =>
    saveDashboardWidget(input)
  )
  ipc.handle('dashboard:removeWidget', (_event, id: string) => removeDashboardWidget(id))
  ipc.handle('dashboard:reorderWidgets', (_event, ids: string[]) => reorderDashboardWidgets(ids))
  ipc.handle('dashboard:setRefreshInterval', (_event, seconds: number) =>
    setDashboardRefreshInterval(seconds)
  )
}
