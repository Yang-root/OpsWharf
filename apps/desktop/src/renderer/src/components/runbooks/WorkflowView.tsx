import { ExecutionRecord, executionRecord } from './ExecutionRecord'
import { useEffect, useState } from 'react'
import { ArrowLeft, Copy, RefreshCw } from 'lucide-react'
import type { WorkflowInput, WorkflowRun, WorkflowStep, DeploySummary } from '@shared/api'
import { useConnectionStore } from '../../stores/connection.store'
import { notify } from '../../lib/feedback'

const kinds = { host: '主机资源', database: '数据库诊断', deployment: '核对部署', containers: '容器健康', report: '汇总报告' }
const states = { pending: '未开始', running: '执行中', waiting: '等待核对', succeeded: '已完成',
  failed: '失败', cancelled: '已停止', interrupted: '已中断' }
const time = (value?: string) => value ? new Date(value).toLocaleString() : ''
const title = (r: WorkflowRun) => (r.mode === 'release' ? '发布核验' : '只读检查') + ' · ' +
  r.targets.map(t => t.name).join(' / ') + (r.project ? ' · ' + r.project : '')
const color = (status: WorkflowStep['status']) => status === 'failed' ? 'text-danger' :
  status === 'succeeded' ? 'text-success' : status === 'running' ? 'text-brand' :
  status === 'waiting' || status === 'interrupted' ? 'text-warn' : 'text-muted'
function duration(s: WorkflowStep) {
  if (!s.startedAt || !s.finishedAt) return ''
  const ms = Date.parse(s.finishedAt) - Date.parse(s.startedAt)
  return ' · ' + (ms < 1000 ? ms + ' ms' : (ms / 1000).toFixed(1) + ' 秒')
}
async function copyReport(run: WorkflowRun) {
  const lines = [title(run), executionRecord(run).approval, '任务 ' + run.id + ' · ' + states[run.status], time(run.createdAt) + ' 至 ' + time(run.updatedAt),
    ...run.steps.map((s, i) => [
      (i + 1) + '. ' + kinds[s.kind] + ' · ' + states[s.status] + duration(s),
      time(s.startedAt), s.summary, s.deployId ? '部署记录 ' + s.deployId : ''
    ].filter(Boolean).join('  '))]
  try { await navigator.clipboard.writeText(lines.join('\n')); notify('已复制任务报告') }
  catch { notify('复制失败，请检查剪贴板权限', 'error') }
}

function DeploymentGate({ run, busy, submit }: { run: WorkflowRun; busy: boolean; submit: (id: string) => void }) {
  const [items, setItems] = useState<DeploySummary[]>([])
  const [chosen, choose] = useState('')
  const [reload, refresh] = useState(0)
  const [error, setError] = useState(false)
  useEffect(() => {
    let alive = true
    const since = Date.parse(run.steps.find(s => s.kind === 'deployment')?.startedAt ?? '')
    choose('')
    setItems([])
    setError(false)
    void window.api.deploy.list({ connectionId: run.sshId, project: run.project, limit: 100 }).then(rows => {
      if (alive) setItems(rows.filter(r => r.connectionId === run.sshId && r.project === run.project &&
        r.status === 'succeeded' && r.healthStatus !== 'failed' && Date.parse(r.startedAt ?? '') >= since && r.finishedAt))
    }).catch(() => { if (alive) setError(true) })
    return () => { alive = false }
  }, [run.id, run.sshId, run.project, reload])
  return <div className="mt-3 flex flex-wrap items-center gap-2">
    <select aria-label="部署记录" className="field min-w-0 flex-1" value={chosen} onChange={e => choose(e.target.value)}>
      <option value="">{error ? '读取部署历史失败' : items.length ? '选择部署记录' : '暂无符合条件的部署记录'}</option>
      {items.map(r => <option key={r.id} value={r.id}>v{r.version} · {time(r.finishedAt ?? undefined)} · {r.id.slice(0, 8)}</option>)}
    </select>
    <button className="btn" onClick={() => refresh(n => n + 1)}><RefreshCw size={12} />刷新记录</button>
    <button className="btn btn-primary" disabled={busy || !chosen} onClick={() => submit(chosen)}>关联并验证</button>
  </div>
}

