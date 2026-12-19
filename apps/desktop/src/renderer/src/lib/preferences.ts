import type { Accent, TerminalTheme, ThemePreference } from '../stores/settings.store'
import type { ContextWarnThreshold } from './context-warn'

export interface Preferences {
  theme: ThemePreference
  accent: Accent
  terminalTheme: TerminalTheme
  editorFontSize: number
  editorWrap: boolean
  aiCollapsed: boolean
  aiWidth: number
  sidebarWidth: number
  warn: ContextWarnThreshold | null
}

export function parsePreferences(text: string): Preferences {
  const file = JSON.parse(text)
  if (file?.format !== 'opswharf.preferences' || ![1, 2].includes(file.version)) {
    throw new Error('无法识别备份格式或版本')
  }
  const { theme, accent, terminalTheme, editorFontSize, editorWrap, aiCollapsed, aiWidth, sidebarWidth } = file.data ?? {}
  const warn = file.version === 1 ? 80 : file.data?.warn
  const range = (value: number, min: number, max: number) => Number.isInteger(value) && value >= min && value <= max
  if (!['light', 'dark', 'system'].includes(theme) || !['indigo','blue','teal','emerald','violet','rose','orange'].includes(accent) ||
    !['black','follow'].includes(terminalTheme) || typeof editorWrap !== 'boolean' ||
    typeof aiCollapsed !== 'boolean' || !range(editorFontSize, 12, 15) || !range(aiWidth,320,760) ||
    !range(sidebarWidth,200,360) || ![70,80,90,null].includes(warn)) throw new Error('备份数据缺失或无效，设置未更改')
  return { theme, accent, terminalTheme, editorFontSize, editorWrap, aiCollapsed, aiWidth, sidebarWidth, warn }
}
