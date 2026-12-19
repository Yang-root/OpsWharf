import type { Environment } from '@shared/api'

export const ENV_LABEL: Record<Environment, string> = { local: '本地', test: '测试', prod: '生产' }
export const ENV_ORDER: Environment[] = ['local', 'test', 'prod']
export const WEEKDAY_LABEL = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

export function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : '操作失败'
}

export function formatTime(value: string | null): string {
  return value ? new Date(value).toLocaleString() : '-'
}

export function durationText(startedAt: string, finishedAt: string | null): string {
  const end = finishedAt ? new Date(finishedAt).getTime() : Date.now()
  const ms = Math.max(0, end - new Date(startedAt).getTime())
  if (ms < 1000) return `${ms}ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`
  return `${Math.round(ms / 60_000)}m`
}
