import { describe, expect, it } from 'vitest'
import type { AiModelConfig, AiModelSettings, AiProviderConfig } from '../../shared/api'
import {
  DEFAULT_MODEL_ID,
  DEEPSEEK_PROVIDER_ID,
  activeModelDeclaresImage,
  assertProviderId,
  defaultModelSettings,
  maskSecretPreview,
  normalizeApiKey,
  normalizeModels,
  normalizeProviderSaveInput,
  parseAiModelSettings,
  providerKeyEnvName,
  providerSecretId,
  renderModelPatch,
  resolveActiveModel
} from './model-settings'

function customProvider(overrides: Partial<AiProviderConfig> = {}): AiProviderConfig {
  return {
    providerId: 'my-gateway',
    label: '公司网关',
    source: 'custom',
    api: 'openai-completions',
    baseURL: 'https://gateway.example/v1',
    models: [
      { id: 'legacy-chat', input: ['text'] },
      { id: 'vision-preview', label: 'Vision', contextWindow: 128000, input: ['text', 'image'] }
    ],
    updatedAt: new Date(0).toISOString(),
    ...overrides
  }
}

function settingsWith(provider: AiProviderConfig): AiModelSettings {
  return {
    version: 1,
    providers: [defaultModelSettings().providers[0], provider],
    active: { providerId: 'deepseek-official', modelId: DEFAULT_MODEL_ID }
  }
}

describe('默认配置与预设', () => {
  it('默认只有内置 DeepSeek 且 active 指向它', () => {
    const settings = defaultModelSettings()
    expect(settings.providers.map((item) => item.providerId)).toEqual([DEEPSEEK_PROVIDER_ID])
    expect(settings.active).toEqual({
      providerId: DEEPSEEK_PROVIDER_ID,
      modelId: DEFAULT_MODEL_ID
    })
    expect(settings.providers[0].models[0]).toMatchObject({
      contextWindow: 262_144,
      maxTokens: 16_384
    })
  })

  it('active 非法时回退到第一个提供商的第一个模型', () => {
    const settings: AiModelSettings = {
      ...defaultModelSettings(),
      active: { providerId: 'missing', modelId: 'missing' }
    }
    expect(resolveActiveModel(settings)).toEqual({
      providerId: DEEPSEEK_PROVIDER_ID,
      modelId: DEFAULT_MODEL_ID
    })
  })

  it('密钥存储键与环境变量名按提供商映射', () => {
    expect(providerSecretId(DEEPSEEK_PROVIDER_ID)).toBe('ai:deepseek')
    expect(providerSecretId('my-gateway')).toBe('ai:provider:my-gateway')
    expect(providerKeyEnvName('my-gateway')).toBe('OPS_LLM_KEY_MY_GATEWAY')
  })
})

describe('Provider ID 校验', () => {
  it('接受合法自定义 ID', () => {
    expect(() => assertProviderId('my-gateway-01', 'custom')).not.toThrow()
  })

  it('拒绝大写、空白、超长与保留名', () => {
    expect(() => assertProviderId('MyGateway', 'custom')).toThrow()
    expect(() => assertProviderId('my gateway', 'custom')).toThrow()
    expect(() => assertProviderId('a'.repeat(33), 'custom')).toThrow()
    expect(() => assertProviderId('acp', 'custom')).toThrow('保留名')
    expect(() => assertProviderId('openai', 'custom')).toThrow('保留名')
  })

  it('内置提供商必须是预设 ID', () => {
    expect(() => assertProviderId('openai', 'builtin')).not.toThrow()
    expect(() => assertProviderId('my-gateway', 'builtin')).toThrow('未知的内置提供商')
  })
})

