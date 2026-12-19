import { mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app } from 'electron'
import type { DeployDetail, DeploySummary } from '../../shared/api'
import { readJsonFile, writeJsonFile } from './json-file'

/** 历史最多保留 200 条，超出裁剪最旧记录。 */
export const MAX_DEPLOYMENTS = 200
/** 每个项目最多保留 5 个 Compose 版本文件。 */
export const MAX_PROJECT_VERSIONS = 5

const VERSION_FILE = /^v(\d+)\.yaml$/
const SAFE_SEGMENT = /^[a-zA-Z0-9_-]{1,64}$/

let writeQueue: Promise<void> = Promise.resolve()

async function dataDir(): Promise<string> {
  const dir = app.getPath('userData')
  await mkdir(dir, { recursive: true })
  return dir
}

async function deploymentsPath(): Promise<string> {
  return join(await dataDir(), 'deployments.json')
}

function toSummary(detail: DeployDetail): DeploySummary {
  const { logs: _logs, ...summary } = detail
  return summary
}

function enqueue(task: () => Promise<void>): Promise<void> {
  const next = writeQueue.then(task)
  writeQueue = next.catch(() => {})
  return next
}

async function readAll(strict = false): Promise<DeployDetail[]> {
  try {
    const value = await readJsonFile<unknown>(await deploymentsPath(), [])
    if (strict && !Array.isArray(value)) throw Error('部署记录格式异常')
    if (!Array.isArray(value)) return []
    const rows = value.filter(
      (item): item is DeployDetail =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof (item as DeployDetail).id === 'string' &&
        Array.isArray((item as DeployDetail).steps)
    )
    if (strict && rows.length !== value.length) throw Error('部署记录格式异常')
    return rows
  } catch (error) {
    if (strict) throw error
    // 历史损坏不应拖垮主进程；保留空历史，后续写入会重建文件
    return []
  }
}

/** 原子写 + 串行读改写，最多保留 200 条，按开始时间倒序。 */
export function saveDeployRecord(detail: DeployDetail, reserveVersion = false): Promise<void> {
  return enqueue(async () => {
    const records = (await readAll(reserveVersion)).filter((item) => item.id !== detail.id)
    if (reserveVersion) {
      // 和首次写入共用一个队列，禁止两个并发预览占用同一版本。
      const next = await versionAfter(records, detail.connectionId, detail.project)
      if (detail.version !== next) throw Error('部署版本已变化，请重新预览')
    }
    records.push(detail)
    records.sort((a, b) => (b.startedAt ?? '').localeCompare(a.startedAt ?? ''))
    await writeJsonFile(await deploymentsPath(), records.slice(0, MAX_DEPLOYMENTS))
  })
}

export async function listDeployRecords(limit = 50, strict = false): Promise<DeploySummary[]> {
  await writeQueue
  const bounded = Math.min(Math.max(Math.trunc(limit) || 50, 1), MAX_DEPLOYMENTS)
  const records = await readAll(strict)
  return records
    .sort((a, b) => (b.startedAt ?? '').localeCompare(a.startedAt ?? ''))
    .slice(0, bounded)
    .map(toSummary)
}

export async function getDeployRecord(id: string): Promise<DeployDetail | null> {
  await writeQueue
  const records = await readAll()
  return records.find((item) => item.id === id) ?? null
}

/**
 * 启动恢复：running 记录改为 interrupted，running 步骤改为 failed，
 * 不自动续跑；已执行步骤保留真实状态。
 */
export async function recoverInterruptedDeployments(): Promise<number> {
  let changed = 0
  await enqueue(async () => {
    const records = await readAll()
    const now = new Date().toISOString()
    const updated = records.map((record) => {
      if (record.status !== 'running') return record
      changed += 1
      return {
        ...record,
        status: 'interrupted' as const,
        finishedAt: record.finishedAt ?? now,
        durationMs:
          record.durationMs ??
          (record.startedAt
            ? Math.max(0, Date.parse(now) - Date.parse(record.startedAt))
            : null),
        steps: record.steps.map((step) =>
          step.status === 'running'
            ? {
                ...step,
                status: 'failed' as const,
                finishedAt: step.finishedAt ?? now,
                detail: step.detail || '进程中断'
              }
            : step
        )
      }
    })
    if (changed > 0) {
      await writeJsonFile(await deploymentsPath(), updated.slice(0, MAX_DEPLOYMENTS))
    }
  })
  return changed
}

/* -------------------------------- 版本文件 -------------------------------- */

function assertSegment(value: string, label: string): string {
  if (!SAFE_SEGMENT.test(value)) throw new Error(`${label}非法，拒绝写入版本目录`)
  return value
}

async function versionDir(connectionId: string, project: string): Promise<string> {
  const connection = assertSegment(connectionId, '连接 ID')
  const name = assertSegment(project, '项目名')
  return join(await dataDir(), 'deploy-versions', connection, name)
}

async function listVersionNumbers(connectionId: string, project: string): Promise<number[]> {
  const dir = await versionDir(connectionId, project)
  let entries: string[]
  try {
    entries = await readdir(dir)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }

  return entries
    .map((name) => VERSION_FILE.exec(name))
    .filter((match): match is RegExpExecArray => match !== null)
    .map((match) => Number(match[1]))
    .filter((value) => Number.isInteger(value) && value > 0)
}

/** 版本号取历史记录与版本文件中的最大值加一。 */
export async function nextDeployVersion(connectionId: string, project: string): Promise<number> {
  await writeQueue
  return versionAfter(await readAll(true), connectionId, project)
}

async function versionAfter(records: DeployDetail[], connectionId: string, project: string) {
  let max = 0
  for (const record of records) {
    if (record.connectionId === connectionId && record.project === project) {
      if (record.version > max) max = record.version
    }
  }
  for (const version of await listVersionNumbers(connectionId, project)) {
    if (version > max) max = version
  }
  return max + 1
}

/** 归档 Compose 全文（0600），并按项目滚动保留最近 5 版。 */
export async function archiveComposeVersion(
  connectionId: string,
  project: string,
  version: number,
  content: string
): Promise<string> {
  if (!Number.isInteger(version) || version < 1 || version > 99_999) {
    throw new Error('部署版本号非法')
  }
  const dir = await versionDir(connectionId, project)
  await mkdir(dir, { recursive: true })

  const file = join(dir, `v${version}.yaml`)
  await writeFile(file, content, { encoding: 'utf8', mode: 0o600 })

  const versions = await listVersionNumbers(connectionId, project)
  const keep = new Set(versions.sort((a, b) => b - a).slice(0, MAX_PROJECT_VERSIONS))
  for (const item of versions) {
    if (keep.has(item)) continue
    await unlink(join(dir, `v${item}.yaml`)).catch(() => {})
  }
  return file
}

export async function readComposeVersion(
  connectionId: string,
  project: string,
  version: number
): Promise<string | null> {
  if (!Number.isInteger(version) || version < 1 || version > 99_999) return null
  const file = join(await versionDir(connectionId, project), `v${version}.yaml`)
  try {
    return await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}
