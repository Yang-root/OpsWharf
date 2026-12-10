import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { app } from 'electron'
import type {
  FaultEventDetail,
  FaultEventQueryInput,
  FaultEventStatus,
  FaultPolicy
} from '../../shared/api'
import { readJsonFile, writeJsonFile } from './json-file'
import {
  FAULT_EVENT_MAX,
  isActiveFaultStatus,
  isTerminalFaultStatus,
  sortFaultEvents,
  type StoredFaultPolicy
} from '../services/fault.model'

const VALID_STATUS: readonly FaultEventStatus[] = [
  'open',
  'diagnosing',
  'waiting-confirm',
  'recovering',
  'verifying',
  'recovered',
  'failed',
  'stopped',
  'interrupted'
]

let writeQueue: Promise<void> = Promise.resolve()

async function dataDir(): Promise<string> {
  const dir = app.getPath('userData')
  await mkdir(dir, { recursive: true })
  return dir
}

async function eventsPath(): Promise<string> {
  return join(await dataDir(), 'fault-events.json')
}

async function policiesPath(): Promise<string> {
  return join(await dataDir(), 'fault-policies.json')
}

function enqueue(task: () => Promise<void>): Promise<void> {
  const next = writeQueue.then(task)
  writeQueue = next.catch(() => {})
  return next
}

function isFaultEvent(value: unknown): value is FaultEventDetail {
  if (!value || typeof value !== 'object') return false
  const item = value as Partial<FaultEventDetail>
  return (
    typeof item.id === 'string' &&
    typeof item.connectionId === 'string' &&
    typeof item.status === 'string' &&
    VALID_STATUS.includes(item.status as FaultEventStatus) &&
    Array.isArray(item.evidence) &&
    Array.isArray(item.findings) &&
    Array.isArray(item.timeline)
  )
}

async function readAllEvents(): Promise<FaultEventDetail[]> {
  try {
    const value = await readJsonFile<unknown>(await eventsPath(), [])
    if (!Array.isArray(value)) return []
    return value.filter(isFaultEvent)
  } catch {
    // 文件损坏不应拖垮主进程；保留空历史，后续写入重建
    return []
  }
}

/** 进行中事件优先保留，剩余名额留给最新终态事件。 */
function capEvents(records: FaultEventDetail[]): FaultEventDetail[] {
  const sorted = sortFaultEvents(records)
  if (sorted.length <= FAULT_EVENT_MAX) return sorted
  const active = sorted.filter((item) => isActiveFaultStatus(item.status)).slice(0, FAULT_EVENT_MAX)
  const remaining = FAULT_EVENT_MAX - active.length
  const terminal = sorted
    .filter((item) => isTerminalFaultStatus(item.status))
    .slice(0, Math.max(0, remaining))
  return sortFaultEvents([...active, ...terminal])
}

/** 原子写 + 串行读改写。 */
export function saveFaultEvent(detail: FaultEventDetail): Promise<void> {
  return enqueue(async () => {
    const records = (await readAllEvents()).filter((item) => item.id !== detail.id)
    records.push(detail)
    await writeJsonFile(await eventsPath(), capEvents(records))
  })
}

export async function listFaultEvents(input: FaultEventQueryInput = {}): Promise<FaultEventDetail[]> {
  await writeQueue
  const limit = Math.min(Math.max(Math.trunc(input.limit ?? 100) || 100, 1), FAULT_EVENT_MAX)
  const records = sortFaultEvents(await readAllEvents())
  return records
    .filter((item) => (input.connectionId ? item.connectionId === input.connectionId : true))
    .filter((item) => (input.status ? item.status === input.status : true))
    .slice(0, limit)
}

export async function getFaultEvent(id: string): Promise<FaultEventDetail | null> {
  await writeQueue
  const records = await readAllEvents()
  return records.find((item) => item.id === id) ?? null
}

