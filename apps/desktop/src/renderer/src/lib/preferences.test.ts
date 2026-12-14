import { it, expect } from 'vitest'
import { parsePreferences } from './preferences'
const data = { theme:'system', accent:'blue', terminalTheme:'black', editorFontSize:12, editorWrap:false,
  aiWidth:420, aiCollapsed:true, sidebarWidth:268, warn:null }
const file = { format:'opswharf.preferences', version:2, data }
it('备份保留关闭阈值，迁移旧版并丢弃额外字段', () => {
  expect(parsePreferences(JSON.stringify(file))).toEqual(data)
  expect(parsePreferences(JSON.stringify({...file, version:1, data:{...data, password:'fake'}}))).toEqual({...data, warn:80})
})
it('拒绝损坏、越界和未来版本', () => {
  for (const item of [null, {...file, version:3}, {...file,data:{...data,aiWidth:890}}]) {
    expect(() => parsePreferences(JSON.stringify(item))).toThrow()
  }
})
