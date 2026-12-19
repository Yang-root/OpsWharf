import { create } from 'zustand'
import { persist } from 'zustand/middleware'

export type AiMode = 'copilot' | 'agent'

export const SIDEBAR_MIN = 200
export const SIDEBAR_MAX = 360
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
  /** 工作台连接面板被手动收起（再次点击工作台图标恢复） */
  explorerHidden: boolean
  aiMode: AiMode
  setSidebarWidth: (width: number) => void
  setAiWidth: (width: number) => void
  toggleAi: () => void
  setAiCollapsed: (collapsed: boolean) => void
  setExplorerHidden: (hidden: boolean) => void
  setAiMode: (mode: AiMode) => void
  resetLayout: () => void
}

export const useLayoutStore = create<LayoutState>()(persist((set) => ({
  classicNav: false,
  toggleNavigation: () => set(state => ({ classicNav: !state.classicNav })),
  sidebarWidth: 268,
  aiWidth: 420,
  aiCollapsed: true,
  explorerHidden: false,
  aiMode: 'copilot',
  setSidebarWidth: (width) => set({ sidebarWidth: clamp(width, SIDEBAR_MIN, SIDEBAR_MAX) }),
  setAiWidth: (width) => set({ aiWidth: clamp(width, AI_MIN, AI_MAX) }),
  toggleAi: () => set((state) => ({ aiCollapsed: !state.aiCollapsed })),
  setAiCollapsed: (collapsed) => set({ aiCollapsed: collapsed }),
  setExplorerHidden: (hidden) => set({ explorerHidden: hidden }),
  setAiMode: (mode) => set({ aiMode: mode }),
  resetLayout: () => set({ sidebarWidth: 268, aiWidth: 420, aiCollapsed: true, explorerHidden: false })
}), {
  name: 'ops.layout.v1',
  partialize: (state) => ({ classicNav: state.classicNav, sidebarWidth: state.sidebarWidth, aiWidth: state.aiWidth, aiCollapsed: state.aiCollapsed, explorerHidden: state.explorerHidden }),
  merge: (persisted, current) => {
    const saved = persisted && typeof persisted === 'object' ? persisted as Partial<LayoutState> : {}
    return { ...current, classicNav: saved.classicNav === true,
      sidebarWidth: Number.isFinite(saved.sidebarWidth) ? clamp(saved.sidebarWidth!, SIDEBAR_MIN, SIDEBAR_MAX) : 268,
      aiWidth: Number.isFinite(saved.aiWidth) ? clamp(saved.aiWidth!, AI_MIN, AI_MAX) : 420,
      aiCollapsed: typeof saved.aiCollapsed === 'boolean' ? saved.aiCollapsed : true,
      explorerHidden: saved.explorerHidden === true }
  }
}))