/** 启动恢复：执行中事件改为 interrupted，不自动续跑。 */
export async function recoverInterruptedFaults(): Promise<number> {
  let changed = 0
  await enqueue(async () => {
    const records = await readAllEvents()
    const now = new Date().toISOString()
    const updated = records.map((record) => {
      if (
        record.status !== 'diagnosing' &&
        record.status !== 'waiting-confirm' &&
        record.status !== 'recovering' &&
        record.status !== 'verifying'
      ) {
        return record
      }
      changed += 1
      return {
        ...record,
        status: 'interrupted' as const,
        updatedAt: now,
        handover: record.handover ?? '应用在故障处理过程中退出，事件已中断，请重新诊断或人工接管。',
        timeline: record.timeline.map((step) =>
          step.status === 'running'
            ? { ...step, status: 'failed' as const, finishedAt: step.finishedAt ?? now, detail: step.detail || '进程中断' }
            : step
        )
      }
    })
    if (changed > 0) {
      await writeJsonFile(await eventsPath(), capEvents(updated))
    }
  })
  return changed
}

/* -------------------------------- 策略 -------------------------------- */

function isStoredPolicy(value: unknown): value is StoredFaultPolicy {
  if (!value || typeof value !== 'object') return false
  const item = value as Partial<StoredFaultPolicy>
  return (
    typeof item.id === 'string' &&
    typeof item.connectionId === 'string' &&
    Array.isArray(item.targets) &&
    typeof item.health === 'object' &&
    item.health !== null
  )
}

async function readAllPolicies(): Promise<StoredFaultPolicy[]> {
  try {
    const value = await readJsonFile<unknown>(await policiesPath(), [])
    if (!Array.isArray(value)) return []
    return value.filter(isStoredPolicy)
  } catch {
    return []
  }
}

/** 每条连接最多一个策略；按 connectionId 覆盖。 */
export function saveFaultPolicy(policy: StoredFaultPolicy): Promise<void> {
  return enqueue(async () => {
    const records = (await readAllPolicies()).filter(
      (item) => item.id !== policy.id && item.connectionId !== policy.connectionId
    )
    records.push(policy)
    records.sort((a, b) => a.connectionName.localeCompare(b.connectionName))
    await writeJsonFile(await policiesPath(), records)
  })
}

export async function listFaultPolicies(): Promise<FaultPolicy[]> {
  await writeQueue
  const records = await readAllPolicies()
  return records
    .sort((a, b) => a.connectionName.localeCompare(b.connectionName))
    .map(({ counterDate: _counterDate, ...policy }) => policy)
}

/** 观察任务需要计数日期，保留内部字段。 */
export async function listStoredFaultPolicies(): Promise<StoredFaultPolicy[]> {
  await writeQueue
  return readAllPolicies()
}

export async function getStoredFaultPolicy(id: string): Promise<StoredFaultPolicy | null> {
  await writeQueue
  const records = await readAllPolicies()
  return records.find((item) => item.id === id) ?? null
}

export async function getStoredFaultPolicyByConnection(
  connectionId: string
): Promise<StoredFaultPolicy | null> {
  await writeQueue
  const records = await readAllPolicies()
  return records.find((item) => item.connectionId === connectionId) ?? null
}

/** 替换整条策略（用于计数与触发时间更新）。 */
export function updateStoredFaultPolicy(policy: StoredFaultPolicy): Promise<void> {
  return enqueue(async () => {
    const records = await readAllPolicies()
    const index = records.findIndex((item) => item.id === policy.id)
    if (index < 0) return
    records[index] = policy
    await writeJsonFile(await policiesPath(), records)
  })
}

export async function removeFaultPolicy(id: string): Promise<void> {
  await enqueue(async () => {
    const records = await readAllPolicies()
    const next = records.filter((item) => item.id !== id)
    if (next.length === records.length) throw new Error('策略不存在')
    await writeJsonFile(await policiesPath(), next)
  })
}
