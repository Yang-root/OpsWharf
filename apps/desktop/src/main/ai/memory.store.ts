import { join } from 'node:path'
import { app } from 'electron'
import { readJsonFile, writeJsonFile } from '../models/json-file'
import {
  emptyPersistedMemory,
  mergeMemoryEntry,
  parsePersistedMemory,
  type MemoryUseInput,
  type PersistedAiMemory,
  type StoredConnectionMemory
} from './memory.model'

function storePath(): string {
  return join(app.getPath('userData'), 'ai-memory.json')
}

/** 串行化写入，避免并发工具调用交叉覆盖。 */
let writeChain: Promise<void> = Promise.resolve()

export async function readMemory(): Promise<PersistedAiMemory> {
  try {
    return parsePersistedMemory(await readJsonFile<unknown>(storePath(), null))
  } catch {
    // 文件损坏时按空记忆处理，不影响 AI 主流程
    return emptyPersistedMemory()
  }
}

export async function listConnectionMemories(): Promise<StoredConnectionMemory[]> {
  return (await readMemory()).entries
}

/** 记录一次工具使用；失败只写日志，不阻断工具调用。 */
export async function upsertConnectionMemory(use: MemoryUseInput): Promise<void> {
  writeChain = writeChain
    .then(async () => {
      const current = await readMemory()
      const entries = mergeMemoryEntry(current.entries, use)
      await writeJsonFile(storePath(), {
        version: 1,
        updatedAt: new Date().toISOString(),
        entries
      })
    })
    .catch((error) => {
      console.error('AI 记忆写入失败', error instanceof Error ? error.message : error)
    })
  await writeChain
}

export async function clearConnectionMemories(): Promise<number> {
  await writeChain
  const current = await readMemory()
  if (current.entries.length === 0) return 0
  await writeJsonFile(storePath(), {
    version: 1,
    updatedAt: new Date().toISOString(),
    entries: []
  })
  return current.entries.length
}
