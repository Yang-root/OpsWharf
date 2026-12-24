import { mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app } from 'electron'
import type { LlmDeployRecord, LlmNormalizedSpec } from '../../shared/api'
import { readJsonFile, writeJsonFile } from './json-file'

export const MAX_LLM_DEPLOYMENTS = 200
export const MAX_LLM_VERSIONS = 5

const VERSION_FILE = /^v(\d+)\.json$/
const SAFE_SEGMENT = /^[a-zA-Z0-9_-]{1,64}$/

let writeQueue: Promise<void> = Promise.resolve()

async function dataDir(): Promise<string> {
  const dir = app.getPath('userData')
  await mkdir(dir, { recursive: true })
  return dir
}

async function recordsPath(): Promise<string> {
  return join(await dataDir(), 'llm-deployments.json')
}

function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const next = writeQueue.then(task)
  writeQueue = next.then(() => undefined, () => undefined)
  return next
}

async function readAll(strict = false): Promise<LlmDeployRecord[]> {
  try {
    const value = await readJsonFile<unknown>(await recordsPath(), [])
    if (strict && !Array.isArray(value)) throw new Error('大模型部署记录格式异常')
    if (!Array.isArray(value)) return []
    const rows = value.filter(
      (item): item is LlmDeployRecord =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof (item as LlmDeployRecord).id === 'string' &&
        typeof (item as LlmDeployRecord).serviceName === 'string' &&
        typeof (item as LlmDeployRecord).version === 'number'
    )
    if (strict && rows.length !== value.length) throw new Error('大模型部署记录格式异常')
    return rows
  } catch (error) {
    if (strict) throw error
    return []
  }
}

function assertSegment(value: string, label: string): string {
  if (!SAFE_SEGMENT.test(value)) throw new Error(`${label}非法，拒绝写入版本归档目录`)
  return value
}

async function versionDir(connectionId: string, serviceName: string): Promise<string> {
  return join(
    await dataDir(),
    'llm-deploy-versions',
    assertSegment(connectionId, '连接编号'),
    assertSegment(serviceName, '服务名')
  )
}

async function listVersionNumbers(connectionId: string, serviceName: string): Promise<number[]> {
  const dir = await versionDir(connectionId, serviceName)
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

async function versionAfter(
  records: LlmDeployRecord[],
  connectionId: string,
  serviceName: string
): Promise<number> {
  let max = 0
  for (const row of records) {
    if (row.connectionId === connectionId && row.serviceName === serviceName && row.version > max) {
      max = row.version
    }
  }
  for (const version of await listVersionNumbers(connectionId, serviceName)) {
    if (version > max) max = version
  }
  return max + 1
}

export async function nextLlmDeployVersion(connectionId: string, serviceName: string): Promise<number> {
  await writeQueue
  return versionAfter(await readAll(true), connectionId, serviceName)
}

/** 原子串行写入部署记录；reserveVersion=true 时在队列内强校验版本号无并发冲突。 */
export function saveLlmDeployRecord(record: LlmDeployRecord, reserveVersion = false): Promise<void> {
  return enqueue(async () => {
    const records = (await readAll(reserveVersion)).filter((item) => item.id !== record.id)
    if (reserveVersion) {
      const expected = await versionAfter(records, record.connectionId, record.serviceName)
      if (record.version !== expected) {
        throw new Error('部署版本已变化，请重新规划')
      }
    }
    records.push(record)
    records.sort((a, b) => b.startedAt.localeCompare(a.startedAt))
    await writeJsonFile(await recordsPath(), records.slice(0, MAX_LLM_DEPLOYMENTS))
  })
}

export async function listLlmDeployRecords(limit = 50, strict = false): Promise<LlmDeployRecord[]> {
  await writeQueue
  const bounded = Math.min(Math.max(Math.trunc(limit) || 50, 1), MAX_LLM_DEPLOYMENTS)
  const records = await readAll(strict)
  return records
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
    .slice(0, bounded)
}

export async function getLlmDeployRecord(id: string): Promise<LlmDeployRecord | null> {
  await writeQueue
  const records = await readAll()
  return records.find((item) => item.id === id) ?? null
}

/** 启动恢复：残留 running 记录收敛为 interrupted，禁止自动续跑。 */
export async function recoverInterruptedLlmDeployments(): Promise<number> {
  let changed = 0
  await enqueue(async () => {
    const records = await readAll()
    const now = new Date().toISOString()
    const updated = records.map((row) => {
      if (row.deployStatus !== 'running') return row
      changed += 1
      return {
        ...row,
        deployStatus: 'interrupted' as const,
        finishedAt: row.finishedAt ?? now,
        durationMs:
          row.durationMs ??
          Math.max(0, Date.parse(now) - Date.parse(row.startedAt)),
        recovery: row.recovery ?? {
          status: 'manual_takeover' as const,
          reason: '应用退出时大模型部署中断，已标记为人工接管，请核对远端容器状态，勿重复提交'
        },
        summary: '上次应用退出时部署中断，请人工核对远端状态，禁止自动重放'
      }
    })
    if (changed > 0) {
      await writeJsonFile(await recordsPath(), updated.slice(0, MAX_LLM_DEPLOYMENTS))
    }
  })
  return changed
}

export interface LlmArchivedVersion {
  version: number
  specHash: string
  targetRevision: string
  spec: LlmNormalizedSpec
}

/** 归档规范化规格（0600，绝不含密钥），按服务滚动保留最近 5 版。 */
export async function archiveLlmSpecVersion(
  connectionId: string,
  serviceName: string,
  archive: LlmArchivedVersion
): Promise<string> {
  if (!Number.isInteger(archive.version) || archive.version < 1 || archive.version > 99_999) {
    throw new Error('大模型部署版本号非法')
  }
  const dir = await versionDir(connectionId, serviceName)
  await mkdir(dir, { recursive: true })
  const file = join(dir, `v${archive.version}.json`)
  await writeFile(file, JSON.stringify(archive, null, 2), { encoding: 'utf8', mode: 0o600 })

  const versions = await listVersionNumbers(connectionId, serviceName)
  const keep = new Set(versions.sort((a, b) => b - a).slice(0, MAX_LLM_VERSIONS))
  for (const version of versions) {
    if (keep.has(version)) continue
    await unlink(join(dir, `v${version}.json`)).catch(() => {})
  }
  return file
}

export async function readLlmSpecVersion(
  connectionId: string,
  serviceName: string,
  version: number
): Promise<LlmArchivedVersion | null> {
  if (!Number.isInteger(version) || version < 1 || version > 99_999) return null
  const file = join(await versionDir(connectionId, serviceName), `v${version}.json`)
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8')) as LlmArchivedVersion
    if (!parsed || typeof parsed !== 'object' || parsed.version !== version || !parsed.spec) {
      return null
    }
    return parsed
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}
