import { ProgressLine } from '../common/TaskProgress'
import { taskLabels as runStates, type TaskProgress } from '@shared/task-progress'
import { ExecutionRecord } from './ExecutionRecord'
import { useUiStore } from '../../stores/ui.store'
import { WorkflowView } from './WorkflowView'
import { RunbookEditor } from './RunbookEditor'
import { confirmAction } from '../../lib/feedback'
import { BookOpen, CheckCircle2, History, Loader2, Play, XCircle } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import type { RunbookDefinition, RunbookRunSummary } from '@shared/api'
import { useConnectionStore } from '../../stores/connection.store'

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : '操作失败'
}

function hasWriteStep(definition: RunbookDefinition): boolean {
  return [...definition.steps, ...(definition.verification ?? [])].some(
    (step) => step.tool === 'service.action'
  )
}

function statusIcon(status: string) {
  if (status === 'succeeded') return <CheckCircle2 size={13} className="text-success" />
  if (status === 'failed') return <XCircle size={13} className="text-danger" />
  return <span className="h-1.5 w-1.5 rounded-full bg-muted/50" />
}

export function RunbooksView() {
  const destination = useUiStore(s => s.destination)
  const navigate = useUiStore(s => s.navigate)
  if (destination?.section === 'workflow') return <WorkflowView destination={destination}
    back={() => navigate({ view:'runbooks', section:'manual' })} />
  return <Manuals key={destination?.section === 'manual' ? destination.id : undefined} open={() => navigate({ view:'runbooks', section:'workflow' })} />
}

