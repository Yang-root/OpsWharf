import { useEffect, useState } from 'react'
import { Activity, ClipboardList, GitFork, Loader2, RefreshCw, ScrollText } from 'lucide-react'
import type { InsightState } from '@shared/insights'
import { useConnectionStore } from '../../stores/connection.store'
import { ChecklistPanel } from './ChecklistPanel'
import { DependencyPanel } from './DependencyPanel'
import { useUiStore } from '../../stores/ui.store'
import { LogsPanel } from './LogsPanel'

const sections = [
  { key: 'logs', name: '日志分析', icon: ScrollText },
  { key: 'checks', name: '标准巡检', icon: ClipboardList },
  { key: 'links', name: '资源依赖', icon: GitFork }
] as const

export function InsightsView() {
  const destination = useUiStore(s => s.destination)
  const connections = useConnectionStore((state) => state.items)
  const [localSection, setSection] = useState<'logs' | 'checks'>('logs')
  const section = destination?.section === 'links' ? 'links' : localSection
  function switchSection(key: typeof sections[number]['key']) {
    setError('')
    if (key === 'links') {
      useUiStore.getState().navigate({ view:'insights', section:key })
    } else {
      setSection(key)
      useUiStore.getState().setView('insights')
    }
  }
  const [data, setData] = useState<InsightState>({ checklists: [], links: [], reports: [] })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function perform(action?: () => Promise<void>, refresh = true) {
    setBusy(true)
    setError('')
    try {
      await action?.()
      if (refresh) setData(await window.api.insights.state())
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败，请稍后重试')
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => { void perform() }, [])
  const props = { data, connections, perform }
  return (
    <div className="mx-auto max-w-[1180px] space-y-3 p-4 text-[12px] leading-relaxed">
      <header className="flex flex-wrap items-center gap-2">
        <Activity size={16} className="text-brand" />
        <h1 className="text-[14px] font-semibold">诊断工作台</h1>
        <span className="text-muted">只读取证 · 本地规则分析</span>
        <button className="btn btn-secondary ml-auto" disabled={busy} onClick={() => void perform()}>
          {busy ? <Loader2 className="animate-spin" size={14} /> : <RefreshCw size={14} />}
          {busy ? '处理中' : '刷新记录'}
        </button>
      </header>
      <nav className="flex flex-wrap gap-1 border-b border-line pb-2" aria-label="诊断功能">
        {sections.map(({ key, name, icon: Icon }) => (
          <button key={key} className={section === key ? 'btn bg-brand-soft text-brand' : 'btn btn-ghost'}
            disabled={busy} aria-pressed={section === key} onClick={() => switchSection(key)}>
            <Icon size={14} />{name}
          </button>
        ))}
      </nav>
      {error && <div role="alert" className="rounded-lg bg-danger/10 px-3 py-2 break-words text-danger">{error}</div>}
      <fieldset className="min-w-0" disabled={busy} aria-busy={busy}>
        <div hidden={section !== 'logs'}><LogsPanel {...props} /></div>
        <div hidden={section !== 'checks'}><ChecklistPanel {...props} /></div>
        <div hidden={section !== 'links'}><DependencyPanel {...props} /></div>
      </fieldset>
    </div>
  )
}
