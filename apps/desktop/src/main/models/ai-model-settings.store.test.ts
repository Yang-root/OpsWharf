import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const paths = vi.hoisted(() => ({ userData: '' }))

vi.mock('electron', () => ({
  app: {
    getPath: (name: string) => (name === 'userData' ? paths.userData : paths.userData)
  },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plain: string) => Buffer.from(`enc:${plain}`, 'utf8'),
    decryptString: (buffer: Buffer) => buffer.toString('utf8').replace(/^enc:/, '')
  }
}))

import {
  aiModelSettingsPath,
  readAiModelSettings,
  readConfiguredProviderKeys,
  readProviderApiKey,
  writeAiModelSettings,
  writeProviderApiKey
} from './ai-model-settings.store'
import { defaultModelSettings, withBuiltInModelDefaults } from '../ai/model-settings'

describe('ai-models.json 仓储', () => {
  beforeAll(async () => {
    paths.userData = await mkdtemp(join(tmpdir(), 'ai-models-'))
  })

  beforeEach(async () => {
    for (const name of await readdir(paths.userData)) {
      await rm(join(paths.userData, name), { force: true, recursive: true })
    }
  })

  afterAll(async () => {
    if (paths.userData) await rm(paths.userData, { recursive: true, force: true })
  })

  it('首次读取生成默认配置并写入磁盘', async () => {
    const settings = await readAiModelSettings()
    expect(settings).toEqual(defaultModelSettings())
    const raw = JSON.parse(await readFile(aiModelSettingsPath(), 'utf8')) as { version: number }
    expect(raw.version).toBe(1)
  })

  it('读取旧配置时为内置 DeepSeek 补齐 256K / 16K 默认容量', async () => {
    const settings = defaultModelSettings()
    settings.providers[0].models.push({ id: 'deepseek-v4-pro', input: ['text'] })
    await writeAiModelSettings(settings)
    const read = await readAiModelSettings()
    expect(read).toEqual(withBuiltInModelDefaults(settings))
    expect(read.providers[0].models.find((item) => item.id === 'deepseek-v4-pro')).toMatchObject({
      contextWindow: 262_144,
      maxTokens: 16_384
    })
  })

  it('JSON 损坏时备份并回退默认配置', async () => {
    await writeFile(aiModelSettingsPath(), '{not json', 'utf8')
    const settings = await readAiModelSettings()
    expect(settings).toEqual(defaultModelSettings())
    const names = await readdir(paths.userData)
    expect(names.some((name) => name.startsWith('ai-models.json.bak-'))).toBe(true)
  })

  it('结构不合法时同样备份并回退', async () => {
    await writeFile(
      aiModelSettingsPath(),
      JSON.stringify({ version: 1, providers: [{ providerId: 'Bad ID' }], active: null }),
      'utf8'
    )
    expect(await readAiModelSettings()).toEqual(defaultModelSettings())
    const names = await readdir(paths.userData)
    expect(names.some((name) => name.startsWith('ai-models.json.bak-'))).toBe(true)
  })

  it('密钥按提供商独立存取，空值表示删除', async () => {
    await writeProviderApiKey('deepseek-official', 'sk-deepseek')
    await writeProviderApiKey('my-gateway', 'sk-gateway')
    expect(await readProviderApiKey('deepseek-official')).toBe('sk-deepseek')
    expect(await readProviderApiKey('my-gateway')).toBe('sk-gateway')

    await writeProviderApiKey('my-gateway', '')
    expect(await readProviderApiKey('my-gateway')).toBeNull()
  })

  it('只把已配置密钥的提供商交给子进程', async () => {
    const settings = defaultModelSettings()
    settings.providers.push({
      providerId: 'my-gateway',
      label: '公司网关',
      source: 'custom',
      api: 'openai-completions',
      baseURL: 'https://gateway.example/v1',
      models: [{ id: 'legacy-chat', input: ['text'] }],
      updatedAt: new Date(0).toISOString()
    })
    await writeProviderApiKey('my-gateway', 'sk-gateway')
    const keys = await readConfiguredProviderKeys(settings)
    expect(keys).toEqual({ 'my-gateway': 'sk-gateway' })
  })
})
