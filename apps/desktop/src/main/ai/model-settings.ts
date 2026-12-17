import type {
  AiModelApi,
  AiModelConfig,
  AiModelInput,
  AiModelSettings,
  AiProviderConfig,
  AiProviderSaveInput
} from '../../shared/api'

/** DeepSeek 走 dsh 原生 llm-deepseek 通道，其余提供商走 llm-pi-ai。 */
export const DEEPSEEK_PROVIDER_ID = 'deepseek-official'
/** 默认模型，必须存在于 dsh 原生通道的模型目录中。 */
export const DEFAULT_MODEL_ID = 'deepseek-flash'

export const MAX_PROVIDERS = 20
export const MAX_MODELS_PER_PROVIDER = 50
export const MAX_API_KEY_LENGTH = 4096
export const MAX_BASE_URL_LENGTH = 512
export const MAX_CONTEXT_WINDOW = 10_000_000
/** 默认 256K 上下文：低于目录宣称的 1M，避免长期占用却不触发压缩。 */
export const DEFAULT_CONTEXT_WINDOW = 262_144
/** 默认单次输出 16K：给 256K 窗口留出压缩触发与摘要生成的空间。 */
export const DEFAULT_MAX_OUTPUT_TOKENS = 16_384

/** 生成段标记：写入 cordis.patch.yml 的模型配置只允许存在一份。 */
export const MODEL_SECTION_BEGIN = '# BEGIN OPSWHARF MODELS'
export const MODEL_SECTION_END = '# END OPSWHARF MODELS'

export const MODEL_APIS: readonly AiModelApi[] = [
  'openai-completions',
  'openai-responses',
  'anthropic-messages',
  'google-generative-ai'
]

export const MODEL_INPUTS: readonly AiModelInput[] = ['text', 'image']

export interface ModelPreset {
  providerId: string
  label: string
  /** 新增预设时的默认模型；模型 ID 仍由用户编辑 */
  defaultModelId: string
  input: AiModelInput[]
}

/** 首期内置预设；Provider ID 与 dsh 已安装目录一致。 */
export const MODEL_PRESETS: readonly ModelPreset[] = [
  {
    providerId: DEEPSEEK_PROVIDER_ID,
    label: 'DeepSeek',
    defaultModelId: DEFAULT_MODEL_ID,
    input: ['text', 'image']
  },
  { providerId: 'openai', label: 'OpenAI', defaultModelId: 'gpt-4.1', input: ['text', 'image'] },
  {
    providerId: 'anthropic',
    label: 'Anthropic',
    defaultModelId: 'claude-sonnet-4-5',
    input: ['text', 'image']
  },
  { providerId: 'moonshotai', label: 'Kimi', defaultModelId: 'kimi-k2-turbo-preview', input: ['text'] },
  { providerId: 'zai', label: 'GLM', defaultModelId: 'glm-4.6', input: ['text'] }
]

const PRESET_IDS = new Set(MODEL_PRESETS.map((preset) => preset.providerId))
/** 与 dsh 插件行同名的 ID 不允许被自定义提供商占用。 */
const RESERVED_PROVIDER_IDS = new Set(['acp', 'llm', 'llm-pi-ai', 'agent-default-model'])

const PROVIDER_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/
const ID_INVALID = /[\s\u0000-\u001f\u007f]/

function isPreset(providerId: string): boolean {
  return PRESET_IDS.has(providerId)
}

export function isDeepSeekProvider(providerId: string): boolean {
  return providerId === DEEPSEEK_PROVIDER_ID
}

/** 密钥存储键：DeepSeek 复用既有 ai:deepseek，其余按提供商独立。 */
export function providerSecretId(providerId: string): string {
  return isDeepSeekProvider(providerId) ? 'ai:deepseek' : `ai:provider:${providerId}`
}

/** 子进程环境变量名：patch 里只写这个名字，不写密钥。 */
export function providerKeyEnvName(providerId: string): string {
  return `OPS_LLM_KEY_${providerId.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`
}

/**
 * 脱敏预览：保留首个 `-`/`_` 之前的标识与前 5、后 4 个字符；
 * 中间可隐藏字符不足 8 个时整串显示为固定点号。
 */
