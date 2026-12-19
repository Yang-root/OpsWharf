import { create } from 'zustand'
import type { SshMetrics } from '@shared/api'

export type SshTabState = '连接中' | '已连接' | '连接失败' | '已断开'
interface SshStatusState {
  sessions: Record<string, SshTabState>
  report: (tabId: string, status?: SshTabState) => void
  host: string | null
  connected: boolean
  metrics: SshMetrics | null
  setStatus: (patch: Partial<Pick<SshStatusState, 'host' | 'connected' | 'metrics'>>) => void
  reset: () => void
}

export const useSshStatusStore = create<SshStatusState>((set) => ({
  sessions: {},
  report: (tabId, status) => set(state => {
    const sessions = { ...state.sessions }
    if (status) sessions[tabId] = status
    else delete sessions[tabId]
    return { sessions }
  }),
  host: null,
  connected: false,
  metrics: null,
  setStatus: (patch) => set(patch),
  reset: () => set({ host: null, connected: false, metrics: null })
}))
