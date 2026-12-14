import { create } from 'zustand'

export interface Confirmation {
  title: string
  message: string
  confirmLabel?: string
  cancelLabel?: string
  danger?: boolean
  resolve: (accepted: boolean) => void
}

export interface Toast {
  id: number
  message: string
  kind: 'success' | 'error' | 'info'
}

export type AppView =
  | 'workbench'
  | 'dashboard'
  | 'trends'
  | 'settings'
  | 'inspection'
  | 'handover'
  | 'storage'
  | 'scheduled'
  | 'alerts'
  | 'diagnosis'
  | 'fault'
  | 'runbooks'
  | 'releases'
  | 'infra'
  | 'insights'
  | 'maintenance'
  | 'knowledge'

interface UiState {
  confirmation: Confirmation | null
  toast: Toast | null
  view: AppView
  paletteOpen: boolean
  /** 待处理的“新建连接”请求，由连接浏览器打开对话框后消费 */
  pendingNewConnection: boolean
  setView: (view: AppView) => void
  openPalette: () => void
  closePalette: () => void
  togglePalette: () => void
  requestNewConnection: () => void
  consumeNewConnection: () => void
}

export const useUiStore = create<UiState>((set) => ({
  confirmation: null,
  toast: null,
  view: 'workbench',
  paletteOpen: false,
  pendingNewConnection: false,
  setView: (view) => set({ view }),
  openPalette: () => set({ paletteOpen: true }),
  closePalette: () => set({ paletteOpen: false }),
  togglePalette: () => set((state) => ({ paletteOpen: !state.paletteOpen })),
  requestNewConnection: () => set({ pendingNewConnection: true, view: 'workbench' }),
  consumeNewConnection: () => set({ pendingNewConnection: false })
}))
