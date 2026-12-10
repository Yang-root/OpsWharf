export const CONTEXT_WARN_KEY = 'ops.ai.context-warn.v1'
export const CONTEXT_WARN_OPTIONS = [70, 80, 90] as const
export type ContextWarnThreshold = (typeof CONTEXT_WARN_OPTIONS)[number]
export const DEFAULT_CONTEXT_WARN: ContextWarnThreshold = 80

/** 解析本地保存的阈值；'off' 表示关闭，空值与非法值回落默认阈值。 */
export function parseContextWarnThreshold(raw: string | null): ContextWarnThreshold | null {
  if (raw === 'off') return null
  const value = Number(raw)
  return value === 70 || value === 80 || value === 90 ? value : DEFAULT_CONTEXT_WARN
}

export function readContextWarnThreshold(): ContextWarnThreshold | null {
  try {
    return parseContextWarnThreshold(window.localStorage.getItem(CONTEXT_WARN_KEY))
  } catch {
    return DEFAULT_CONTEXT_WARN
  }
}