export function maskSecretPreview(secret: string): string {
  const value = secret.trim()
  if (!value) return ''
  if (value.length < 17) return '••••'
  const separator = value.search(/[-_]/)
  const ident = separator > 0 ? value.slice(0, separator) : ''
  const head = value.slice(0, 5)
  const tail = value.slice(-4)
  return `${ident ? `${ident}…` : ''}${head}••••${tail}`
}

export function defaultModelSettings(): AiModelSettings {
  return {
    version: 1,
    providers: [
      {
        providerId: DEEPSEEK_PROVIDER_ID,
        label: 'DeepSeek',
        source: 'builtin',
        models: [
          {
            id: DEFAULT_MODEL_ID,
            label: 'DeepSeek V4.1 Flash',
            contextWindow: DEFAULT_CONTEXT_WINDOW,
            maxTokens: DEFAULT_MAX_OUTPUT_TOKENS,
            input: ['text', 'image']
          }
        ],
        updatedAt: new Date(0).toISOString()
      }
    ],
    active: { providerId: DEEPSEEK_PROVIDER_ID, modelId: DEFAULT_MODEL_ID }
  }
}

function fail(message: string): never {
  throw new Error(message)
}

export function assertProviderId(providerId: string, source: 'builtin' | 'custom'): void {
  if (!PROVIDER_ID_PATTERN.test(providerId)) {
    fail('Provider ID 只能使用小写字母、数字与连字符，长度 1–32')
  }
  if (source === 'builtin') {
    if (!isPreset(providerId)) fail(`未知的内置提供商：${providerId}`)
    return
  }
  if (isPreset(providerId) || RESERVED_PROVIDER_IDS.has(providerId)) {
    fail(`Provider ID「${providerId}」为保留名，请更换`)
  }
}

function normalizeLabel(value: unknown, fallback: string): string {
  if (value === undefined || value === null) return fallback
  if (typeof value !== 'string') fail('显示名必须是文本')
  const label = value.trim()
  if (!label) return fallback
  if (label.length > 80) fail('显示名不能超过 80 个字符')
  if (/[\u0000-\u001f\u007f]/.test(label)) fail('显示名不能包含控制字符')
  return label
}

function normalizeApi(value: unknown, required: boolean): AiModelApi | undefined {
  if (value === undefined || value === null || value === '') {
    if (required) fail('自定义提供商需要选择 API 协议')
    return undefined
  }
  if (typeof value !== 'string' || !MODEL_APIS.includes(value as AiModelApi)) {
    fail('API 协议不合法')
  }
  return value as AiModelApi
}

function normalizeBaseURL(value: unknown, required: boolean): string | undefined {
  if (value === undefined || value === null || value === '') {
    if (required) fail('自定义提供商需要填写 BaseURL')
    return undefined
  }
  if (typeof value !== 'string') fail('BaseURL 必须是文本')
  const text = value.trim()
  if (text.length > MAX_BASE_URL_LENGTH) fail(`BaseURL 不能超过 ${MAX_BASE_URL_LENGTH} 个字符`)
  let url: URL
  try {
    url = new URL(text)
  } catch {
    fail('BaseURL 不是合法地址')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    fail('BaseURL 只支持 http 或 https')
  }
  if (url.username || url.password) fail('BaseURL 不能包含用户名或密码')
  return text
}

function normalizeCapacity(value: unknown, label: string): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isInteger(parsed) || parsed <= 0) fail(`${label}必须是正整数`)
  if (parsed > MAX_CONTEXT_WINDOW) fail(`${label}不能超过 ${MAX_CONTEXT_WINDOW}`)
  return parsed
}

function normalizeInput(value: unknown, modelId: string): AiModelInput[] {
  if (!Array.isArray(value) || value.length === 0) {
    fail(`模型「${modelId}」至少需要选择一种输入类型`)
  }
  const inputs: AiModelInput[] = []
  for (const item of value) {
    if (item !== 'text' && item !== 'image') {
      fail(`模型「${modelId}」的输入类型只能是 text 或 image`)
    }
    if (!inputs.includes(item)) inputs.push(item)
  }
  return inputs
}

