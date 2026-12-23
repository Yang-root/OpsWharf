export interface Preferences {
  theme: 'light'|'dark'|'system'
  accent:'indigo'|'blue'|'teal'|'emerald'|'violet'|'rose'|'orange'
  terminalTheme:'black'|'follow'
  editorFontSize: number
  editorWrap: boolean
  aiCollapsed: boolean
  aiWidth: number
  sidebarWidth: number
  warn: 70|80|90 | null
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

export const defaultPreferences:Preferences = {
  theme:'light',accent:'indigo',terminalTheme:'black',editorFontSize:12,editorWrap:false,
  aiCollapsed:true,aiWidth:420,sidebarWidth:268,warn:80
}
export const preferenceFile = (data:Preferences) => JSON.stringify({format:'opswharf.preferences',version:2,data},null,2)
export interface PreferenceRequest {
  id:string
  expiresAt:number
  change?:{before:Preferences;after:Preferences}
}
