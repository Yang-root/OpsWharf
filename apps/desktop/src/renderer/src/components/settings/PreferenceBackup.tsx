import { HardDrive } from 'lucide-react'
import { useState } from 'react'
import { confirmAction } from '../../lib/feedback'
import { readContextWarnThreshold, CONTEXT_WARN_KEY } from '../../lib/context-warn'
import { parsePreferences, type Preferences } from '../../lib/preferences'
import { useLayoutStore } from '../../stores/layout.store'
import { useSettingsStore } from '../../stores/settings.store'

export function snapshot(): Preferences {
  const { theme, accent, terminalTheme, editorFontSize, editorWrap } = useSettingsStore.getState()
  const { aiWidth, sidebarWidth, aiCollapsed } = useLayoutStore.getState()
  return { theme, accent, terminalTheme, editorFontSize, editorWrap, aiWidth: Math.round(aiWidth),
    sidebarWidth: Math.round(sidebarWidth), aiCollapsed, warn: readContextWarnThreshold() }
}

export function apply(p: Preferences) {
  const { sidebarWidth, aiWidth, aiCollapsed, warn, ...rest } = p
  localStorage.setItem(CONTEXT_WARN_KEY, warn === null ? 'off' : String(warn))
  useSettingsStore.setState(rest)
  useLayoutStore.setState({ sidebarWidth, aiWidth, aiCollapsed })
  window.dispatchEvent(new Event('preferences-restored'))
}

export function PreferenceBackup() {
  const [message, set] = useState('')
  const [previous, remember] = useState<Preferences>()
  function save() {
    const content = JSON.stringify({ format: 'opswharf.preferences', version: 2, data: snapshot() }, null, 2)
    const link = document.createElement('a')
    link.href = URL.createObjectURL(new Blob([content], { type: 'application/json' }))
    link.download = 'OpsWharf-preferences.json'
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 30000)
  }
  async function restore(file: File) {
    try {
      if (file.size > 16384) throw new Error('偏好文件超过 16 KB')
      const next = parsePreferences(await file.text())
      if (!await confirmAction({ title: '恢复偏好设置', message: '将替换外观、编辑器、侧栏宽度和 AI 用量提醒。连接和凭据保持不变。' })) return
      remember(snapshot())
      apply(next)
      set('已恢复偏好设置')
    } catch (e) { set(e instanceof SyntaxError ? 'JSON 文件损坏' : e instanceof Error ? e.message : '导入失败') }
  }
  return (
    <section className="rounded-3xl border border-line bg-panel p-2 text-[12px] shadow-[var(--app-shadow-card)]">
      <div className="flex items-start gap-3 px-4 pb-2.5 pt-3.5">
        <span className="brand-tile h-9 w-9 rounded-xl">
          <HardDrive size={15} />
        </span>
        <div className="min-w-0 pt-0.5">
          <h2 className="text-section-title text-ink">偏好备份与迁移</h2>
          <p className="mt-0.5 leading-4 text-muted">
            包含外观、布局、编辑器和 AI 用量提醒。连接请从连接栏单独导出，换机后需重新输入密码和 API Key。
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 px-4 pb-3">
        <button type="button" className="btn btn-secondary" onClick={save}>导出偏好</button>
        <label className="btn btn-secondary relative cursor-pointer">
          恢复偏好
          <input type="file" className="absolute inset-0 w-full cursor-pointer opacity-0" accept=".json" onChange={e => {
            const file = e.target.files?.[0]
            e.target.value = ''
            if (file) void restore(file)
          }} />
        </label>
        {previous && <button type="button" className="btn btn-ghost" onClick={() => { apply(previous); remember(undefined); set('已撤销恢复') }}>撤销恢复</button>}
        <span role="status" className="text-muted">{message}</span>
      </div>
    </section>
  )
}
