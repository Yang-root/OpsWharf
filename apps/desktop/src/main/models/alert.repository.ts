import { join } from 'node:path'
import { app } from 'electron'
import type {
  AlertMetric,
  AlertNotification,
  AlertOperator,
  AlertSeverity
} from '../../shared/api'
import {
  isAlertMetric,
  isAlertOperator,
  isAlertSeverity
} from '../../shared/alert-meta'
import { readJsonFile, writeJsonFile } from './json-file'

export interface StoredAlertRule {
  id: string
  name: string
  templateId: string
  connectionIds: string[]
  metric: AlertMetric
  operator: AlertOperator
  threshold: number
  cooldownMinutes: number
  severity: AlertSeverity
  enabled: boolean
  createdAt: string
  updatedAt: string
}

export interface AlertStore {
  rules: StoredAlertRule[]
  /** 冷却键 ruleId:connectionId → 最近触发时间 */
  cooldowns: Record<string, string>
}

interface AlertStoreFile extends AlertStore {
  version: number
}

interface NotificationStoreFile {
  version: number
  notifications: AlertNotification[]
}

export const MAX_NOTIFICATIONS = 200

let storeQueue: Promise<unknown> = Promise.resolve()

/** 规则、冷却与通知共用一条串行队列，避免并发评估互相覆盖。 */
export function withAlertLock<T>(operation: () => Promise<T>): Promise<T> {
  const next = storeQueue.then(operation, operation)
  storeQueue = next.then(
    () => undefined,
    () => undefined
  )
  return next
}

function alertStorePath(): string {
  return join(app.getPath('userData'), 'alert-rules.json')
}

function notificationsPath(): string {
  return join(app.getPath('userData'), 'notifications.json')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function clampInteger(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) return fallback
  return Math.min(max, Math.max(min, value))
}

function sanitizeRule(value: unknown): StoredAlertRule | null {
  if (!isRecord(value)) return null

  const id = typeof value.id === 'string' ? value.id.trim() : ''
  const name = typeof value.name === 'string' ? value.name.trim() : ''
  const templateId = typeof value.templateId === 'string' ? value.templateId.trim() : ''
  if (!id || !name || !templateId) return null
  if (!isAlertMetric(value.metric) || !isAlertOperator(value.operator)) return null
  if (!isAlertSeverity(value.severity)) return null
  if (typeof value.threshold !== 'number' || !Number.isFinite(value.threshold)) return null

  const connectionIds = Array.isArray(value.connectionIds)
    ? value.connectionIds.filter(
        (item): item is string => typeof item === 'string' && item.length > 0
      )
    : []

  const now = new Date().toISOString()
  return {
    id,
    name,
    templateId,
    connectionIds: [...new Set(connectionIds)],
    metric: value.metric,
    operator: value.operator,
    threshold: value.threshold,
    cooldownMinutes: clampInteger(value.cooldownMinutes, 0, 0, 1440),
    severity: value.severity,
    enabled: value.enabled === true,
    createdAt: typeof value.createdAt === 'string' ? value.createdAt : now,
    updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : now
  }
}

function sanitizeCooldowns(value: unknown): Record<string, string> {
  if (!isRecord(value)) return {}
  const result: Record<string, string> = {}
  for (const [key, item] of Object.entries(value)) {
    if (key.indexOf(':') <= 0) continue
    if (typeof item !== 'string' || !Number.isFinite(Date.parse(item))) continue
    result[key] = item
  }
  return result
}

function sanitizeNotification(value: unknown): AlertNotification | null {
  if (!isRecord(value)) return null

  const id = typeof value.id === 'string' ? value.id : ''
  const ruleId = typeof value.ruleId === 'string' ? value.ruleId : ''
  const message = typeof value.message === 'string' ? value.message : ''
  if (!id || !ruleId || !message) return null
  if (!isAlertMetric(value.metric) || !isAlertOperator(value.operator)) return null
  if (!isAlertSeverity(value.severity)) return null
  if (typeof value.threshold !== 'number' || !Number.isFinite(value.threshold)) return null
  if (typeof value.value !== 'number' || !Number.isFinite(value.value)) return null

  const optional = (key: keyof AlertNotification): Partial<AlertNotification> => {
    const item = value[key]
    return typeof item === 'string' && item.length > 0
      ? ({ [key]: item } as Partial<AlertNotification>)
      : {}
  }

  return {
    id,
    ruleId,
    ruleName: typeof value.ruleName === 'string' ? value.ruleName : '',
    severity: value.severity,
    metric: value.metric,
    operator: value.operator,
    threshold: value.threshold,
    value: value.value,
    ...optional('connectionId'),
    ...optional('connectionName'),
    ...optional('taskId'),
    ...optional('taskName'),
    ...optional('runId'),
    templateId: typeof value.templateId === 'string' ? value.templateId : '',
    templateName: typeof value.templateName === 'string' ? value.templateName : '',
    message,
    createdAt: typeof value.createdAt === 'string' ? value.createdAt : '',
    read: value.read === true
  }
}

export async function readAlertStore(): Promise<AlertStore> {
  const file = await readJsonFile<AlertStoreFile>(alertStorePath(), {
    version: 1,
    rules: [],
    cooldowns: {}
  })
  const rules = Array.isArray(file.rules)
    ? file.rules.map(sanitizeRule).filter((item): item is StoredAlertRule => item !== null)
    : []
  return { rules, cooldowns: sanitizeCooldowns(file.cooldowns) }
}

export async function writeAlertStore(store: AlertStore): Promise<void> {
  await writeJsonFile(alertStorePath(), {
    version: 1,
    rules: store.rules,
    cooldowns: store.cooldowns
  })
}

export async function readNotifications(): Promise<AlertNotification[]> {
  const file = await readJsonFile<NotificationStoreFile>(notificationsPath(), {
    version: 1,
    notifications: []
  })
  if (!Array.isArray(file.notifications)) return []
  return file.notifications
    .map(sanitizeNotification)
    .filter((item): item is AlertNotification => item !== null)
    .slice(0, MAX_NOTIFICATIONS)
}

export async function writeNotifications(items: AlertNotification[]): Promise<void> {
  await writeJsonFile(notificationsPath(), {
    version: 1,
    notifications: items.slice(0, MAX_NOTIFICATIONS)
  })
}
