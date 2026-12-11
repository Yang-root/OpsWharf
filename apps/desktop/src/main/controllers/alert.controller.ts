import type { IpcMain } from 'electron'
import type {
  AlertCorrelationQueryInput,
  AlertRuleInput,
  AlertRuleToggleInput,
  NotificationQueryInput
} from '../../shared/api'
import { analyzeAlertCorrelations } from '../services/alert-correlation.service'
import {
  clearNotifications,
  listAlertRules,
  listNotifications,
  markAllNotificationsRead,
  markNotificationsRead,
  removeAlertRule,
  saveAlertRule,
  setAlertRuleEnabled
} from '../services/alert.service'

export function registerAlertController(ipc: IpcMain): void {
  ipc.handle('alerts:listRules', () => listAlertRules())
  ipc.handle('alerts:saveRule', (_event, input: AlertRuleInput) => saveAlertRule(input))
  ipc.handle('alerts:removeRule', (_event, id: string) => removeAlertRule(id))
  ipc.handle('alerts:setRuleEnabled', (_event, input: AlertRuleToggleInput) =>
    setAlertRuleEnabled(input)
  )
  ipc.handle('alerts:notifications', (_event, input?: NotificationQueryInput) =>
    listNotifications(input)
  )
  ipc.handle('alerts:correlate', (_event, input?: AlertCorrelationQueryInput) =>
    analyzeAlertCorrelations(input)
  )
  ipc.handle('alerts:markRead', (_event, ids: string[]) => markNotificationsRead(ids))
  ipc.handle('alerts:markAllRead', () => markAllNotificationsRead())
  ipc.handle('alerts:clearNotifications', () => clearNotifications())
}
