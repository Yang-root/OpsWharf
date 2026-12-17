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

import { feishu } from '../services/feishu.service'
import type { FeishuInput } from '../../shared/feishu'

export function registerAlertController(ipc: IpcMain): void {
  ipc.handle('feishu:state', () => feishu.state())
  ipc.handle('feishu:save', (_, input: FeishuInput) => feishu.save(input))
  ipc.handle('feishu:test', (_, revision: string) => feishu.test(revision))
  ipc.handle('feishu:clear', (_, revision: string) => feishu.clear(revision))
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
