import { join } from 'node:path'
import { app } from 'electron'
import type { ReleaseApplication, ReleaseRecord } from '../../shared/api'
import { readJsonFile, writeJsonFile } from './json-file'

function appsPath(): string {
  return join(app.getPath('userData'), 'release-apps.json')
}

function recordsPath(): string {
  return join(app.getPath('userData'), 'releases.json')
}

export async function readReleaseApplications(): Promise<ReleaseApplication[]> {
  const value = await readJsonFile<unknown>(appsPath(), [])
  return Array.isArray(value) ? value.filter(isApplication) : []
}

export async function writeReleaseApplications(items: ReleaseApplication[]): Promise<void> {
  await writeJsonFile(appsPath(), items)
}

export async function readReleaseRecords(): Promise<ReleaseRecord[]> {
  const value = await readJsonFile<unknown>(recordsPath(), [])
  return Array.isArray(value) ? value.filter(isRecord) : []
}

export async function writeReleaseRecords(items: ReleaseRecord[]): Promise<void> {
  await writeJsonFile(recordsPath(), items.slice(0, 200))
}

export async function upsertReleaseRecord(record: ReleaseRecord): Promise<void> {
  const items = await readReleaseRecords()
  const next = items.filter((item) => item.id !== record.id)
  next.unshift(record)
  await writeReleaseRecords(next)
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
