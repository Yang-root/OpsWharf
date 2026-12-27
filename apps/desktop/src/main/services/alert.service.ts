import { publishFeishu } from './feishu.service'
import { runSignals } from './feishu.model'
import type { AlertHit } from './alert.model'
import { randomUUID } from 'node:crypto'
import { BrowserWindow } from 'electron'
import type {
  AlertNotification,
  AlertRule,
  AlertRuleInput,
  AlertRuleToggleInput,
  AlertsChangeEvent,
  InspectionReport,
  NotificationList,
  NotificationQueryInput,
  ScheduledRunRecord
} from '../../shared/api'
import {
  MAX_NOTIFICATIONS,
  readAlertStore,
  readNotifications,
  withAlertLock,
  writeAlertStore,
  writeNotifications,
  type StoredAlertRule
} from '../models/alert.repository'
import { readConnections } from '../models/connection.repository'
import {
  applyAlertCooldown,
  buildAlertNotification,
  evaluateAlertRules,
  normalizeAlertRuleInput,
  pruneAlertCooldowns
} from './alert.model'
import { findInspectionTemplate } from './inspection-templates'

let onNewAlerts: (() => void) | undefined
export function setAlertIndexer(callback?: () => void) {
  onNewAlerts = callback
}

function broadcastChange(event: AlertsChangeEvent): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue
    win.webContents.send('alerts:changed', event)
  }
}

function templateNameOf(templateId: string): string {
  return findInspectionTemplate(templateId)?.name ?? templateId
}

function toAlertRule(rule: StoredAlertRule): AlertRule {
  return {
    ...rule,
    connectionIds: [...rule.connectionIds],
    templateName: templateNameOf(rule.templateId)
  }
}

export async function listAlertRules(): Promise<AlertRule[]> {
  const { rules } = await readAlertStore()
  return rules.map(toAlertRule)
}

export async function saveAlertRule(input: AlertRuleInput, expected?: AlertRule): Promise<AlertRule> {
  const templateId = input.templateId.trim()
  const template = findInspectionTemplate(templateId)
  if (!template) throw new Error('巡检模板不存在')

  const normalized = normalizeAlertRuleInput({ ...input, templateId }, template.type)

  if (normalized.connectionIds.length > 0) {
    const connections = await readConnections()
    const byId = new Map(connections.map((item) => [item.id, item]))
    for (const connectionId of normalized.connectionIds) {
      const connection = byId.get(connectionId)
      if (!connection) throw new Error(`连接不存在：${connectionId}`)
      if (connection.type !== template.type) {
        throw new Error(`连接「${connection.name}」类型与巡检模板不匹配`)
      }
    }
  }

  const now = new Date().toISOString()
  const saved = await withAlertLock(async () => {
    const store = await readAlertStore()

    if (input.id) {
      const index = store.rules.findIndex((item) => item.id === input.id)
      if (index < 0) throw new Error('告警规则不存在')
      if (expected && JSON.stringify(toAlertRule(store.rules[index])) !== JSON.stringify(expected)) throw Error('规则已变化')
      const updated: StoredAlertRule = {
        ...store.rules[index],
        ...normalized,
        updatedAt: now
      }
      const rules = [...store.rules]
      rules[index] = updated
      await writeAlertStore({ rules, cooldowns: store.cooldowns })
      return updated
    }

    const created: StoredAlertRule = {
      id: randomUUID(),
      ...normalized,
      createdAt: now,
      updatedAt: now
    }
    await writeAlertStore({ rules: [...store.rules, created], cooldowns: store.cooldowns })
    return created
  })

  broadcastChange({ type: 'rules' })
  return toAlertRule(saved)
}

export async function removeAlertRule(id: string, expected?: AlertRule): Promise<void> {
  await withAlertLock(async () => {
    const store = await readAlertStore()
    if (expected && !store.rules.some(r => r.id === id && JSON.stringify(toAlertRule(r)) === JSON.stringify(expected))) throw Error('规则已变化')
    const rules = store.rules.filter((item) => item.id !== id)
    if (rules.length === store.rules.length) throw new Error('告警规则不存在')
    const cooldowns = pruneAlertCooldowns(
      store.cooldowns,
      new Set(rules.map((item) => item.id)),
      new Date()
    )
    await writeAlertStore({ rules, cooldowns })
  })

  broadcastChange({ type: 'rules' })
}

