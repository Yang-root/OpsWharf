import { promises as fs } from 'node:fs'
import { dirname } from 'node:path'

export async function readJsonFile<T>(path: string, fallback: T): Promise<T> {
  try {
    const raw = await fs.readFile(path, 'utf8')
    return JSON.parse(raw) as T
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return fallback
    throw new Error('配置文件读取失败，请检查文件是否损坏')
  }
}

/** 先写临时文件再 rename，避免进程中断导致配置写坏。 */
export async function writeJsonFile(path: string, value: unknown): Promise<void> {
  await fs.mkdir(dirname(path), { recursive: true })
  const temp = `${path}.tmp`
  await fs.writeFile(temp, JSON.stringify(value, null, 2), 'utf8')
  await fs.rename(temp, path)
}
