/** 会话记住创建时的模型选择；恢复时应与当前 profile 对齐，否则能力声明与实际不符。 */
export interface ModelAlignment {
  /** session/resume 返回的当前模型值 */
  current: string
  /** 当前 profile 期望的模型值 */
  desired: string
}

/** 期望的模型选择。 */
export interface DesiredModel {
  provider: string
  model: string
}

/** dsh 模型选择的 ACP 值编码：`JSON.stringify([provider, model])`（见 dsh model-control）。 */
export function modelValue(provider: string, model: string): string {
  return JSON.stringify([provider, model])
}

/**
 * 从 session/resume 的 configOptions 计算模型对齐计划。
 * 找不到模型选项（旧版 dsh 或异常响应）时返回 null，调用方应新建会话。
 */
export function planModelAlignment(
  configOptions: unknown,
  desired: DesiredModel
): ModelAlignment | null {
  if (!Array.isArray(configOptions)) return null
  const option = configOptions.find(
    (item: unknown): item is { id?: unknown; currentValue?: unknown } =>
      !!item && typeof item === 'object' && (item as { id?: unknown }).id === 'model'
  )
  if (!option || typeof option.currentValue !== 'string') return null
  return {
    current: option.currentValue,
    desired: modelValue(desired.provider, desired.model)
  }
}
