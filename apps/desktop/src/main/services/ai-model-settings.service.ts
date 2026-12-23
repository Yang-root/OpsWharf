import type {
  AiModelActiveInput,
  AiModelKeyInput,
  AiModelSettings,
  AiModelSettingsView,
  AiProviderConfig,
  AiProviderSaveInput,
  AiProviderView,
  AiStatus
} from '../../shared/api'
import { aiEngine } from '../ai/engine'
import {
  DEEPSEEK_PROVIDER_ID,
  MAX_PROVIDERS,
  MODEL_PRESETS,
  activeModelDeclaresImage,
  findProvider,
  maskSecretPreview,
  normalizeApiKey,
  normalizeProviderSaveInput,
  normalizeModels,
  resolveActiveModel
} from '../ai/model-settings'
import {
  readAiModelSettings,
  readConfiguredProviderKeys,
  readProviderApiKey,
  writeAiModelSettings,
  writeProviderApiKey
} from '../models/ai-model-settings.store'

async function buildView(settings: AiModelSettings): Promise<AiModelSettingsView> {
  const keys = await readConfiguredProviderKeys(settings)
  const providers: AiProviderView[] = settings.providers.map((provider) => {
    const key = keys[provider.providerId] ?? ''
    return {
      ...provider,
      key: { configured: Boolean(key), preview: maskSecretPreview(key) },
      available: Boolean(key) && provider.models.length > 0
    }
  })
  return {
    providers,
    active: resolveActiveModel(settings),
    presets: MODEL_PRESETS.map((preset) => ({
      providerId: preset.providerId,
      label: preset.label,
      added: settings.providers.some((item) => item.providerId === preset.providerId)
    })),
    imageInput: activeModelDeclaresImage(settings),
    error: null
  }
}

/** 配置变化后停止运行中的引擎，下次提问按新配置重启。 */
async function stopIfRunning(): Promise<void> {
  const status = await aiEngine.getStatus()
  if (status.state !== 'stopped') await aiEngine.stop()
}

function readProviderId(value: unknown): string {
  if (!value || typeof value !== 'object') throw new Error('提供商参数格式不正确')
  const providerId = (value as { providerId?: unknown }).providerId
  if (typeof providerId !== 'string' || !providerId.trim()) throw new Error('缺少 Provider ID')
  return providerId.trim()
}

/**
 * 模型提供商用例：读取视图、保存/移除提供商、写入密钥、切换当前模型。
 * 只做参数校验与配置写入，patch 生成与引擎启动在下次启动时完成。
 */
class AiModelSettingsService {
  async getView(): Promise<AiModelSettingsView> {
    return buildView(await readAiModelSettings())
  }

  async saveProvider(input: AiProviderSaveInput): Promise<AiModelSettingsView> {
    const settings = await readAiModelSettings()
    const providerId = readProviderId(input)
    const existing = findProvider(settings, providerId)
    const preset = MODEL_PRESETS.some((item) => item.providerId === providerId)
    const source = existing?.source ?? (preset ? 'builtin' : 'custom')
    const normalized = normalizeProviderSaveInput(input, source)
    if (!existing && settings.providers.length >= MAX_PROVIDERS) {
      throw new Error(`最多配置 ${MAX_PROVIDERS} 个提供商`)
    }

    const next: AiProviderConfig = {
      ...normalized,
      source,
      updatedAt: new Date().toISOString()
    }
    const providers = existing
      ? settings.providers.map((item) => (item.providerId === providerId ? next : item))
      : [...settings.providers, next]
    const active = resolveActiveModel({ ...settings, providers })
    const apiKey = normalizeApiKey(input.apiKey)

    await writeAiModelSettings({ ...settings, providers, active })
    if (apiKey) await writeProviderApiKey(providerId, apiKey)
    if (active.providerId === providerId) await stopIfRunning()
    return buildView({ ...settings, providers, active })
  }

  async removeProvider(input: { providerId: string }): Promise<AiModelSettingsView> {
    const settings = await readAiModelSettings()
    const providerId = readProviderId(input)
    if (providerId === DEEPSEEK_PROVIDER_ID) throw new Error('内置 DeepSeek 提供商不可移除')
    if (!findProvider(settings, providerId)) throw new Error('提供商不存在')
    if (settings.active?.providerId === providerId) {
      throw new Error('当前模型正在使用该提供商，请先切换模型')
    }

    const providers = settings.providers.filter((item) => item.providerId !== providerId)
    const active = resolveActiveModel({ ...settings, providers })
    await writeAiModelSettings({ ...settings, providers, active })
    await writeProviderApiKey(providerId, '')
    return buildView({ ...settings, providers, active })
  }

  async setKey(input: AiModelKeyInput): Promise<AiModelSettingsView> {
    const settings = await readAiModelSettings()
    const providerId = readProviderId(input)
    const provider = findProvider(settings, providerId)
    if (!provider) throw new Error('提供商不存在')
    const apiKey = normalizeApiKey(input.apiKey)
    await writeProviderApiKey(providerId, apiKey)
    if (settings.active?.providerId === providerId) await stopIfRunning()
    return buildView(settings)
  }

  async updateLimits(input:AiModelActiveInput & {contextWindow:number;maxTokens:number}, revision:string, check:()=>void) {
    const settings = await readAiModelSettings()
    const provider = findProvider(settings,input.providerId)
    if (!provider || provider.updatedAt !== revision || !provider.models.some(m => m.id === input.modelId)) throw Error('模型已变化')
    const models = normalizeModels(provider.models.map(m => m.id === input.modelId ?
      {...m,contextWindow:input.contextWindow,maxTokens:input.maxTokens} : m))
    const providers = settings.providers.map(p => p === provider ? {...p,models,updatedAt:new Date().toISOString()} : p)
    check()
    await writeAiModelSettings({...settings,providers})
    if (resolveActiveModel(settings).providerId === provider.providerId) aiEngine.deferModelReload()
  }

  async setActive(input: AiModelActiveInput): Promise<AiStatus> {
    await this.activate(input)
    await stopIfRunning()
    return aiEngine.getStatus()
  }

  async activate(input: AiModelActiveInput, guard?: {revision:string;check:()=>void}): Promise<void> {
    const settings = await readAiModelSettings()
    const providerId = readProviderId(input)
    const modelId = typeof input?.modelId === 'string' ? input.modelId.trim() : ''
    const provider = findProvider(settings, providerId)
    if (!provider) throw new Error('提供商不存在')
    if (!modelId || !provider.models.some((item) => item.id === modelId)) {
      throw new Error('模型不存在或已被移除')
    }
    const key = await readProviderApiKey(providerId)
    if (!key) throw new Error(`请先为 ${provider.label} 配置 API Key`)

    if (guard) {
      const current = await readAiModelSettings()
      if (provider.updatedAt !== guard.revision || JSON.stringify(current) !== JSON.stringify(settings)) throw Error('模型已变化')
      guard.check()
    }
    await writeAiModelSettings({ ...settings, active: { providerId, modelId } })
    if (guard) aiEngine.deferModelReload()
  }
}

export const aiModelSettingsService = new AiModelSettingsService()