export function WorkflowView({ back, destination }: { back: () => void; destination: { id?: string } }) {
  const connections = useConnectionStore(s => s.items)
  const [mode, setMode] = useState<WorkflowInput['mode']>('check')
  const [sshId, ssh] = useState('')
  const [dbId, db] = useState('')
  const [project, setProject] = useState('')
  const [runs, setRuns] = useState<WorkflowRun[]>([])
  const [selected, select] = useState(destination.id ?? '')
  const [loaded, setLoaded] = useState(false)
  useEffect(() => { select(destination.id ?? '') }, [destination])
  const [busy, mark] = useState(false)
  const [error, fail] = useState('')
  const [offline, setOffline] = useState(false)
  const run = selected ? runs.find(r => r.id === selected) : runs[0]
  const next = run?.steps.find(s => s.status !== 'succeeded')
  useEffect(() => {
    let alive = true
    void useConnectionStore.getState().load()
    async function load() {
      try {
        const rows = await window.api.workflow.list()
        if (alive) { setRuns(rows); setLoaded(true); setOffline(false) }
      } catch { if (alive) setOffline(true) }
    }
    void load()
    const timer = setInterval(() => void load(), 2000)
    return () => { alive = false; clearInterval(timer) }
  }, [])
  async function act(action: () => Promise<WorkflowRun>) {
    mark(true)
    fail('')
    try {
      const updated = await action()
      select(updated.id)
      setRuns(old => [updated, ...old.filter(r => r.id !== updated.id)])
    } catch (err) { fail(err instanceof Error ? err.message : '操作失败，请核对任务历史') }
    finally { mark(false) }
  }
  const launch = () => act(() => window.api.workflow.start({ mode, sshId, dbId: dbId || undefined, project: project.trim() || undefined }))
  return <div className="mx-auto h-full max-w-[1180px] overflow-auto p-5 text-[12px]">
    <header className="mb-4 flex items-center gap-3">
      <button className="btn" onClick={back}><ArrowLeft size={14}/>处理手册</button>
      <h1 className="text-[17px] font-semibold">任务编排</h1>
      {loaded && selected && !run && <span role="alert">指定任务已不可用，请重新选择</span>}
      <span className="text-muted">逐步保存进度，发布审批仍在原部署入口完成。</span>
    </header>
    <section className="rounded-xl border border-line bg-panel p-4">
      <div className="grid grid-cols-2 items-end gap-3 xl:grid-cols-[1fr_1fr_1fr_1fr_auto]">
        <label>流程<select className="field mt-1" value={mode} onChange={e => setMode(e.target.value === 'release' ? 'release' : 'check')}>
          <option value="check">只读检查</option><option value="release">发布核验</option>
        </select></label>
        <label>SSH 主机<select className="field mt-1" value={sshId} onChange={e => ssh(e.target.value)}>
          <option value="">选择连接</option>
          {connections.filter(c => c.type === 'ssh').map(c => <option key={c.id} value={c.id}>{c.name} · {c.host}</option>)}
        </select></label>
        <label>数据库<select className="field mt-1" value={dbId} onChange={e => db(e.target.value)}>
          <option value="">不检查数据库</option>
          {connections.filter(c => ['mysql', 'postgres'].includes(c.type)).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select></label>
        <label>Compose 项目<input className="field mt-1" value={project} onChange={e => setProject(e.target.value)}
          placeholder={mode === 'release' ? '填写项目名' : '留空跳过容器检查'} /></label>
        <button className="btn btn-primary" disabled={busy || !sshId || (mode === 'release' && !project.trim())} onClick={launch}>开始任务</button>
      </div>
      <p className="mt-3 text-muted">{['主机资源', dbId && '数据库诊断', mode === 'release' && '核对部署',
        (project.trim() || mode === 'release') && '容器健康', '汇总报告'].filter(Boolean).join('  →  ')}</p>
    </section>
    {(error || offline) && <p role="alert" className="mt-3 text-danger">{offline ? '无法读取任务记录，请检查本地存储。' : error}</p>}
    <div className="mt-4 grid grid-cols-[minmax(180px,26%)_minmax(0,1fr)] items-start gap-4">
      <aside className="max-h-[60vh] overflow-auto rounded-xl border border-line bg-panel p-2">
        <h2 className="p-2 font-medium">任务历史 · {runs.length}</h2>
        {runs.map(r => <button key={r.id} disabled={busy} onClick={() => { select(r.id); fail('') }}
          className={`mb-1 block w-full rounded-lg p-2 text-left ${r.id === run?.id ? 'bg-brand-soft' : 'hover:bg-panel-soft'}`}>
          <p className="truncate" title={title(r)}>{title(r)}</p>
          <span className={color(r.status)}>{states[r.status]}</span> <span className="text-muted">{time(r.createdAt)}</span>
        </button>)}
      </aside>
      {run ? <section className="rounded-xl border border-line bg-panel p-4">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="font-semibold">{title(run)}</h2><span className={color(run.status)}>{states[run.status]}</span>
          <button className="btn ml-auto" onClick={() => void copyReport(run)}><Copy size={12}/>复制报告</button>
        </div>
        <p className="mb-3 text-muted">{run.source === 'agent' ? 'Agent 发起' : '工作台发起'}</p>
        <ExecutionRecord run={run} />
        {run.steps.map((s, i) => <div key={s.kind} className="border-t border-line py-3">
          <div className="flex flex-wrap items-center gap-3">
            <strong>{i + 1}. {kinds[s.kind]}</strong><span className={color(s.status)}>{states[s.status]}</span>
            <span className="ml-auto text-muted">{s.attempts > 0 && s.kind !== 'report' && '第 ' + s.attempts + ' 次 · '}{time(s.startedAt)}{duration(s)}</span>
          </div>
          {s.summary && <p className="mt-1 break-words leading-5 text-muted">{s.summary} {s.deployId}</p>}
          {s.receipt && <p className="text-muted">部署 v{s.receipt.version} · 完成于 {time(s.receipt.finishedAt)}</p>}
          {s.status === 'waiting' && <DeploymentGate key={run.id} run={run} busy={busy}
            submit={id => void act(() => window.api.workflow.reconcile(run.id, id))} />}
        </div>)}
        {next && run.status !== 'cancelled' && <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
          {['failed', 'interrupted'].includes(run.status) && (next.attempts < 3 ?
            <button className="btn btn-primary" disabled={busy} onClick={() => void act(() => window.api.workflow.resume(run.id))}>
              {run.status === 'failed' ? '重试当前步骤' : '从中断处继续'}（剩余 {3 - next.attempts} 次）</button> :
            <span className="text-danger">尝试次数已用完，请人工接管。</span>)}
          <button className="btn btn-secondary" disabled={busy} onClick={() => void act(() => window.api.workflow.cancel(run.id))}>停止后续步骤</button>
          <span className="text-muted">不会撤回已发出的请求。</span>
        </div>}
      </section> : <p className="p-6 text-muted">选择连接并开始任务后，可在这里查看每一步的结果。</p>}
    </div>
  </div>
}