export async function setAlertRuleEnabled(input: AlertRuleToggleInput): Promise<AlertRule> {
  const saved = await withAlertLock(async () => {
    const store = await readAlertStore()
    const index = store.rules.findIndex((item) => item.id === input.id)
    if (index < 0) throw new Error('告警规则不存在')
    const updated: StoredAlertRule = {
      ...store.rules[index],
      enabled: input.enabled === true,
      updatedAt: new Date().toISOString()
    }
    const rules = [...store.rules]
    rules[index] = updated
    await writeAlertStore({ rules, cooldowns: store.cooldowns })
    return updated
  })

  broadcastChange({ type: 'rules' })
  return toAlertRule(saved)
}

function clampNotificationLimit(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return MAX_NOTIFICATIONS
  return Math.min(MAX_NOTIFICATIONS, Math.max(1, Math.floor(value)))
}

function toNotificationList(items: AlertNotification[], limit?: number): NotificationList {
  return {
    items: items.slice(0, clampNotificationLimit(limit)),
    unreadCount: items.filter((item) => !item.read).length
  }
}

export async function listNotifications(input?: NotificationQueryInput): Promise<NotificationList> {
  return toNotificationList(await readNotifications(), input?.limit)
}

export async function markNotificationsRead(ids: string[]): Promise<NotificationList> {
  const targets = new Set(Array.isArray(ids) ? ids.filter(Boolean) : [])
  let changed = false

  const result = await withAlertLock(async () => {
    const all = await readNotifications()
    const next = all.map((item) => {
      if (item.read || !targets.has(item.id)) return item
      changed = true
      return { ...item, read: true }
    })
    if (changed) await writeNotifications(next)
    return toNotificationList(next)
  })

  if (changed) broadcastChange({ type: 'notifications' })
  return result
}

export async function markAllNotificationsRead(): Promise<NotificationList> {
  let changed = false

  const result = await withAlertLock(async () => {
    const all = await readNotifications()
    const next = all.map((item) => {
      if (item.read) return item
      changed = true
      return { ...item, read: true }
    })
    if (changed) await writeNotifications(next)
    return toNotificationList(next)
  })

  if (changed) broadcastChange({ type: 'notifications' })
  return result
}

export async function clearNotifications(): Promise<NotificationList> {
  let cleared = false

  const result = await withAlertLock(async () => {
    const all = await readNotifications()
    if (all.length > 0) {
      cleared = true
      await writeNotifications([])
    }
    return toNotificationList([])
  })

  if (cleared) broadcastChange({ type: 'notifications' })
  return result
}

export interface AlertRunEvaluationInput {
  independent?: boolean
  record: ScheduledRunRecord
  /** 批次级失败时为 null */
  report: InspectionReport | null
  batchFailure: boolean
  /** 任务目标连接，批次级失败时用于计入失败数 */
  connectionIds: string[]
}

/**
 * 定时任务运行结束后评估规则：只消费已产生的巡检结果，
 * 命中且不在冷却期时写入站内通知，并广播变更。
 */
export async function evaluateAlertsForRun(input: AlertRunEvaluationInput): Promise<void> {
  const { record, report, batchFailure, connectionIds } = input
  const context = {
    taskId: record.taskId,
    taskName: record.taskName,
    templateId: record.templateId,
    templateName: record.templateName,
    runId: record.id,
    connectionIds,
    items: record.items,
    ...(report ? { reportItems: report.items } : {}),
    batchFailure
  }

  let rules: StoredAlertRule[] = []
  let accepted: AlertHit[] = []
  const created = await withAlertLock(async () => {
    const store = await readAlertStore()
    rules = store.rules
    if (rules.length === 0) return 0

    const hits = evaluateAlertRules(store.rules, context)
    if (hits.length === 0) return 0

    const now = new Date()
    const result = applyAlertCooldown(hits, store.cooldowns, now)
    if (result.hits.length === 0) return 0

    const createdAt = now.toISOString()
    const notifications = result.hits.map((hit) =>
      buildAlertNotification(hit, context, randomUUID(), createdAt)
    )
    const existing = await readNotifications()
    await writeNotifications([...notifications, ...existing].slice(0, MAX_NOTIFICATIONS))

    const cooldowns = pruneAlertCooldowns(
      result.cooldowns,
      new Set(store.rules.map((item) => item.id)),
      now
    )
    await writeAlertStore({ rules: store.rules, cooldowns })
    accepted = result.hits
    return notifications.length
  })

  void publishFeishu(() => runSignals(context, record, rules, accepted), input.independent)
  if (created > 0 && !input.independent) onNewAlerts?.()
  if (created > 0) broadcastChange({ type: 'notifications' })
}