/** 规范化并校验模型列表；模型 ID 在同一提供商内唯一。 */
export function normalizeModels(value: unknown): AiModelConfig[] {
  if (!Array.isArray(value) || value.length === 0) fail('至少需要配置一个模型')
  if (value.length > MAX_MODELS_PER_PROVIDER) {
    fail(`单个提供商最多配置 ${MAX_MODELS_PER_PROVIDER} 个模型`)
  }
  const seen = new Set<string>()
  const models: AiModelConfig[] = []
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') fail('模型配置格式不正确')
    const item = raw as Record<string, unknown>
    const id = typeof item.id === 'string' ? item.id.trim() : ''
    if (!id) fail('模型 ID 不能为空')
    if (id.length > 120) fail('模型 ID 不能超过 120 个字符')
    if (ID_INVALID.test(id)) fail(`模型 ID「${id}」不能包含空白或控制字符`)
    if (seen.has(id)) fail(`模型 ID 重复：${id}`)
    seen.add(id)

    const label = item.label === undefined ? undefined : normalizeLabel(item.label, id)
    const contextWindow = normalizeCapacity(item.contextWindow, '上下文窗口')
    const maxTokens = normalizeCapacity(item.maxTokens, '最大输出')
    models.push({
      id,
      ...(label && label !== id ? { label } : {}),
      ...(contextWindow ? { contextWindow } : {}),
      ...(maxTokens ? { maxTokens } : {}),
      input: normalizeInput(item.input, id)
    })
  }
  return models
}

/** API Key：去空白后 0–4096 字符，不允许换行；空串表示删除。 */
export function normalizeApiKey(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') fail('API Key 必须是文本')
  if (/[\r\n]/.test(value)) fail('API Key 不能包含换行')
  const key = value.trim()
  if (key.length > MAX_API_KEY_LENGTH) fail(`API Key 不能超过 ${MAX_API_KEY_LENGTH} 个字符`)
  return key
}

export interface NormalizedProviderConfig {
  providerId: string
  label: string
  api?: AiModelApi
  baseURL?: string
  models: AiModelConfig[]
}

/**
 * 校验保存入参。
 * 内置预设只允许改显示名、模型与密钥；协议与地址由 dsh 目录决定，忽略界面传值。
 */
export function normalizeProviderSaveInput(
  input: AiProviderSaveInput,
  source: 'builtin' | 'custom'
): NormalizedProviderConfig {
  if (!input || typeof input !== 'object') fail('提供商参数格式不正确')
  const providerId = typeof input.providerId === 'string' ? input.providerId.trim() : ''
  assertProviderId(providerId, source)

  const preset = MODEL_PRESETS.find((item) => item.providerId === providerId)
  const label = normalizeLabel(input.label, preset?.label ?? providerId)
  const models = normalizeModels(input.models)

  if (source === 'builtin') {
    return { providerId, label, models }
  }

  const api = normalizeApi(input.api, true)
  const baseURL = normalizeBaseURL(input.baseURL, true)
  return { providerId, label, ...(api ? { api } : {}), ...(baseURL ? { baseURL } : {}), models }
}

function isModelInput(value: unknown): value is AiModelInput[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((item) => item === 'text' || item === 'image')
  )
}

