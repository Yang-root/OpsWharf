import { TaskHistoryButton } from './TaskHistory'
import { useEffect, useState } from 'react'
import { ChevronRight, RefreshCw } from 'lucide-react'
import { useUiStore } from '../../stores/ui.store'
import type { RunbookRunSummary, WorkflowRun } from '@shared/api'
import { recordProgress, taskLabels as status } from '@shared/task-progress'

function pendingTasks(manuals: RunbookRunSummary[], flows: WorkflowRun[]) {
  return [
    ...manuals.filter(r => r.status === 'needs-review' || r.status === 'running').map(r => ({
      section: 'manual' as const, id: r.id, title: r.runbookName, target: r.connectionName,
      state: r.status, progress: recordProgress(r), at: r.startedAt
    })),
    ...flows.filter(r => !['succeeded','cancelled'].includes(r.status)).map(r => ({
      section: 'workflow' as const, id: r.id,
      title: r.mode === 'release' ? '发布核验 · ' + r.project : '只读检查',
      target: r.targets.map(t => t.name).join(' / '), state: r.status, progress: recordProgress(r), at: r.updatedAt
    }))
  ].sort((a,b) => b.at.localeCompare(a.at))
}

export function ContinueTasks({ onOpen, hideEmpty }: { onOpen?: () => void; hideEmpty?: boolean }) {
  const [reload, refresh] = useState(0)
  const [items, setItems] = useState<ReturnType<typeof pendingTasks>>()
  const [error, setError] = useState(false)
  const navigate = useUiStore(s => s.navigate)
  const view = useUiStore(s => s.view)
  useEffect(() => {
    let active = true
    setError(false)
    setItems(undefined)
    void Promise.allSettled([window.api.runbooks.runs(1), window.api.workflow.list()]).then(([a,b]) => {
      if (!active) return
      setError(a.status === 'rejected' || b.status === 'rejected')
      setItems(pendingTasks(a.status === 'fulfilled' ? a.value : [], b.status === 'fulfilled' ? b.value : []))
    })
    return () => { active = false }
  }, [reload, view])
  if (hideEmpty && !error && !items?.length) return null
  return <section className="mt-1 rounded-2xl bg-panel-soft/60 p-2 text-[12px]" aria-label="继续任务">
    <div className="flex items-center justify-between gap-2 px-1.5">
      <h2 className="text-[11px] font-medium tracking-[0.02em] text-muted">继续任务{items?.length ? ' · ' + items.length : ''}</h2>
      <TaskHistoryButton compact={!hideEmpty} />
      <button className="icon-btn h-7 w-7" aria-label="刷新待处理任务" onClick={() => refresh(n => n + 1)}>
        <RefreshCw size={13}/>
      </button>
    </div>
    {error && <p className="px-2 py-1 text-warn">任务记录读取不完整，请刷新。</p>}
    {!items ? <p className="p-2 text-muted">正在读取任务…</p> :
      !error && !items.length && <p className="p-2 text-muted">暂无待处理的手册或编排任务</p>}
    <div className={hideEmpty ? "max-h-52 overflow-y-auto" : "max-h-44 overflow-y-auto"}>
      {items?.map(row => <button key={row.section + row.id} data-continue={row.id} title={[row.title, row.target, row.id].join(" · ")}
        className="flex w-full items-center gap-2 rounded-xl p-2 text-left transition-colors hover:bg-panel focus-visible:bg-brand-soft"
        onClick={() => { navigate({view:'runbooks',section:row.section,id:row.id}); onOpen?.() }}>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{row.title}</span>
          <span className="mt-0.5 block truncate text-muted">{row.target} · {row.id.slice(0,8)}{row.progress.total !== null && ` · 已处理 ${row.progress.processed}/${row.progress.total}`}</span>
        </span>
        <span className={row.state === 'failed' ? 'text-danger' : row.state === 'running' ? 'text-brand' : 'text-warn'}>{status[row.state]}</span><ChevronRight size={13} className="text-muted"/>
      </button>)}
    </div>
  </section>
}
