import { useEffect, useState } from 'react'
import { ClipboardCheck, Download, FolderOpen, Loader2, RefreshCw, ShieldCheck, Wrench } from 'lucide-react'
import type {
  FindingState, MaintenanceLease, MaintenanceLeaseRequest, MaintenanceReport,
  MaintenanceRequest, MaintenanceResult, MaintenanceState
} from '@shared/maintenance'
import { useConnectionStore } from '../../stores/connection.store'
import { GROUPS, TASKS, type Task } from './catalog'

const BADGE: Record<FindingState, [string, string]> = {
  pass: ['通过', 'bg-success/10 text-success'],
  unknown: ['未知', 'bg-panel-soft text-muted'],
  review: ['待核对', 'bg-warn/10 text-warn'],
  failed: ['失败', 'bg-danger/10 text-danger'],
  info: ['记录', 'bg-info/10 text-info']
}
const button = 'btn btn-secondary h-7 px-2 text-[12px]'
const format = (value: string) => new Date(value).toLocaleString()
function unwrap<T>(result: MaintenanceResult<T>): T {
  if (!result.ok) throw new Error(result.error)
  return result.data
}

export function MaintenanceView() {
  const connections = useConnectionStore(s => s.items)
  const [task, setTask] = useState<Task>('database')
  const [connectionId, setConnectionId] = useState('')
  const [exceptions, setExceptions] = useState('')
  const [days, setDays] = useState(3)
  const [records, setRecords] = useState<MaintenanceState>({ reports: [], leases: [] })
  const [selected, setSelected] = useState('')
  const [busy, setBusy] = useState(true)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const needsConnection = task === 'database' || task === 'connectivity'
  const eligible = connections.filter(c => ['mysql', 'postgres', 'redis'].includes(c.type) ||
    (task === 'connectivity' && c.type === 'mongodb'))
  const connection = eligible.find(item => item.id === connectionId)
  const entry = TASKS[task]
  const history = records.reports.filter(r => r.kind === task || (task === 'provision' && r.kind === 'verify'))
  const active = history.find(r => r.id === selected) ?? history[0]

  useEffect(() => {
    let cancelled = false
    setBusy(true)
    setNotice('')
    setError('')
    window.api.maintenance.state().then(unwrap).then(value => {
      if (!cancelled) setRecords(value)
    }).catch(() => {
      if (!cancelled) setError('记录读取失败，请检查本地数据并刷新')
    }).finally(() => {
      if (!cancelled) setBusy(false)
    })
    return () => { cancelled = true }
  }, [revision])

  async function submit(action: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await action()
    } catch (e) {
      setError(e instanceof Error ? e.message : '专项任务失败')
    } finally {
      setBusy(false)
    }
  }

  function run() {
    void submit(async () => {
      let request: MaintenanceRequest
      if (task === 'database' || task === 'connectivity') {
        if (!connection) throw new Error('请先选择目标连接')
        request = { kind: task, connectionId: connection.id, updatedAt: connection.updatedAt }
      } else if (task === 'drift') {
        request = { kind: task, exceptions: exceptions.split(/[,，]/).map(s => s.trim()).filter(Boolean) }
      } else if (task === 'provision') {
        request = { kind: task, days }
      } else {
        request = { kind: task }
      }
      const result = unwrap(await window.api.maintenance.run(request))
      if (!result) return
      setRecords(unwrap(await window.api.maintenance.state()))
      setSelected(result.id)
    })
  }

  function changeLease(lease: MaintenanceLease, action: MaintenanceLeaseRequest['action']) {
    void submit(async () => {
      const next = unwrap(await window.api.maintenance.lease({ id: lease.id, revision: lease.revision, action }))
      setRecords(next)
      if (next.reports[0]?.id !== records.reports[0]?.id) setSelected(next.reports[0]?.id ?? '')
    })
  }

  function exportReport(report: MaintenanceReport) {
    void submit(async () => {
      if (unwrap(await window.api.maintenance.export(report.id))) setNotice('已导出 JSON 记录')
    })
  }

  return (
    <div className="mx-auto max-w-[1240px] space-y-3 p-4 text-[12px] text-ink">
      <div className="flex flex-wrap items-center gap-2">
        <Wrench size={15} className="text-brand" />
        <h1 className="text-[14px] font-semibold">专项运维</h1>
        <span className="text-muted">本地保留最近 60 条记录</span>
        <button type="button" className={button + ' ml-auto'} disabled={busy} onClick={() => setRevision(revision + 1)}>
          <RefreshCw size={13} />刷新
        </button>
      </div>
      <div className="flex items-start gap-3">
        <nav aria-label="专项类型" className="w-[138px] shrink-0 space-y-4 rounded-2xl border border-line bg-panel shadow-[var(--app-shadow-card)] p-2">
          {GROUPS.map(group => (
            <div key={group.name} className="space-y-0.5">
              <h2 className="px-2 pb-1 pt-1 text-muted">{group.name}</h2>
              {group.items.map(id => {
                const { title, icon: Icon } = TASKS[id]
                return (
                  <button type="button" key={id} aria-current={task === id ? 'page' : undefined}
                    disabled={busy} onClick={() => {
                      setTask(id)
                      setNotice('')
                      setError('')
                      setSelected('')
                    }}
                    className={`flex w-full items-center gap-2 rounded-md px-2 py-2 text-left ${
                      task === id ? 'bg-brand-soft font-medium text-brand' : 'hover:bg-panel-soft'}`}>
                    <Icon size={14} />{title}
                  </button>
                )
              })}
            </div>
          ))}
        </nav>
        <div className="min-w-0 flex-1 space-y-3">
          <section className="space-y-3 rounded-2xl border border-line bg-panel shadow-[var(--app-shadow-card)] p-4">
            <h2 className="flex items-center gap-2 text-[13px] font-semibold">
              <entry.icon size={15} className="text-brand" />{entry.title}
            </h2>
            <p className="leading-5 text-muted">{entry.note}</p>
            {entry.example !== undefined && (
              <details className="rounded-md bg-panel-soft p-2">
                <summary className="cursor-pointer">查看 JSON 示例</summary>
                <pre className="mt-2 overflow-auto">{JSON.stringify(entry.example, null, 2)}</pre>
              </details>
            )}
            <div className="flex flex-wrap items-end gap-2">
              {needsConnection && (
                <label className="min-w-0 flex-1 basis-52">
                  目标连接
                  <select className="field mt-1 h-8 w-full" value={connection?.id ?? ''} disabled={busy}
                    onChange={e => setConnectionId(e.target.value)}>
                    <option value="">{eligible.length ? '选择连接及环境' : '请先在工作台添加适用连接'}</option>
                    {eligible.map(c => <option key={c.id} value={c.id}>[{c.env}] {c.name} · {c.type} · {c.id.slice(0, 8)}</option>)}
                  </select>
                </label>
              )}
              {task === 'drift' && (
                <label className="min-w-0 flex-1 basis-60">
                  例外字段（精确匹配，以逗号分隔）
                  <input className="field mt-1 h-8 w-full" placeholder="/server/port, /region" disabled={busy}
                    maxLength={3840} value={exceptions} onChange={e => setExceptions(e.target.value)} />
                </label>
              )}
              {task === 'provision' && (
                <label>
                  保留天数
                  <select className="field ml-2 h-8" disabled={busy} value={days} onChange={e => setDays(Number(e.target.value))}>
                    {[1, 3, 7, 14, 30].map(d => <option key={d} value={d}>{d} 天</option>)}
                  </select>
                </label>
              )}
              <button type="button" className="btn btn-primary h-8 px-3" onClick={run} disabled={busy || (needsConnection && !connection)}>
                {busy && <Loader2 size={13} className="animate-spin" />}{entry.action}
              </button>
            </div>
          </section>
          {busy && <p role="status" className="text-muted">处理中，完成后将更新记录…</p>}
          {notice && <p role="status" className="text-success">{notice}</p>}
          {error && <p role="alert" className="rounded-md bg-danger/10 p-2 text-danger">{error}</p>}
          {task === 'provision' && records.leases.length > 0 && (
            <section className="divide-y divide-line rounded-2xl border border-line bg-panel shadow-[var(--app-shadow-card)] px-3">
              {records.leases.map(item => {
                const expired = Date.parse(item.expiresAt) <= Date.now()
                return (
                  <div key={item.id} className="space-y-2 py-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="break-all font-medium">{item.name} · {item.id.slice(0, 8)}</span>
                      {item.protected && <span className="inline-flex items-center gap-1 text-brand"><ShieldCheck size={13} />受保护</span>}
                      <span className={expired ? 'text-warn' : 'text-muted'}>{expired ? '已到期' : '到期'} · {format(item.expiresAt)}</span>
                    </div>
                    <div className="flex flex-wrap gap-1">
                      <button type="button" className={button} disabled={busy} onClick={() => changeLease(item, 'reveal')}><FolderOpen size={13} />定位</button>
                      <button type="button" className={button} disabled={busy} onClick={() => changeLease(item, 'verify')}>复验</button>
                      <button type="button" className={button} disabled={busy} onClick={() => changeLease(item, 'renew')}>续期 7 天</button>
                      <button type="button" className={button} disabled={busy} onClick={() => changeLease(item, item.protected ? 'unprotect' : 'protect')}>
                        {item.protected ? '解除保护' : '保护'}
                      </button>
                      <button type="button" className={button + ' text-danger'} disabled={busy || !expired || item.protected}
                        onClick={() => changeLease(item, 'reclaim')}>回收</button>
                    </div>
                  </div>
                )
              })}
            </section>
          )}
          <section className="rounded-2xl border border-line bg-panel shadow-[var(--app-shadow-card)]">
            <div className="flex flex-wrap items-center gap-2 border-b border-line p-3">
              <h2 className="font-semibold">执行记录 · {history.length}</h2>
              {active && (
                <>
                  <select className="field h-7 min-w-0 flex-1 basis-48" aria-label="历史记录" value={active.id}
                    disabled={busy} onChange={e => setSelected(e.target.value)}>
                    {history.map(r => <option key={r.id} value={r.id}>{format(r.startedAt)} · {r.target}</option>)}
                  </select>
                  <button type="button" className={button} disabled={busy} onClick={() => exportReport(active)}>
                    <Download size={13} />导出
                  </button>
                </>
              )}
            </div>
            {active ? (
              <>
                <div className="flex flex-wrap gap-2 bg-panel-soft px-3 py-2 text-muted">
                  <span className="break-all font-medium text-ink">{active.target}</span>
                  <span>{format(active.startedAt)} · {active.durationMs} ms（含文件选择）</span>
                </div>
                <ol className="divide-y divide-line">
                  {active.findings.map((item, index) => (
                    <li key={index} className="flex items-start gap-3 p-3">
                      <span className={`w-14 shrink-0 rounded py-0.5 text-center ${BADGE[item.state][1]}`}>{BADGE[item.state][0]}</span>
                      <div className="min-w-0 break-all leading-5">
                        <h3 className="font-medium">{item.label}</h3>
                        <p className="text-muted">{item.detail}</p>
                      </div>
                    </li>
                  ))}
                </ol>
              </>
            ) : (
              <div className="flex flex-col items-center gap-2 p-8 text-center text-muted">
                <ClipboardCheck size={24} strokeWidth={1.4} />
                <p>暂无{entry.title}记录</p>
                <p>运行后在这里查看证据、异常和未覆盖项</p>
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  )
}