function parseProvider(value: unknown): AiProviderConfig | null {
  if (!value || typeof value !== 'object') return null
  const item = value as Record<string, unknown>
  if (typeof item.providerId !== 'string' || !PROVIDER_ID_PATTERN.test(item.providerId)) return null
  if (item.source !== 'builtin' && item.source !== 'custom') return null
  if (item.source === 'builtin' && !isPreset(item.providerId)) return null
  if (item.source === 'custom' && (isPreset(item.providerId) || RESERVED_PROVIDER_IDS.has(item.providerId))) {
    return null
  }
  if (typeof item.label !== 'string' || !item.label.trim()) return null
  if (!Array.isArray(item.models) || item.models.length === 0) return null
  if (item.models.length > MAX_MODELS_PER_PROVIDER) return null

  const models: AiModelConfig[] = []
  for (const raw of item.models) {
    if (!raw || typeof raw !== 'object') return null
    const model = raw as Record<string, unknown>
    if (typeof model.id !== 'string' || !model.id || ID_INVALID.test(model.id)) return null
    if (!isModelInput(model.input)) return null
    models.push({
      id: model.id,
      ...(typeof model.label === 'string' && model.label ? { label: model.label } : {}),
      ...(typeof model.contextWindow === 'number' ? { contextWindow: model.contextWindow } : {}),
      ...(typeof model.maxTokens === 'number' ? { maxTokens: model.maxTokens } : {}),
      input: [...model.input]
    })
  }

  const api = typeof item.api === 'string' && MODEL_APIS.includes(item.api as AiModelApi)
    ? (item.api as AiModelApi)
    : undefined
  const baseURL = typeof item.baseURL === 'string' && item.baseURL ? item.baseURL : undefined
  if (item.source === 'custom' && (!api || !baseURL)) return null

  return {
    providerId: item.providerId,
    label: item.label,
    source: item.source,
    ...(api ? { api } : {}),
    ...(baseURL ? { baseURL } : {}),
    models,
    updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : new Date(0).toISOString()
  }
}

/** 读取文件后的结构校验；任何不合法都返回 null，由调用方备份并回退默认值。 */
export function parseAiModelSettings(value: unknown): AiModelSettings | null {
  if (!value || typeof value !== 'object') return null
  const data = value as Record<string, unknown>
  if (data.version !== 1) return null
  if (!Array.isArray(data.providers)) return null
  if (data.providers.length > MAX_PROVIDERS) return null

  const providers: AiProviderConfig[] = []
  for (const raw of data.providers) {
    const provider = parseProvider(raw)
    if (!provider) return null
    providers.push(provider)
  }

  let active: AiModelSettings['active'] = null
  if (data.active !== null && data.active !== undefined) {
    if (typeof data.active !== 'object') return null
    const target = data.active as Record<string, unknown>
    if (typeof target.providerId !== 'string' || typeof target.modelId !== 'string') return null
    active = { providerId: target.providerId, modelId: target.modelId }
  }

  return { version: 1, providers, active }
}

/** 当前模型：active 有效则用它，否则回退到第一个提供商的第一个模型。 */
export function resolveActiveModel(settings: AiModelSettings): {
  providerId: string
  modelId: string
} {
  if (settings.active) {
    const provider = settings.providers.find(
      (item) => item.providerId === settings.active?.providerId
    )
    if (provider?.models.some((model) => model.id === settings.active?.modelId)) {
      return { ...settings.active }
    }
  }
  const provider = settings.providers[0]
  const model = provider?.models[0]
  if (provider && model) return { providerId: provider.providerId, modelId: model.id }
  return { providerId: DEEPSEEK_PROVIDER_ID, modelId: DEFAULT_MODEL_ID }
}

export function findProvider(
  settings: AiModelSettings,
  providerId: string
): AiProviderConfig | undefined {
  return settings.providers.find((item) => item.providerId === providerId)
}

/**
 * 旧配置可能没有容量字段；读取时补齐 DeepSeek 默认 256K / 16K，
 * 让设置页与运行配置看到同一组值，同时保留用户显式填写的容量。
 */
export function withBuiltInModelDefaults(settings: AiModelSettings): AiModelSettings {
  return {
    ...settings,
    providers: settings.providers.map((provider) => {
      if (provider.source !== 'builtin' || !isDeepSeekProvider(provider.providerId)) return provider
      return {
        ...provider,
        models: provider.models.map((model) => ({
          ...model,
          contextWindow: model.contextWindow ?? DEFAULT_CONTEXT_WINDOW,
          maxTokens: model.maxTokens ?? DEFAULT_MAX_OUTPUT_TOKENS
        }))
      }
    })
  }
}

/** 当前模型是否声明图片输入；最终能力仍以 ACP initialize 为准。 */
export function activeModelDeclaresImage(settings: AiModelSettings): boolean {
  const active = resolveActiveModel(settings)
  const model = findProvider(settings, active.providerId)?.models.find(
    (item) => item.id === active.modelId
  )
  return model?.input.includes('image') === true
}

