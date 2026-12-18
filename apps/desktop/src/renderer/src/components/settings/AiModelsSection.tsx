import { Check, Plus, RefreshCw, Trash2, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import type {
  AiModelApi,
  AiModelConfig,
  AiModelInput,
  AiProviderSaveInput,
  AiProviderView
} from '@shared/api'
import { confirmAction } from '../../lib/feedback'
import { useAiStore } from '../../stores/ai.store'

const AI_STATE_LABEL: Record<string, string> = {
  ready: '已就绪',
  starting: '启动中',
  stopped: '已停止',
  error: '异常'
}

const API_OPTIONS: Array<{ id: AiModelApi; label: string }> = [
  { id: 'openai-completions', label: 'OpenAI Chat Completions' },
  { id: 'openai-responses', label: 'OpenAI Responses' },
  { id: 'anthropic-messages', label: 'Anthropic Messages' },
  { id: 'google-generative-ai', label: 'Gemini API' }
]

interface ModelDraft {
  id: string
  label: string
  contextWindow: string
  maxTokens: string
  text: boolean
  image: boolean
}

interface ProviderDraft {
  providerId: string
  source: 'builtin' | 'custom'
  isNew: boolean
  label: string
  api: AiModelApi
  baseURL: string
  apiKey: string
  models: ModelDraft[]
  /** 保存后切换到的模型 ID；空串表示不切换 */
  activeModelId: string
}

function emptyModel(): ModelDraft {
  return { id: '', label: '', contextWindow: '', maxTokens: '', text: true, image: false }
}

function draftFromProvider(provider: AiProviderView, activeModelId: string): ProviderDraft {
  return {
    providerId: provider.providerId,
    source: provider.source,
    isNew: false,
    label: provider.label,
    api: provider.api ?? 'openai-completions',
    baseURL: provider.baseURL ?? '',
    apiKey: '',
    activeModelId,
    models: provider.models.map((model) => ({
      id: model.id,
      label: model.label ?? '',
      contextWindow: model.contextWindow ? String(model.contextWindow) : '',
      maxTokens: model.maxTokens ? String(model.maxTokens) : '',
      text: model.input.includes('text'),
      image: model.input.includes('image')
    }))
  }
}

function toModelInput(row: ModelDraft): AiModelConfig {
  const input: AiModelInput[] = []
  if (row.text) input.push('text')
  if (row.image) input.push('image')
  return {
    id: row.id.trim(),
    ...(row.label.trim() ? { label: row.label.trim() } : {}),
    ...(row.contextWindow.trim() ? { contextWindow: Number(row.contextWindow) } : {}),
    ...(row.maxTokens.trim() ? { maxTokens: Number(row.maxTokens) } : {}),
    input
  }
}

/**
 * 设置页的模型提供商管理：状态卡、提供商卡片、编辑表单与当前模型切换。
 * 密钥只写：输入框留空表示不修改，已保存的只显示脱敏预览。
 */
export function AiModelsSection() {
  const status = useAiStore((s) => s.status)
  const aiError = useAiStore((s) => s.error)
  const models = useAiStore((s) => s.modelSettings)
  const modelsError = useAiStore((s) => s.modelSettingsError)
  const refreshAi = useAiStore((s) => s.refresh)
  const loadModels = useAiStore((s) => s.loadModelSettings)
  const saveProvider = useAiStore((s) => s.saveModelProvider)
  const removeProvider = useAiStore((s) => s.removeModelProvider)
  const setProviderKey = useAiStore((s) => s.setProviderKey)
  const applyActiveModel = useAiStore((s) => s.applyActiveModel)

  const [draft, setDraft] = useState<ProviderDraft | null>(null)
  const [busy, setBusy] = useState(false)
  const [localError, setLocalError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [selectedProvider, setSelectedProvider] = useState('')
  const [selectedModel, setSelectedModel] = useState('')

  useEffect(() => {
    if (!models) void loadModels()
  }, [models, loadModels])

  useEffect(() => {
    const active = models?.active
    if (!active) return
    setSelectedProvider(active.providerId)
    setSelectedModel(active.modelId)
  }, [models?.active?.providerId, models?.active?.modelId])

  const providerLabel = (providerId: string | null | undefined): string => {
    if (!providerId) return ''
    return models?.providers.find((item) => item.providerId === providerId)?.label ?? providerId
  }

  const imageInput =
    status?.state === 'ready' ? status.imageInput : (models?.imageInput ?? false)
  const currentProvider = models?.providers.find((item) => item.providerId === selectedProvider)
  const presetOptions = models?.presets.filter((item) => !item.added) ?? []

  function openNewProvider(source: 'builtin' | 'custom', providerId = '', label = ''): void {
    setLocalError(null)
    setNotice(null)
    setDraft({
      providerId,
      source,
      isNew: true,
      label: label || providerId,
      api: 'openai-completions',
      baseURL: '',
      apiKey: '',
      activeModelId: '',
      models: [emptyModel()]
    })
  }

  function updateDraft(patch: Partial<ProviderDraft>): void {
    setDraft((current) => (current ? { ...current, ...patch } : current))
  }

  function updateModel(index: number, patch: Partial<ModelDraft>): void {
    setDraft((current) => {
      if (!current) return current
      const models = current.models.map((row, at) => (at === index ? { ...row, ...patch } : row))
      return { ...current, models }
    })
  }

  async function submitDraft(): Promise<void> {
    if (!draft || busy) return
    setBusy(true)
    setLocalError(null)
    try {
      const input: AiProviderSaveInput = {
        providerId: draft.providerId.trim(),
        ...(draft.label.trim() ? { label: draft.label.trim() } : {}),
        ...(draft.source === 'custom'
          ? { api: draft.api, baseURL: draft.baseURL.trim() }
          : {}),
        models: draft.models.map(toModelInput),
        ...(draft.apiKey.trim() ? { apiKey: draft.apiKey.trim() } : {})
      }
      await saveProvider(input)
      // 编辑时可直接把某模型设为当前模型；已保存且与当前一致则无需重启引擎
      const targetModel = draft.activeModelId
      if (targetModel && input.models.some((model) => model.id === targetModel)) {
        const active = models?.active
        const unchanged =
          active?.providerId === input.providerId && active.modelId === targetModel
        if (!unchanged) {
          await applyActiveModel({ providerId: input.providerId, modelId: targetModel })
          setDraft(null)
          setNotice('已保存配置并切换当前模型，AI 引擎将重启并新建会话')
          return
        }
      }
      setDraft(null)
      setNotice('已保存提供商配置')
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : '保存失败')
    } finally {
      setBusy(false)
    }
  }

  async function handleRemove(provider: AiProviderView): Promise<void> {
    setLocalError(null)
    const accepted = await confirmAction({
      title: `移除 ${provider.label}？`,
      message: '该提供商的模型配置与已保存密钥会一并清除，此操作不可撤销。',
      confirmLabel: '移除',
      cancelLabel: '保留'
    })
    if (!accepted) return
    try {
      await removeProvider(provider.providerId)
      setNotice('已移除提供商')
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : '移除失败')
    }
  }

  async function handleClearKey(providerId: string): Promise<void> {
    const accepted = await confirmAction({
      title: '清除已保存密钥？',
      message: '清除后该提供商无法启动，直到重新填写密钥。',
      confirmLabel: '清除',
      cancelLabel: '取消'
    })
    if (!accepted) return
    setLocalError(null)
    try {
      await setProviderKey({ providerId, apiKey: '' })
      setNotice('已清除密钥')
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : '清除失败')
    }
  }

  async function applySelection(): Promise<void> {
    if (!selectedProvider || !selectedModel) return
    const accepted = await confirmAction({
      title: '切换当前模型？',
      message: '切换后 AI 引擎会停止并新建会话，下一次提问时自动启动。',
      confirmLabel: '切换',
      cancelLabel: '取消'
    })
    if (!accepted) return
    setLocalError(null)
    try {
      await applyActiveModel({ providerId: selectedProvider, modelId: selectedModel })
      setNotice('已切换，AI 引擎将重启并新建会话')
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : '切换失败')
    }
  }

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        <span
          className={`chip ${
            status?.state === 'ready'
              ? 'chip-success'
              : status?.state === 'error'
                ? 'chip-danger'
                : ''
          }`}
        >
          {AI_STATE_LABEL[status?.state ?? ''] ?? '未启动'}
        </span>
        <span className="chip">
          {providerLabel(status?.provider)} / {status?.model ?? '未选择模型'}
        </span>
        <span className="chip">{status?.configured ? '已配置 Key' : '未配置 Key'}</span>
        <span className="chip">{imageInput ? '支持图片' : '仅文本'}</span>
        <button
          type="button"
          onClick={() => void refreshAi()}
          className="btn btn-ghost ml-auto h-7 px-2 text-[12px]"
        >
          <RefreshCw size={12} />
          刷新状态
        </button>
      </div>

      <div className="mt-4">
        <div className="flex items-center justify-between gap-2">
          <p className="text-[12px] font-medium text-ink">模型提供商</p>
          <button
            type="button"
            className="btn btn-ghost h-7 px-2 text-[12px]"
            onClick={() => openNewProvider('custom')}
          >
            <Plus size={12} />
            自定义模型 API
          </button>
        </div>

        <div className="mt-2 space-y-2">
          {models?.providers.map((provider) => (
            <div
              key={provider.providerId}
              className="flex items-start gap-3 rounded-2xl bg-panel-soft/60 px-3.5 py-3 transition-colors duration-150 hover:bg-panel-soft"
            >
              <div className="min-w-0 flex-1">
                <p className="text-[12px] font-medium text-ink">
                  {provider.label}
                  <span className="ml-1.5 text-[12px] font-normal text-muted">
                    {provider.source === 'builtin' ? '内置' : '自定义'}
                  </span>
                </p>
                <p className="mt-0.5 break-all text-[12px] text-muted">
                  {provider.source === 'custom'
                    ? `${provider.api ?? '未设置协议'} · ${provider.baseURL ?? '未设置地址'}`
                    : '端点与协议由 dsh 目录提供'}
                  {' · '}
                  {provider.models.length} 个模型
                </p>
                <p className="mt-0.5 text-[12px]">
                  <span className={provider.key.configured ? 'text-success' : 'text-muted'}>
                    {provider.key.configured ? `密钥 ${provider.key.preview}` : '未保存密钥'}
                  </span>
                  <span className="ml-2 text-muted">
                    {provider.available ? '可启动' : '缺少密钥或模型'}
                  </span>
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  className="btn btn-secondary h-7 px-2 text-[12px]"
                  onClick={() => {
                    setLocalError(null)
                    setNotice(null)
                    setDraft(
                      draftFromProvider(
                        provider,
                        models?.active?.providerId === provider.providerId
                          ? models.active.modelId
                          : ''
                      )
                    )
                  }}
                >
                  编辑
                </button>
                {provider.providerId !== 'deepseek-official' && (
                  <button
                    type="button"
                    className="btn btn-ghost h-7 px-2 text-[12px] text-danger"
                    onClick={() => void handleRemove(provider)}
                    aria-label={`移除 ${provider.label}`}
                  >
                    <Trash2 size={12} />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>

        {presetOptions.length > 0 && (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <span className="text-[12px] text-muted">可添加：</span>
            {presetOptions.map((preset) => (
              <button
                key={preset.providerId}
                type="button"
                className="btn btn-secondary h-7 px-2 text-[12px]"
                onClick={() => openNewProvider('builtin', preset.providerId, preset.label)}
              >
                <Plus size={12} />
                {preset.label}
              </button>
            ))}
          </div>
        )}

        {draft && (
          <div className="mt-3 rounded-2xl bg-panel-soft/50 p-3.5">
            <div className="flex items-center justify-between">
              <p className="text-[12px] font-semibold text-ink">
                {draft.isNew ? '添加提供商' : `编辑 ${draft.label || draft.providerId}`}
              </p>
              <button
                type="button"
                className="btn btn-ghost h-7 px-2"
                onClick={() => setDraft(null)}
                aria-label="关闭编辑"
              >
                <X size={13} />
              </button>
            </div>

            <div className="mt-2 grid gap-2 md:grid-cols-2">
              <label className="flex flex-col gap-1">
                <span className="text-[12px] text-muted">显示名</span>
                <input
                  className="field"
                  value={draft.label}
                  onChange={(event) => updateDraft({ label: event.target.value })}
                  placeholder="例如 公司网关"
                />
              </label>
              {draft.source === 'custom' && (
                <label className="flex flex-col gap-1">
                  <span className="text-[12px] text-muted">
                    Provider ID
                    <span className="ml-1">（创建后不可修改）</span>
                  </span>
                  <input
                    className="field font-mono"
                    value={draft.providerId}
                    disabled={!draft.isNew}
                    onChange={(event) => updateDraft({ providerId: event.target.value })}
                    placeholder="company-gateway"
                  />
                </label>
              )}
              {draft.source === 'custom' && (
                <label className="flex flex-col gap-1">
                  <span className="text-[12px] text-muted">API 协议</span>
                  <select
                    className="field"
                    value={draft.api}
                    onChange={(event) => updateDraft({ api: event.target.value as AiModelApi })}
                  >
                    {API_OPTIONS.map((option) => (
                      <option key={option.id} value={option.id}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {draft.source === 'custom' && (
                <label className="flex flex-col gap-1">
                  <span className="text-[12px] text-muted">BaseURL</span>
                  <input
                    className="field font-mono"
                    value={draft.baseURL}
                    onChange={(event) => updateDraft({ baseURL: event.target.value })}
                    placeholder="https://gateway.example/v1"
                  />
                </label>
              )}
              <div className="flex flex-col gap-1 md:col-span-2">
                <span className="text-[12px] text-muted">
                  API Key
                  <span className="ml-1">（只写，留空表示不修改）</span>
                </span>
                <input
                  type="password"
                  className="field font-mono"
                  value={draft.apiKey}
                  onChange={(event) => updateDraft({ apiKey: event.target.value })}
                  placeholder={
                    models?.providers.find((item) => item.providerId === draft.providerId)?.key
                      .configured
                      ? '已保存密钥，留空保持不变'
                      : 'sk-...'
                  }
                />
                {!draft.isNew &&
                  models?.providers.find((item) => item.providerId === draft.providerId)?.key
                    .configured && (
                    <button
                      type="button"
                      className="btn btn-ghost mt-1 h-7 w-fit px-2 text-[12px] text-danger"
                      onClick={() => void handleClearKey(draft.providerId)}
                    >
                      清除已保存密钥
                    </button>
                  )}
              </div>
            </div>

            <div className="mt-3 space-y-2">
              <div className="flex items-center justify-between">
                <p className="text-[12px] text-muted">模型列表</p>
                <button
                  type="button"
                  className="btn btn-ghost h-7 px-2 text-[12px]"
                  onClick={() => updateDraft({ models: [...draft.models, emptyModel()] })}
                >
                  <Plus size={12} />
                  添加模型
                </button>
              </div>
              {draft.models.map((row, index) => (
                <div
                  key={index}
                  className="grid gap-2 rounded-xl bg-panel px-3 py-2.5 shadow-[var(--app-shadow-card)] md:grid-cols-12"
                >
                  <label className="md:col-span-3">
                    <span className="text-[12px] text-muted">模型 ID</span>
                    <input
                      className="field font-mono"
                      value={row.id}
                      onChange={(event) => updateModel(index, { id: event.target.value })}
                      placeholder="gpt-4.1"
                    />
                  </label>
                  <label className="md:col-span-3">
                    <span className="text-[12px] text-muted">显示名</span>
                    <input
                      className="field"
                      value={row.label}
                      onChange={(event) => updateModel(index, { label: event.target.value })}
                      placeholder="可选"
                    />
                  </label>
                  <label className="md:col-span-2">
                    <span className="text-[12px] text-muted">上下文窗口</span>
                    <input
                      className="field font-mono"
                      value={row.contextWindow}
                      onChange={(event) => updateModel(index, { contextWindow: event.target.value })}
                      placeholder="可选"
                    />
                  </label>
                  <label className="md:col-span-2">
                    <span className="text-[12px] text-muted">最大输出</span>
                    <input
                      className="field font-mono"
                      value={row.maxTokens}
                      onChange={(event) => updateModel(index, { maxTokens: event.target.value })}
                      placeholder="可选"
                    />
                  </label>
                  <div className="flex items-end gap-2 md:col-span-2">
                    <label className="flex items-center gap-1 text-[12px]">
                      <input
                        type="checkbox"
                        checked={row.text}
                        onChange={(event) => updateModel(index, { text: event.target.checked })}
                      />
                      文本
                    </label>
                    <label className="flex items-center gap-1 text-[12px]">
                      <input
                        type="checkbox"
                        checked={row.image}
                        onChange={(event) => updateModel(index, { image: event.target.checked })}
                      />
                      图片
                    </label>
                    <button
                      type="button"
                      className="btn btn-ghost ml-auto h-7 px-1.5 text-danger"
                      onClick={() =>
                        updateDraft({ models: draft.models.filter((_, at) => at !== index) })
                      }
                      aria-label="删除模型"
                      disabled={draft.models.length <= 1}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>
              ))}
            </div>

            <div className="mt-3 flex flex-wrap items-center gap-2">
              <label className="flex items-center gap-2 text-[12px] text-muted">
                保存后切换当前模型
                <select
                  className="field w-auto min-w-[160px]"
                  value={draft.activeModelId}
                  onChange={(event) => updateDraft({ activeModelId: event.target.value })}
                >
                  <option value="">不切换</option>
                  {draft.models
                    .filter((row) => row.id.trim())
                    .map((row, at) => (
                      <option key={`${row.id}-${at}`} value={row.id.trim()}>
                        {row.id.trim()}
                      </option>
                    ))}
                </select>
              </label>
            </div>

            <div className="mt-3 flex items-center gap-2">
              <button
                type="button"
                className="btn btn-primary h-7 px-3 text-[12px]"
                onClick={() => void submitDraft()}
                disabled={busy}
              >
                {busy ? '保存中…' : '保存提供商'}
              </button>
              <button
                type="button"
                className="btn btn-ghost h-7 px-3 text-[12px]"
                onClick={() => setDraft(null)}
              >
                取消
              </button>
            </div>
            {localError && <p className="mt-1.5 text-[12px] text-danger">{localError}</p>}
          </div>
        )}
      </div>

      <div className="mt-4 rounded-2xl bg-panel-soft/60 px-3.5 py-3">
        <p className="text-[12px] font-medium text-ink">当前模型</p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <select
            className="field w-auto min-w-[160px]"
            value={selectedProvider}
            onChange={(event) => {
              const providerId = event.target.value
              setSelectedProvider(providerId)
              const provider = models?.providers.find((item) => item.providerId === providerId)
              setSelectedModel(provider?.models[0]?.id ?? '')
            }}
          >
            <option value="">选择提供商</option>
            {models?.providers.map((provider) => (
              <option key={provider.providerId} value={provider.providerId}>
                {provider.label}
              </option>
            ))}
          </select>
          <select
            className="field w-auto min-w-[160px]"
            value={selectedModel}
            onChange={(event) => setSelectedModel(event.target.value)}
          >
            <option value="">选择模型</option>
            {(currentProvider?.models ?? []).map((model) => (
              <option key={model.id} value={model.id}>
                {model.label ? `${model.label}（${model.id}）` : model.id}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn btn-primary h-7 px-3 text-[12px]"
            onClick={() => void applySelection()}
            disabled={!selectedProvider || !selectedModel}
          >
            <Check size={12} />
            应用
          </button>
        </div>
        <p className="mt-2 text-[12px] leading-4 text-muted">
          密钥只保存在本机并加密存储；模型能读取的输入类型由提供商标注与运行时声明共同决定。
        </p>
        {notice && <p className="mt-1.5 text-[12px] text-success">{notice}</p>}
        {(localError || modelsError || aiError) && (
          <p className="mt-1.5 text-[12px] text-danger">{localError ?? modelsError ?? aiError}</p>
        )}
      </div>
    </div>
  )
}
