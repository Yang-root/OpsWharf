import { create } from 'zustand'

export type AiMode = 'copilot' | 'agent'

const SIDEBAR_MIN = 220
const SIDEBAR_MAX = 420
const AI_MIN = 300
const AI_MAX = 520

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

interface LayoutState {
  sidebarWidth: number
  aiWidth: number
  aiCollapsed: boolean
  aiMode: AiMode
  setSidebarWidth: (width: number) => void
  setAiWidth: (width: number) => void
  toggleAi: () => void
  setAiMode: (mode: AiMode) => void
}

export const useLayoutStore = create<LayoutState>((set) => ({
  sidebarWidth: 260,
  aiWidth: 340,
  aiCollapsed: false,
  aiMode: 'copilot',
  setSidebarWidth: (width) => set({ sidebarWidth: clamp(width, SIDEBAR_MIN, SIDEBAR_MAX) }),
  setAiWidth: (width) => set({ aiWidth: clamp(width, AI_MIN, AI_MAX) }),
  toggleAi: () => set((state) => ({ aiCollapsed: !state.aiCollapsed })),
  setAiMode: (mode) => set({ aiMode: mode })
}))
