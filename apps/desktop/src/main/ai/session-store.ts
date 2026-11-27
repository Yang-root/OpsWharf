import { join } from 'node:path'
import { app } from 'electron'
import { readJsonFile, writeJsonFile } from '../models/json-file'
import { parsePersistedSessions, type PersistedAiSessions } from './session-state'

function storePath(): string {
  return join(app.getPath('userData'), 'ai-sessions.json')
}

export async function readPersistedSessions(): Promise<PersistedAiSessions | null> {
  try {
    return parsePersistedSessions(await readJsonFile<unknown>(storePath(), null))
  } catch {
    // 文件损坏时按无记录处理，启动新会话
    return null
  }
}

export async function writePersistedSessions(
  data: Omit<PersistedAiSessions, 'version' | 'updatedAt'>
): Promise<void> {
  await writeJsonFile(storePath(), {
    version: 1,
    ...data,
    updatedAt: new Date().toISOString()
  })
}

export { parsePersistedSessions, type PersistedAiSessions } from './session-state'