describe('模型校验', () => {
  it('拒绝空列表、重复与含空白的 ID', () => {
    expect(() => normalizeModels([])).toThrow('至少需要配置一个模型')
    expect(() =>
      normalizeModels([
        { id: 'a', input: ['text'] },
        { id: 'a', input: ['text'] }
      ])
    ).toThrow('模型 ID 重复')
    expect(() => normalizeModels([{ id: 'a b', input: ['text'] }])).toThrow('空白或控制字符')
  })

  it('拒绝空输入类型与非法容量', () => {
    expect(() => normalizeModels([{ id: 'a', input: [] }])).toThrow('输入类型')
    expect(() => normalizeModels([{ id: 'a', input: ['audio'] }])).toThrow('text 或 image')
    expect(() => normalizeModels([{ id: 'a', input: ['text'], contextWindow: 0 }])).toThrow(
      '上下文窗口必须是正整数'
    )
    expect(() => normalizeModels([{ id: 'a', input: ['text'], maxTokens: 10_000_001 }])).toThrow(
      '不能超过'
    )
  })

  it('去重输入类型并保留容量', () => {
    const models = normalizeModels([
      { id: 'a', label: '模型 A', input: ['text', 'image', 'text'], contextWindow: 128000 }
    ])
    expect(models).toEqual([
      { id: 'a', label: '模型 A', contextWindow: 128000, input: ['text', 'image'] }
    ])
  })
})

describe('提供商保存校验', () => {
  it('自定义提供商必填协议与地址', () => {
    expect(() =>
      normalizeProviderSaveInput(
        { providerId: 'my-gateway', models: [{ id: 'a', input: ['text'] }] },
        'custom'
      )
    ).toThrow('API 协议')
    expect(() =>
      normalizeProviderSaveInput(
        {
          providerId: 'my-gateway',
          api: 'openai-completions',
          models: [{ id: 'a', input: ['text'] }]
        },
        'custom'
      )
    ).toThrow('BaseURL')
  })

  it('拒绝非 http(s) 与内嵌凭据的 BaseURL', () => {
    const models: AiModelConfig[] = [{ id: 'a', input: ['text'] }]
    expect(() =>
      normalizeProviderSaveInput(
        { providerId: 'my-gateway', api: 'openai-completions', baseURL: 'ftp://x.example', models },
        'custom'
      )
    ).toThrow('http')
    expect(() =>
      normalizeProviderSaveInput(
        {
          providerId: 'my-gateway',
          api: 'openai-completions',
          baseURL: 'https://user:pass@x.example',
          models
        },
        'custom'
      )
    ).toThrow('用户名或密码')
  })

  it('内置预设忽略协议与地址', () => {
    const result = normalizeProviderSaveInput(
      {
        providerId: 'openai',
        api: 'anthropic-messages',
        baseURL: 'https://ignored.example',
        models: [{ id: 'gpt-4.1', input: ['text'] }]
      },
      'builtin'
    )
    expect(result.api).toBeUndefined()
    expect(result.baseURL).toBeUndefined()
    expect(result.label).toBe('OpenAI')
  })
})

describe('API Key 规范化', () => {
  it('去除首尾空白并拒绝换行与超长', () => {
    expect(normalizeApiKey('  sk-test  ')).toBe('sk-test')
    expect(normalizeApiKey('')).toBe('')
    expect(() => normalizeApiKey('sk-a\nsk-b')).toThrow('换行')
    expect(() => normalizeApiKey('a'.repeat(4097))).toThrow('不能超过')
  })
})

describe('脱敏预览', () => {
  it('保留标识与前 5 后 4 个字符', () => {
    expect(maskSecretPreview('sk-1234567890abcdef')).toBe('sk…sk-12••••cdef')
  })

  it('过短的密钥整串打点', () => {
    expect(maskSecretPreview('sk-short')).toBe('••••')
    expect(maskSecretPreview('')).toBe('')
  })
})

