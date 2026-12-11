import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { dirname } from 'node:path'

export async function readJsonFile<T>(path: string, fallback: T, attempt = 0): Promise<T> {
  try {
    const raw = await fs.readFile(path, 'utf8')
    return JSON.parse(raw) as T
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT') return fallback
    // Windows 上 rename 替换瞬间可能短暂占用目标文件，重试一次
    if (attempt < 2 && (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES')) {
      await new Promise((resolve) => setTimeout(resolve, 20))
      return readJsonFile(path, fallback, attempt + 1)
    }
    throw new Error('配置文件读取失败，请检查文件是否损坏')
  }
}

const writeQueues = new Map<string, Promise<void>>()

/** Windows 上 rename 覆盖目标文件可能瞬时 EPERM/EBUSY，重试避免配置写失败。 */
async function renameWithRetry(source: string, target: string, attempt = 0): Promise<void> {
  try {
    await fs.rename(source, target)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (attempt < 4 && (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES')) {
      await new Promise((resolve) => setTimeout(resolve, 30 * (attempt + 1)))
      return renameWithRetry(source, target, attempt + 1)
    }
    throw error
  }
}

/**
 * 先写唯一临时文件再 rename，避免进程中断导致配置写坏。
 * 同一路径的写入串行化，避免并发 upsert 共用临时文件互相覆盖。
 */
export async function writeJsonFile(path: string, value: unknown): Promise<void> {
  const previous = writeQueues.get(path) ?? Promise.resolve()
  const task = previous.catch(() => {}).then(async () => {
    await fs.mkdir(dirname(path), { recursive: true })
    const temp = `${path}.${process.pid}.${randomUUID()}.tmp`
    try {
      await fs.writeFile(temp, JSON.stringify(value, null, 2), 'utf8')
      await renameWithRetry(temp, path)
    } catch (error) {
      await fs.rm(temp, { force: true }).catch(() => {})
      throw error
    }
  })
  writeQueues.set(path, task)
  try {
    await task
  } finally {
    if (writeQueues.get(path) === task) writeQueues.delete(path)
  }
}
