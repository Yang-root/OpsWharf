import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import type { AiModelSettings } from '../../shared/api'
import {
  defaultModelSettings,
  parseAiModelSettings,
  providerSecretId,
  withBuiltInModelDefaults
} from '../ai/model-settings'
import { writeJsonFile } from './json-file'
import { getSecret, removeSecret, setSecret } from './secret.store'

/** 单文件上限：超过视为损坏，避免误写入巨大配置拖慢启动。 */
const MAX_SETTINGS_BYTES = 256 * 1024

export function aiModelSettingsPath(): string {
  return join(app.getPath('userData'), 'ai-models.json')
}

/** 损坏文件原样留档，便于用户找回手写配置。 */
async function backupCorrupted(path: string): Promise<void> {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  try {
    await fs.rename(path, `${path}.bak-${stamp}`)
  } catch (error) {
    console.warn('AI 模型配置备份失败', error instanceof Error ? error.message : error)
  }
}

/**
 * 读取模型配置：缺失时写入默认配置；损坏或超限时备份后回退默认值。
 * 读取失败不抛错，保证设置页与引擎状态始终可打开。
 */
export async function readAiModelSettings(): Promise<AiModelSettings> {
  const path = aiModelSettingsPath()
  let raw: string
  try {
    const stat = await fs.stat(path)
    if (stat.size > MAX_SETTINGS_BYTES) throw new Error('配置文件超过 256 KB')
    raw = await fs.readFile(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      const fallback = defaultModelSettings()
      await writeAiModelSettings(fallback).catch(() => {})
      return fallback
    }
    console.warn('AI 模型配置读取失败，已回退默认值', error instanceof Error ? error.message : error)
    await backupCorrupted(path)
    const fallback = defaultModelSettings()
    await writeAiModelSettings(fallback).catch(() => {})
    return fallback
  }

  try {
    const parsed = parseAiModelSettings(JSON.parse(raw))
    if (!parsed) throw new Error('配置文件结构不合法')
    return withBuiltInModelDefaults(parsed)
  } catch (error) {
    console.warn('AI 模型配置损坏，已备份并回退默认值', error instanceof Error ? error.message : error)
    await backupCorrupted(path)
    const fallback = defaultModelSettings()
    await writeAiModelSettings(fallback).catch(() => {})
    return fallback
  }
}

export async function writeAiModelSettings(settings: AiModelSettings): Promise<void> {
  await writeJsonFile(aiModelSettingsPath(), settings)
}

export async function readProviderApiKey(providerId: string): Promise<string | null> {
  return getSecret(providerSecretId(providerId))
}

/** 只把已保存密钥的提供商交给子进程；空密钥不注入。 */
export async function readConfiguredProviderKeys(
  settings: AiModelSettings
): Promise<Record<string, string>> {
  const keys: Record<string, string> = {}
  for (const provider of settings.providers) {
    const key = await getSecret(providerSecretId(provider.providerId))
    if (key) keys[provider.providerId] = key
  }
  return keys
}

export async function writeProviderApiKey(providerId: string, apiKey: string): Promise<void> {
  const secretId = providerSecretId(providerId)
  if (!apiKey) {
    await removeSecret(secretId)
    return
  }
  await setSecret(secretId, apiKey)
}
