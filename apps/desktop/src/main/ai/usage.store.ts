import { join } from 'node:path'
import { app } from 'electron'
import { readJsonFile, writeJsonFile } from '../models/json-file'
import { parsePersistedUsage } from './usage.model'
import type { AiUsageSummary } from '../../shared/api'

function storePath(): string {
  return join(app.getPath('userData'), 'ai-usage.json')
}

export async function readPersistedUsage(): Promise<AiUsageSummary | null> {
  try {
    return parsePersistedUsage(await readJsonFile<unknown>(storePath(), null))
  } catch {
    // 文件损坏时按无记录处理
    return null
  }
}

export async function writePersistedUsage(summary: AiUsageSummary): Promise<void> {
  await writeJsonFile(storePath(), {
    version: 1,
    agent: summary.agent,
    copilot: summary.copilot,
    updatedAt: new Date().toISOString()
  })
}

/** 更换 API Key 后旧用量不再有意义，清空持久化快照。 */
export async function clearPersistedUsage(): Promise<void> {
  try {
    await writeJsonFile(storePath(), null)
  } catch {
    // 清理失败不影响主流程
  }
}
