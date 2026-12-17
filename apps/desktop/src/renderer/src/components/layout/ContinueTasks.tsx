import { useEffect, useState } from 'react'
import { ChevronRight, RefreshCw } from 'lucide-react'
import { useUiStore } from '../../stores/ui.store'
import type { RunbookRunSummary, WorkflowRun } from '@shared/api'

const status = {
  'needs-review': '待核对', waiting: '待关联部署', running: '执行中',
  failed: '失败', interrupted: '已中断', succeeded: '已完成', cancelled: '已取消'
}

function pendingTasks(manuals: RunbookRunSummary[], flows: WorkflowRun[]) {
  return [
    ...manuals.filter(r => r.status === 'needs-review' || r.status === 'running').map(r => ({
      section: 'manual' as const, id: r.id, title: r.runbookName, target: r.connectionName,
      state: r.status, at: r.startedAt
    })),
    ...flows.filter(r => !['succeeded','cancelled'].includes(r.status)).map(r => ({
      section: 'workflow' as const, id: r.id,
      title: r.mode === 'release' ? '发布核验 · ' + r.project : '只读检查',
      target: r.targets.map(t => t.name).join(' / '), state: r.status, at: r.updatedAt
    }))
  ].sort((a,b) => b.at.localeCompare(a.at))
}

export function ContinueTasks({ onOpen, hideEmpty }: { onOpen?: () => void; hideEmpty?: boolean }) {
  const [reload, refresh] = useState(0)
  const [items, setItems] = useState<ReturnType<typeof pendingTasks>>()
  const [error, setError] = useState(false)
  const navigate = useUiStore(s => s.navigate)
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
  }, [reload])
  if (hideEmpty && !error && !items?.length) return null
  return <section className="mt-3 border-t border-line pt-2 text-[12px]" aria-label="继续任务">
    <div className="flex items-center justify-between gap-2 px-2">
      <h2 className="font-semibold">继续任务{items?.length ? ' · ' + items.length : ''}</h2>
      <button className="icon-btn h-7 w-7" aria-label="刷新待处理任务" onClick={() => refresh(n => n + 1)}>
        <RefreshCw size={13}/>
      </button>
    </div>
    {error && <p className="px-2 py-1 text-warn">任务记录读取不完整，请刷新。</p>}
    {!items ? <p className="p-2 text-muted">正在读取任务…</p> :
      !error && !items.length && <p className="p-2 text-muted">暂无待处理的手册或编排任务</p>}
    <div className={hideEmpty ? "max-h-52 overflow-y-auto" : undefined}>
      {items?.map(row => <button key={row.section + row.id} data-continue={row.id}
        className="flex w-full items-center gap-2 rounded-lg p-2 text-left hover:bg-panel-soft focus-visible:bg-brand-soft"
        onClick={() => { navigate({view:'runbooks',section:row.section,id:row.id}); onOpen?.() }}>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{row.title}</span>
          <span className="mt-0.5 block truncate text-muted">{row.target} · {row.id.slice(0,8)}</span>
        </span>
        <span className={row.state === 'failed' ? 'text-danger' : row.state === 'running' ? 'text-brand' : 'text-warn'}>{status[row.state]}</span><ChevronRight size={13} className="text-muted"/>
      </button>)}
    </div>
  </section>
}
