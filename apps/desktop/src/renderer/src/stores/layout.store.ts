import { create } from 'zustand'
import { persist } from 'zustand/middleware'

export type AiMode = 'copilot' | 'agent'

const SIDEBAR_MIN = 240
const SIDEBAR_MAX = 360
export const AI_MIN = 320
export const AI_MAX = 760

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

interface LayoutState {
  classicNav: boolean
  toggleNavigation: () => void
  sidebarWidth: number
  aiWidth: number
  aiCollapsed: boolean
  aiMode: AiMode
  setSidebarWidth: (width: number) => void
  setAiWidth: (width: number) => void
  toggleAi: () => void
  setAiCollapsed: (collapsed: boolean) => void
  setAiMode: (mode: AiMode) => void
  resetLayout: () => void
}

export const useLayoutStore = create<LayoutState>()(persist((set) => ({
  classicNav: false,
  toggleNavigation: () => set(state => ({ classicNav: !state.classicNav })),
  sidebarWidth: 268,
  aiWidth: 420,
  aiCollapsed: true,
  aiMode: 'copilot',
  setSidebarWidth: (width) => set({ sidebarWidth: clamp(width, SIDEBAR_MIN, SIDEBAR_MAX) }),
  setAiWidth: (width) => set({ aiWidth: clamp(width, AI_MIN, AI_MAX) }),
  toggleAi: () => set((state) => ({ aiCollapsed: !state.aiCollapsed })),
  setAiCollapsed: (collapsed) => set({ aiCollapsed: collapsed }),
  setAiMode: (mode) => set({ aiMode: mode }),
  resetLayout: () => set({ sidebarWidth: 268, aiWidth: 420, aiCollapsed: true })
}), {
  name: 'ops.layout.v1',
  partialize: (state) => ({ classicNav: state.classicNav, sidebarWidth: state.sidebarWidth, aiWidth: state.aiWidth, aiCollapsed: state.aiCollapsed }),
  merge: (persisted, current) => {
    const saved = persisted && typeof persisted === 'object' ? persisted as Partial<LayoutState> : {}
    return { ...current, classicNav: saved.classicNav === true,
      sidebarWidth: Number.isFinite(saved.sidebarWidth) ? clamp(saved.sidebarWidth!, SIDEBAR_MIN, SIDEBAR_MAX) : 268,
      aiWidth: Number.isFinite(saved.aiWidth) ? clamp(saved.aiWidth!, AI_MIN, AI_MAX) : 420,
      aiCollapsed: typeof saved.aiCollapsed === 'boolean' ? saved.aiCollapsed : true }
  }
}))
