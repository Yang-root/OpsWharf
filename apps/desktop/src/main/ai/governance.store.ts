import { join } from 'node:path'
import { app } from 'electron'
import type { AiGovernancePolicy } from '../../shared/api'
import { readJsonFile, writeJsonFile } from '../models/json-file'
import {
  defaultGovernancePolicy,
  parsePersistedGovernance,
  type PersistedGovernance
} from './governance.model'

function storePath(): string {
  return join(app.getPath('userData'), 'ai-governance.json')
}

export async function readGovernancePolicy(): Promise<AiGovernancePolicy> {
  try {
    const file = parsePersistedGovernance(await readJsonFile<unknown>(storePath(), null))
    return file.policy
  } catch {
    // 文件损坏时按默认保守策略处理
    return defaultGovernancePolicy()
  }
}

export async function writeGovernancePolicy(policy: AiGovernancePolicy): Promise<void> {
  const file: PersistedGovernance = {
    version: 1,
    policy,
    updatedAt: new Date().toISOString()
  }
  await writeJsonFile(storePath(), file)
}