function yamlString(value: string): string {
  // JSON 字符串是合法的 YAML 双引号标量，避免模型 ID 里的特殊字符破坏结构
  return JSON.stringify(value)
}

/** DeepSeek 内置模型在目录中的通道特性，替换 models 时必须原样保留。 */
const DEEPSEEK_MODEL_FLAGS: Record<string, { systemPromptUpdate: string; toolUpdate: string }> = {
  [DEFAULT_MODEL_ID]: {
    systemPromptUpdate: 'in-history',
    toolUpdate: 'addition-only'
  }
}

/**
 * DeepSeek 目录默认把上下文窗口声明为 1M，直接使用会长期不触发压缩。
 * 这里以显式 models 覆盖容量；未填写的模型使用 256K / 16K 默认值。
 */
function renderDeepSeekSection(provider: AiProviderConfig, lines: string[]): void {
  lines.push(
    '- id: llm-deepseek',
    '  config:',
    `    maxTokens: ${DEFAULT_MAX_OUTPUT_TOKENS}`,
    '    models:'
  )
  for (const model of provider.models) {
    lines.push(`      - id: ${yamlString(model.id)}`)
    if (model.label && model.label !== model.id) {
      lines.push(`        name: ${yamlString(model.label)}`)
    }
    lines.push(`        contextWindow: ${model.contextWindow ?? DEFAULT_CONTEXT_WINDOW}`)
    if (model.maxTokens !== undefined) lines.push(`        maxTokens: ${model.maxTokens}`)
    lines.push(`        inputModalities: [${model.input.join(', ')}]`)
    const flags = DEEPSEEK_MODEL_FLAGS[model.id]
    if (flags) {
      lines.push(`        systemPromptUpdate: ${flags.systemPromptUpdate}`)
      lines.push(`        toolUpdate: ${flags.toolUpdate}`)
    }
  }
}

/**
 * 渲染写入 cordis.patch.yml 的生成段。
 * 包含 llm-deepseek（内置 DeepSeek 容量覆盖）、llm-pi-ai（仅非 DeepSeek 提供商）
 * 与 acp 三行，不含任何密钥。
 */
export function renderModelPatch(settings: AiModelSettings): string {
  const active = resolveActiveModel(settings)
  const lines: string[] = [MODEL_SECTION_BEGIN]
  const deepseek = settings.providers.find((item) => isDeepSeekProvider(item.providerId))
  const providers = settings.providers.filter((item) => !isDeepSeekProvider(item.providerId))

  if (deepseek && deepseek.models.length > 0) {
    renderDeepSeekSection(deepseek, lines)
  }

  if (providers.length > 0) {
    lines.push('- id: llm-pi-ai', '  config:', '    providers:')
    for (const provider of providers) {
      lines.push(`      ${yamlString(provider.providerId)}:`)
      lines.push(`        displayName: ${yamlString(provider.label)}`)
      lines.push(`        apiKeyEnv: ${yamlString(providerKeyEnvName(provider.providerId))}`)
      if (provider.source === 'custom') {
        lines.push(`        api: ${yamlString(provider.api ?? 'openai-completions')}`)
        lines.push(`        baseURL: ${yamlString(provider.baseURL ?? '')}`)
      }
      lines.push('        models:')
      for (const model of provider.models) {
        lines.push(`          - id: ${yamlString(model.id)}`)
        if (model.label && model.label !== model.id) {
          lines.push(`            name: ${yamlString(model.label)}`)
        }
        if (model.contextWindow) lines.push(`            contextWindow: ${model.contextWindow}`)
        if (model.maxTokens) lines.push(`            maxTokens: ${model.maxTokens}`)
        // 纯文本可省略，避免覆盖 dsh 目录里已有的图片能力
        if (model.input.includes('image')) lines.push(`            input: [${model.input.join(', ')}]`)
      }
    }
  }

  lines.push(
    '- id: acp',
    '  config:',
    `    provider: ${yamlString(active.providerId)}`,
    `    model: ${yamlString(active.modelId)}`,
    MODEL_SECTION_END
  )
  return `${lines.join('\n')}\n`
}
