import { create } from 'zustand'
import type { SshMetrics } from '@shared/api'

interface SshStatusState {
  host: string | null
  connected: boolean
  metrics: SshMetrics | null
  setStatus: (patch: Partial<Pick<SshStatusState, 'host' | 'connected' | 'metrics'>>) => void
  reset: () => void
}

export const useSshStatusStore = create<SshStatusState>((set) => ({
  host: null,
  connected: false,
  metrics: null,
  setStatus: (patch) => set(patch),
  reset: () => set({ host: null, connected: false, metrics: null })
}))
