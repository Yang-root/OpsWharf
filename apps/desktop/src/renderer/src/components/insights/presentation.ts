import type { ConnectionSummary, Environment } from '@shared/api'
import type { InsightState } from '@shared/insights'

export interface InsightProps {
  data: InsightState
  connections: ConnectionSummary[]
  perform(action?: () => Promise<void>, refresh?: boolean): Promise<void>
}

export const envLabels: Record<Environment, string> = { local: '本地', test: '测试', prod: '生产' }
export const card = 'rounded-lg border border-line bg-panel p-3'
export const grid = 'grid grid-cols-[repeat(auto-fit,minmax(min(100%,172px),1fr))] items-end gap-2'
export const time = (value: string) => new Date(value).toLocaleString()
export function connectionLabel(item: ConnectionSummary) {
  return envLabels[item.env] + ' · ' + item.name + ' · ' + item.type + ' · ' + item.id.slice(-6)
}
