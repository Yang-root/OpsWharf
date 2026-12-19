import { useEffect, useState } from 'react'
import { create } from 'zustand'
import { persist } from 'zustand/middleware'

export type ThemePreference = 'light' | 'dark' | 'system'
export type ResolvedTheme = 'light' | 'dark'
export type Accent = 'indigo' | 'violet' | 'blue' | 'teal' | 'emerald' | 'rose' | 'orange'
export type TerminalTheme = 'black' | 'follow'

export const ACCENT_OPTIONS: { id: Accent; label: string; color: string }[] = [
  { id: 'blue', label: '默认色', color: '#2f7bf6' },
  { id: 'indigo', label: '靛蓝', color: '#4f46e5' },
  { id: 'violet', label: '紫罗兰', color: '#7c3aed' },
  { id: 'teal', label: '青碧', color: '#0f9d8f' },
  { id: 'emerald', label: '翠绿', color: '#0d9f6e' },
  { id: 'rose', label: '玫瑰', color: '#e63b5c' },
  { id: 'orange', label: '暖橙', color: '#f4761b' }
]

export const TERMINAL_THEME_OPTIONS: { id: TerminalTheme; label: string }[] = [
  { id: 'black', label: '经典黑' },
  { id: 'follow', label: '跟随应用' }
]

interface SettingsState {
  theme: ThemePreference
  accent: Accent
  terminalTheme: TerminalTheme
  editorFontSize: number
  editorWrap: boolean
  setTheme: (theme: ThemePreference) => void
  toggleTheme: (resolved: ResolvedTheme) => void
  setAccent: (accent: Accent) => void
  setTerminalTheme: (theme: TerminalTheme) => void
  setEditorFontSize: (size: number) => void
  setEditorWrap: (wrap: boolean) => void
}

function clampFontSize(size: number): number {
  return Math.min(15, Math.max(12, Math.round(size)))
}

export const useSettingsStore = create<SettingsState>()(
  persist(
    (set) => ({
      theme: 'light',
      accent: 'indigo',
      terminalTheme: 'black',
      editorFontSize: 12,
      editorWrap: false,
      setTheme: (theme) => set({ theme }),
      toggleTheme: (resolved) => set({ theme: resolved === 'dark' ? 'light' : 'dark' }),
      setAccent: (accent) => set({ accent }),
      setTerminalTheme: (terminalTheme) => set({ terminalTheme }),
      setEditorFontSize: (size) => set({ editorFontSize: clampFontSize(size) }),
      setEditorWrap: (wrap) => set({ editorWrap: wrap })
    }),
    { name: 'ops.appearance.v1', version: 2, migrate: (state) => ({ ...(state && typeof state === 'object' ? state : {}), editorFontSize: 12 }) }
  )
)

export function resolveTheme(theme: ThemePreference): ResolvedTheme {
  if (theme !== 'system') return theme
  if (typeof window === 'undefined') return 'light'
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

function pushTitleBarTheme(resolved: ResolvedTheme): void {
  // 同步窗口抬头（Windows 原生窗口按钮浮层）配色；非 Electron 环境（测试/预览）安全跳过
  try {
    window.api?.app?.setTitleBarTheme?.({ theme: resolved })
  } catch {
    /* ignore */
  }
}

/** 显式同步原生窗口按钮浮层配色：主题扩散动画中由 `applyThemeWithTransition` 在波抵达右上角时调用。 */
export function syncTitleBarTheme(resolved: ResolvedTheme): void {
  pushTitleBarTheme(resolved)
}

export function applyAppearance(theme: ThemePreference, accent: Accent): ResolvedTheme {
  const resolved = resolveTheme(theme)
  const root = document.documentElement
  root.dataset.theme = resolved
  root.dataset.accent = accent
  // 扩散切换动画进行中时先不推给主进程：原生按钮浮层不参与 View Transition，立即切换会让右上角先于扩散波变色
  const transitioning = root.classList.contains('theme-transitioning')
  if (!transitioning) pushTitleBarTheme(resolved)
  return resolved
}

export function useResolvedTheme(): ResolvedTheme {
  const theme = useSettingsStore((s) => s.theme)
  const [systemDark, setSystemDark] = useState(
    () => typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches
  )

  useEffect(() => {
    if (theme !== 'system') return
    const query = window.matchMedia('(prefers-color-scheme: dark)')
    const update = (): void => setSystemDark(query.matches)
    update()
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [theme])

  return theme === 'system' ? (systemDark ? 'dark' : 'light') : theme
}
