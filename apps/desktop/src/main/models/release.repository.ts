import { join } from 'node:path'
import { app } from 'electron'
import type {
  ReleaseApplication,
  ReleaseFreezeWindow,
  ReleaseRecord,
  ReleaseWebhookConfig,
  ReleaseWebhookLogEntry
} from '../../shared/api'
import { readJsonFile, writeJsonFile } from './json-file'

function appsPath(): string {
  return join(app.getPath('userData'), 'release-apps.json')
}

function recordsPath(): string {
  return join(app.getPath('userData'), 'releases.json')
}

function freezeWindowsPath(): string {
  return join(app.getPath('userData'), 'release-freeze-windows.json')
}

function webhookConfigPath(): string {
  return join(app.getPath('userData'), 'release-webhook.json')
}

function webhookLogsPath(): string {
  return join(app.getPath('userData'), 'release-webhook-logs.json')
}

export async function readReleaseApplications(): Promise<ReleaseApplication[]> {
  const value = await readJsonFile<unknown>(appsPath(), [])
  return Array.isArray(value)
    ? value.filter(isApplication).map((item) => ({
        ...item,
        autoRollback: item.autoRollback === true,
        webhookProd: item.webhookProd === true
      }))
    : []
}

export async function writeReleaseApplications(items: ReleaseApplication[]): Promise<void> {
  await writeJsonFile(appsPath(), items)
}

export async function readReleaseRecords(): Promise<ReleaseRecord[]> {
  const value = await readJsonFile<unknown>(recordsPath(), [])
  return Array.isArray(value) ? value.filter(isRecord).map(normalizeRecord) : []
}

export async function writeReleaseRecords(items: ReleaseRecord[]): Promise<void> {
  await writeJsonFile(recordsPath(), items.slice(0, 200))
}

let recordWriteQueue: Promise<void> = Promise.resolve()

/** 串行读改写，避免自动回滚与原发布收尾并发写导致记录丢失。 */
export async function upsertReleaseRecord(record: ReleaseRecord): Promise<void> {
  const task = recordWriteQueue.catch(() => {}).then(async () => {
    const items = await readReleaseRecords()
    const next = items.filter((item) => item.id !== record.id)
    next.unshift(record)
    await writeReleaseRecords(next)
  })
  recordWriteQueue = task
  return task
}

export async function getReleaseRecord(id: string): Promise<ReleaseRecord> {
  const record = (await readReleaseRecords()).find((item) => item.id === id)
  if (!record) throw new Error('发布记录不存在')
  return record
}

export async function findLastSuccessfulRelease(
  applicationId: string
): Promise<ReleaseRecord | null> {
  return (
    (await readReleaseRecords()).find(
      (item) => item.applicationId === applicationId && item.status === 'succeeded'
    ) ?? null
  )
}

export async function readReleaseFreezeWindows(): Promise<ReleaseFreezeWindow[]> {
  const value = await readJsonFile<unknown>(freezeWindowsPath(), [])
  return Array.isArray(value) ? value.filter(isFreezeWindow) : []
}

export async function writeReleaseFreezeWindows(
  items: ReleaseFreezeWindow[]
): Promise<void> {
  await writeJsonFile(freezeWindowsPath(), items)
}

export function defaultReleaseWebhookConfig(): ReleaseWebhookConfig {
  return { enabled: false, port: 3210, token: '', updatedAt: '' }
}

export async function readReleaseWebhookConfig(): Promise<ReleaseWebhookConfig> {
  const value = await readJsonFile<unknown>(webhookConfigPath(), null)
  if (!value || typeof value !== 'object') return defaultReleaseWebhookConfig()
  const item = value as Partial<ReleaseWebhookConfig>
  return {
    enabled: item.enabled === true,
    port: typeof item.port === 'number' ? item.port : 3210,
    token: typeof item.token === 'string' ? item.token : '',
    updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : ''
  }
}

export async function writeReleaseWebhookConfig(
  config: ReleaseWebhookConfig
): Promise<void> {
  await writeJsonFile(webhookConfigPath(), config)
}

export async function readReleaseWebhookLogs(
  limit = 50
): Promise<ReleaseWebhookLogEntry[]> {
  const value = await readJsonFile<unknown>(webhookLogsPath(), [])
  if (!Array.isArray(value)) return []
  return value
    .filter(isWebhookLog)
    .slice(0, Math.max(1, Math.min(100, limit)))
}

let webhookLogWriteQueue: Promise<void> = Promise.resolve()

export async function appendReleaseWebhookLog(
  entry: ReleaseWebhookLogEntry
): Promise<void> {
  const task = webhookLogWriteQueue.catch(() => {}).then(async () => {
    const items = await readJsonFile<unknown>(webhookLogsPath(), [])
    const list = Array.isArray(items) ? items.filter(isWebhookLog) : []
    list.unshift(entry)
    await writeJsonFile(webhookLogsPath(), list.slice(0, 100))
  })
  webhookLogWriteQueue = task
  return task
}

function normalizeRecord(record: ReleaseRecord): ReleaseRecord {
  const trigger =
    record.trigger === 'agent' || record.trigger === 'webhook' || record.trigger === 'auto'
      ? record.trigger
      : 'ui'
  return {
    ...record,
    promotionOf: typeof record.promotionOf === 'string' ? record.promotionOf : null,
    trigger,
    autoRollback: record.autoRollback === true
  }
}

function isApplication(value: unknown): value is ReleaseApplication {
  if (!value || typeof value !== 'object') return false
  const item = value as Partial<ReleaseApplication>
  return (
    typeof item.id === 'string' &&
    typeof item.name === 'string' &&
    typeof item.connectionId === 'string' &&
    typeof item.project === 'string' &&
    typeof item.composeContent === 'string' &&
    Array.isArray(item.envVars)
  )
}

function isRecord(value: unknown): value is ReleaseRecord {
  if (!value || typeof value !== 'object') return false
  const item = value as Partial<ReleaseRecord>
  return (
    typeof item.id === 'string' &&
    typeof item.applicationId === 'string' &&
    typeof item.deployId === 'string' &&
    typeof item.status === 'string' &&
    typeof item.startedAt === 'string'
  )
}

function isFreezeWindow(value: unknown): value is ReleaseFreezeWindow {
  if (!value || typeof value !== 'object') return false
  const item = value as Partial<ReleaseFreezeWindow>
  return (
    typeof item.id === 'string' &&
    (item.env === 'local' || item.env === 'test' || item.env === 'prod') &&
    Array.isArray(item.weekdays) &&
    typeof item.startTime === 'string' &&
    typeof item.endTime === 'string'
  )
}

function isWebhookLog(value: unknown): value is ReleaseWebhookLogEntry {
  if (!value || typeof value !== 'object') return false
  const item = value as Partial<ReleaseWebhookLogEntry>
  return (
    typeof item.at === 'string' &&
    typeof item.applicationId === 'string' &&
    typeof item.imageTag === 'string' &&
    (item.result === 'success' || item.result === 'failed' || item.result === 'rejected')
  )
}
