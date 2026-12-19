import type { IpcMain } from 'electron'
import { getActivitySummary } from '../services/activity.service'

export function registerActivityController(ipc: IpcMain): void {
  ipc.handle('activity:summary', () => getActivitySummary())
}