function Manuals({ open }: { open: () => void }) {
  const destination = useUiStore(s => s.destination)
  const linkedId = destination?.section === 'manual' ? destination.id : undefined
  const [loadedFor, setLoadedFor] = useState<string>()
  const leaveRecord = () => useUiStore.getState().setView('runbooks')
  const connections = useConnectionStore((s) => s.items).filter((item) => item.type === 'ssh')
  const [runbooks, setRunbooks] = useState<RunbookDefinition[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [connectionId, setConnectionId] = useState('')
  const [values, setValues] = useState<Record<string, string | number | boolean>>({})
  const [approvedWrite, setApprovedWrite] = useState(false)
  const [confirmedName, setConfirmedName] = useState('')
  const [runs, setRuns] = useState<RunbookRunSummary[]>([])
  const [recentResult, setResult] = useState<RunbookRunSummary | null>(null)
  const result = linkedId ? runs.find(r => r.id === linkedId) : recentResult
  const [editor, setEditor] = useState<RunbookDefinition | null | undefined>()
  const [progress, setProgress] = useState<TaskProgress | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const selected = useMemo(
    () => runbooks.find((item) => item.id === selectedId) ?? null,
    [runbooks, selectedId]
  )
  const connection = connections.find((item) => item.id === connectionId) ?? null
  const requiresWrite = selected ? hasWriteStep(selected) : false

  async function review(run: RunbookRunSummary, outcome: 'confirmed' | 'not-applied') {
    const label = outcome === 'confirmed' ? '已执行' : '未执行'
    if (!await confirmAction({ title: '记录人工核对结果', confirmLabel: '登记结果', message:
      '已独立核实 ' + run.connectionName + ' 上的操作' + label + '？仅登记结论，手册仍为中断状态。' })) return
    setBusy(true)
    try {
      setResult(await window.api.runbooks.review(run.id, outcome))
      await loadRuns()
    } catch (err) { setError(toMessage(err)) }
    finally { setBusy(false) }
  }

  const loadRuns = async (active = () => true) => {
    try {
      const recent = await window.api.runbooks.runs(linkedId ? 200 : 20)
      if (!active()) return
      setLoadedFor(linkedId)
      setRuns(recent)
      const refresh = (old: RunbookRunSummary | null) => recent.find(r => r.id === old?.id) ?? old
      setResult(refresh)
    } catch (loadError) {
      if (active()) setError(toMessage(loadError))
    }
  }

  useEffect(() => {
    void (async () => {
      try {
        const list = await window.api.runbooks.list()
        setRunbooks(list)
        setSelectedId(list[0]?.id ?? null)
      } catch (loadError) {
        setError(toMessage(loadError))
      }
    })()
  }, [])

  useEffect(() => {
    if (!selected) return
    const next: Record<string, string | number | boolean> = {}
    for (const parameter of selected.parameters) {
      next[parameter.name] = parameter.default ?? (parameter.type === 'boolean' ? false : '')
    }
    setValues(next)
    setApprovedWrite(false)
    setConfirmedName('')
    setResult(null)
  }, [selected])

  useEffect(() => {
    if (!connectionId && connections[0]) setConnectionId(connections[0].id)
  }, [connectionId, connections])

  useEffect(() => {
    setApprovedWrite(false)
    setConfirmedName('')
    setResult(null)
  }, [connectionId, values, connection?.env, connection?.name])

  useEffect(() => {
    let active = true
    setLoadedFor(undefined)
    setError(null)
    setResult(null)
    if (linkedId) {
      setEditor(undefined)
      setApprovedWrite(false)
      setConfirmedName('')
    }
    void loadRuns(() => active)
    return () => { active = false }
  }, [destination])

  async function remove(book: RunbookDefinition) {
    if (!await confirmAction({ title: '删除自定义手册', message: '确认删除「' + book.name + '」及其全部版本？', danger: true })) return
    try {
      await window.api.runbooks.remove(book.id)
      const next = runbooks.filter(b => b.id !== book.id)
      setRunbooks(next)
      setSelectedId(next[0]?.id ?? null)
    } catch (e) { setError(toMessage(e)) }
  }

  const run = async () => {
    if (!selected || busy) return
    if (!connectionId) {
      setError('请选择 SSH 连接')
      return
    }
    if (requiresWrite && !approvedWrite) {
      setError('该手册包含写步骤，请先勾选确认')
      return
    }
    if (requiresWrite && connection?.env === 'prod' && confirmedName !== connection.name) {
      setError('生产连接需逐字输入连接名')
      return
    }
    setBusy(true)
    setError(null)
    setResult(null)
    try {
      const summary = await window.api.runbooks.run({
        runbookId: selected.id,
        version: selected.version,
        expectedUpdatedAt: connection?.updatedAt,
        connectionId,
        values,
        approvedWrite,
        ...(connection?.env === 'prod' ? { confirmedName } : {})
      }, setProgress)
      setProgress(null)
      setResult(summary)
      await loadRuns()
    } catch (runError) {
      setProgress(null)
      setError(toMessage(runError))
      await loadRuns()
    } finally {
      setApprovedWrite(false)
      setConfirmedName('')
      setBusy(false)
    }
  }

  return (
    <div className="mx-auto flex h-full max-w-[1180px] gap-3 p-4">
      <aside className="flex w-[24%] min-w-[165px] shrink-0 flex-col rounded-2xl border border-line bg-panel shadow-[var(--app-shadow-card)]">
        <div className="flex h-10 items-center gap-2 border-b border-line px-3">
          <BookOpen size={14} className="text-brand" />
          <span className="text-[12px] font-medium text-ink">处理手册</span>
          <span className="ml-auto text-[12px] text-muted">{runbooks.length}</span>
          <button className="btn" disabled={busy || editor !== undefined} onClick={() => { leaveRecord(); setEditor(null) }}>新建</button>
        </div>
        <button className="btn mx-2 mt-2 bg-brand-soft text-brand" disabled={busy || editor !== undefined} onClick={open}>任务编排</button>
        <div className="min-h-0 flex-1 overflow-auto p-1.5">
          {runbooks.map((item) => (
            <button
              key={item.id}
              type="button"
              disabled={busy || editor !== undefined} onClick={() => { leaveRecord(); setSelectedId(item.id) }}
              className={`mb-1 w-full rounded px-2 py-2 text-left transition-colors ${
                !linkedId && item.id === selectedId ? 'bg-brand-soft text-brand' : 'hover:bg-canvas'
              }`}
            >
              <span className="flex items-center gap-1.5 text-[12px] font-medium">
                {item.name}
                {item.builtin && (
                  <span className="rounded bg-canvas px-1 text-[12px] text-muted">内置</span>
                )}
              </span>
              <span className="mt-0.5 block text-[12px] text-muted">
                v{item.version} · {item.steps.length} 步
              </span>
            </button>
          ))}
          {runbooks.length === 0 && <p className="p-3 text-[12px] text-muted">暂无手册</p>}
        </div>
      </aside>

      <main className="flex min-w-0 flex-1 flex-col gap-3 overflow-y-auto">
        {error && (
          <p className="rounded border border-danger/20 bg-danger/10 px-3 py-2 text-[12px] text-danger">
            {error}
          </p>
        )}

        {editor !== undefined && <RunbookEditor source={editor} onClose={() => setEditor(undefined)}
          onSaved={book => {
            setRunbooks(prev => [book, ...prev.filter(b => b.id !== book.id)])
            setSelectedId(book.id)
            setEditor(undefined)
            setError(null)
          }} />}
        {linkedId && <div className="flex items-center gap-2 text-[12px]">
          <button className="btn" onClick={leaveRecord}>返回手册</button>
          {!result && !error && (loadedFor === linkedId
            ? <span role="alert">该手册记录已不可用，请刷新记录</span>
            : <span>正在读取手册记录…</span>)}
        </div>}
        {!linkedId && editor === undefined && selected && (
          <section className="rounded-2xl border border-line bg-panel shadow-[var(--app-shadow-card)] p-4">
            <div className="flex items-start gap-2">
              <div className="min-w-0">
                <h2 className="text-[14px] font-semibold text-ink">{selected.name}</h2>
                <p className="mt-1 text-[12px] leading-5 text-muted">{selected.description}</p>
              </div>
              <span className="ml-auto shrink-0 rounded bg-canvas px-2 py-1 text-[12px] text-muted">
                v{selected.version}
              </span>
            </div>

            <div className="mt-2 flex gap-2 text-[12px]">
              <button className="btn" disabled={busy} onClick={() => setEditor(selected)}>{selected.builtin ? '复制为自定义手册' : '编辑新版本'}</button>
              {!selected.builtin && <button className="btn text-danger" disabled={busy} onClick={() => void remove(selected)}>删除</button>}
            </div>
            <fieldset disabled={busy} className="mt-3 grid grid-cols-[100px_minmax(0,1fr)] items-center gap-2 text-[12px]">
              <span className="text-muted">目标连接</span>
              <select
                value={connectionId}
                onChange={(event) => setConnectionId(event.target.value)}
                className="h-7 rounded border border-line bg-panel px-2"
                aria-label="目标连接"
              >
                {connections.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}（{item.env}）
                  </option>
                ))}
              </select>
              {selected.parameters.map((parameter) => (
                <ParameterField
                  key={parameter.name}
                  parameter={parameter}
                  value={values[parameter.name]}
                  onChange={(value) =>
                    setValues((current) => ({ ...current, [parameter.name]: value }))
                  }
                />
              ))}
            </fieldset>

            <div className="mt-3 rounded border border-line bg-canvas p-2">
              <p className="mb-1 text-[12px] text-muted">步骤</p>
              {[...selected.steps, ...(selected.verification ?? [])].map((step, index) => (
                <div key={step.id} className="flex items-center gap-2 py-0.5 text-[12px]">
                  <span className="w-4 text-muted">{index + 1}.</span>
                  <span className="min-w-0 break-all">{index >= selected.steps.length && '验证 · '}{step.title}
                    <code className="block text-muted">{JSON.stringify(step.params)}</code>
                  </span>
                  <span className="ml-auto text-[12px] text-muted">{step.tool}</span>
                  {step.tool === 'service.action' && (
                    <span className="rounded bg-warn/10 px-1 text-[12px] text-warn">写</span>
                  )}
                </div>
              ))}
            </div>

            {selected.recovery?.length ? <details className="mt-2 text-[12px]"><summary>恢复步骤（人工参考）</summary>
              {selected.recovery.map(step => <p key={step.id}>{step.title} · {step.tool} · {JSON.stringify(step.params)}</p>)}
            </details> : null}

            {requiresWrite && (
              <div className="mt-3 rounded border border-warn/30 bg-warn/10 p-2.5 text-[12px]">
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={approvedWrite}
                    onChange={(event) => setApprovedWrite(event.target.checked)}
                  />
                  我已确认该手册包含写步骤，并授权按上述步骤执行
                </label>
                {connection?.env === 'prod' && (
                  <input
                    value={confirmedName}
                    onChange={(event) => setConfirmedName(event.target.value)}
                    placeholder={`生产连接需输入连接名：${connection.name}`}
                    className="mt-2 h-7 w-full rounded border border-line bg-panel px-2"
                    aria-label="生产连接名确认"
                  />
                )}
              </div>
            )}

            <div className="mt-3 flex items-center gap-2">
              <button
                type="button"
                onClick={() => void run()}
                disabled={busy || !connectionId}
                className="btn btn-primary h-7 px-3 text-[12px]"
              >
                {busy ? <Loader2 size={12} className="animate-spin" /> : <Play size={12} />}
                执行手册
              </button>
              <span className="text-[12px] text-muted">
                执行前会校验连接与工具参数；写步骤需上方确认。
              </span>
            </div>
          </section>
        )}

        {progress && <ProgressLine value={progress} live />}
        {result && (
          <section data-run-detail={result.id} className="rounded-2xl border border-line bg-panel shadow-[var(--app-shadow-card)] p-4">
            <div className="flex items-center gap-2">
              <span className={`text-[12px] font-medium ${result.status === 'succeeded' ? 'text-success' : result.status === 'failed' ? 'text-danger' : 'text-warn'}`}>
                {runStates[result.status]}
              </span>
              <span className="text-[12px] text-muted">
                {result.runbookName} v{result.runbookVersion} · {result.connectionName}
              </span>
            </div>
            <ExecutionRecord run={result} />
            {result.status === 'needs-review' && <div className="my-2 space-y-2 text-[12px] text-warn">
              <p>请先核对服务状态和操作日志。结果不明时保留待核对，切勿重复执行。</p>
              <button className="btn" disabled={busy} onClick={() => void review(result, 'confirmed')}>已核实执行</button>
              <button className="btn" disabled={busy} onClick={() => void review(result, 'not-applied')}>已核实未执行</button>
            </div>}
            {result.review && <p className="text-[12px] text-muted">人工核对 · {result.review.outcome === 'confirmed' ? '已执行' : '未执行'} · {new Date(result.review.at).toLocaleString()}</p>}
            <div className="mt-2 space-y-1">
              {result.steps.map((step) => (
                <div key={`${step.stepId}-${step.title}`} className="flex items-start gap-2 text-[12px]">
                  <span className="mt-0.5">{statusIcon(step.status)}</span>
                  <span className="w-40 shrink-0">{step.phase === 'verify' && '验证 · '}{step.title} {step.action}</span>
                  <span className={step.status === 'failed' ? 'text-danger' : 'text-muted'}>
                    {result.review && step.uncertain ? '原操作未收到可靠回执，已人工核对' : step.error ?? step.summary ?? step.status}
                  </span>
                  {step.durationMs !== undefined && (
                    <span className="ml-auto shrink-0 text-[12px] text-muted">{step.durationMs}ms</span>
                  )}
                </div>
              ))}
            </div>
          </section>
        )}

        <section className="rounded-2xl border border-line bg-panel shadow-[var(--app-shadow-card)] p-4">
          <div className="mb-2 flex items-center gap-2">
            <History size={13} className="text-brand" />
            <span className="text-[12px] font-medium text-ink">最近执行</span>
            <button disabled={busy} className="btn ml-auto" onClick={() => void loadRuns()}>刷新记录</button>
          </div>
          {runs.length === 0 ? (
            <p className="text-[12px] text-muted">暂无执行记录</p>
          ) : (
            <div className="space-y-1">
              {runs.map((run) => (
                <button key={run.id} disabled={busy} onClick={() => useUiStore.getState().navigate({ view: 'runbooks', section: 'manual', id: run.id })} className="flex w-full items-center gap-2 rounded p-1 text-left text-[12px] hover:bg-hover">
                  <span className={run.status === 'needs-review' ? 'text-warn' : 'text-muted'}>{runStates[run.status]}</span>
                  {statusIcon(run.status)}
                  <span>{run.runbookName}</span>
                  <span className="text-muted">v{run.runbookVersion}</span>
                  <span className="text-muted">{run.connectionName}</span>
                  <span className="ml-auto text-[12px] text-muted">
                    {new Date(run.startedAt).toLocaleString()}
                  </span>
                </button>
              ))}
            </div>
          )}
        </section>
      </main>
    </div>
  )
}

function ParameterField({
  parameter,
  value,
  onChange
}: {
  parameter: { name: string; label: string; type: 'string' | 'number' | 'boolean'; required: boolean }
  value: string | number | boolean | undefined
  onChange: (value: string | number | boolean) => void
}) {
  return (
    <>
      <span className="text-muted">
        {parameter.label}
        {parameter.required ? <span className="text-danger"> *</span> : null}
      </span>
      {parameter.type === 'boolean' ? (
        <input
          type="checkbox"
          checked={Boolean(value)}
          onChange={(event) => onChange(event.target.checked)}
          aria-label={parameter.label}
        />
      ) : (
        <input
          type={parameter.type === 'number' ? 'number' : 'text'}
          value={String(value ?? '')}
          onChange={(event) =>
            onChange(parameter.type === 'number' ? Number(event.target.value) : event.target.value)
          }
          className="h-7 rounded border border-line bg-panel px-2"
          aria-label={parameter.label}
        />
      )}
    </>
  )
}