describe('生成段渲染', () => {
  it('仅 DeepSeek 时写入 256K 容量且不生成 llm-pi-ai', () => {
    const patch = renderModelPatch(defaultModelSettings())
    expect(patch).not.toContain('llm-pi-ai')
    expect(patch).toContain('- id: llm-deepseek')
    expect(patch).toContain('contextWindow: 262144')
    expect(patch).toContain('maxTokens: 16384')
    expect(patch).toContain('inputModalities: [text, image]')
    expect(patch).toContain('systemPromptUpdate: in-history')
    expect(patch).toContain('toolUpdate: addition-only')
    expect(patch).toContain('- id: acp')
    expect(patch).toContain('provider: "deepseek-official"')
    expect(patch).toContain('model: "deepseek-flash"')
  })

  it('DeepSeek 显式容量覆盖默认值', () => {
    const settings = defaultModelSettings()
    const model = settings.providers[0].models[0]
    model.contextWindow = 128_000
    model.maxTokens = 8_192
    const patch = renderModelPatch(settings)
    expect(patch).toContain('contextWindow: 128000')
    expect(patch).toContain('maxTokens: 8192')
    expect(patch).not.toContain('contextWindow: 262144')
  })

  it('自定义提供商写出协议、地址与模型，纯文本省略 input', () => {
    const patch = renderModelPatch(settingsWith(customProvider()))
    expect(patch).toContain('apiKeyEnv: "OPS_LLM_KEY_MY_GATEWAY"')
    expect(patch).toContain('api: "openai-completions"')
    expect(patch).toContain('baseURL: "https://gateway.example/v1"')
    expect(patch).toContain('name: "Vision"')
    expect(patch).toContain('contextWindow: 128000')
    expect(patch).toContain('input: [text, image]')
    expect(patch.match(/input:/g)).toHaveLength(1)
    // 生成段不含任何密钥明文
    expect(patch).not.toContain('sk-')
  })

  it('active 指向自定义模型时 acp 行同步', () => {
    const settings = settingsWith(customProvider())
    settings.active = { providerId: 'my-gateway', modelId: 'legacy-chat' }
    const patch = renderModelPatch(settings)
    expect(patch).toContain('provider: "my-gateway"')
    expect(patch).toContain('model: "legacy-chat"')
  })
})

describe('配置文件解析', () => {
  it('接受合法配置', () => {
    const settings = settingsWith(customProvider())
    expect(parseAiModelSettings(settings)).toEqual(settings)
  })

  it('拒绝版本、结构、模型与自定义字段缺失', () => {
    expect(parseAiModelSettings({ version: 2, providers: [], active: null })).toBeNull()
    expect(parseAiModelSettings({ version: 1, providers: 'x', active: null })).toBeNull()
    expect(parseAiModelSettings({ version: 1, providers: [{ providerId: 'x' }], active: null })).toBeNull()
    expect(
      parseAiModelSettings({
        version: 1,
        providers: [{ ...customProvider(), api: undefined, baseURL: undefined }],
        active: null
      })
    ).toBeNull()
  })

  it('拒绝伪造的内置 ID 与占用预设 ID 的自定义提供商', () => {
    expect(
      parseAiModelSettings({
        version: 1,
        providers: [customProvider({ providerId: 'unknown-builtin', source: 'builtin' })],
        active: null
      })
    ).toBeNull()
    expect(
      parseAiModelSettings({
        version: 1,
        providers: [customProvider({ providerId: 'openai' })],
        active: null
      })
    ).toBeNull()
  })
})

describe('图片能力声明', () => {
  it('跟随 active 模型的 input', () => {
    const settings = settingsWith(customProvider())
    // 默认 DeepSeek 模型声明了图片输入
    expect(activeModelDeclaresImage(settings)).toBe(true)
    settings.active = { providerId: 'my-gateway', modelId: 'legacy-chat' }
    expect(activeModelDeclaresImage(settings)).toBe(false)
    settings.active = { providerId: 'my-gateway', modelId: 'vision-preview' }
    expect(activeModelDeclaresImage(settings)).toBe(true)
  })
})
