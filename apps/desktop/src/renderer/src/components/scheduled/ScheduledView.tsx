import { WorkerStatusBar } from './WorkerStatusBar'
import {
  AlertCircle,
  CalendarClock,
  CheckCircle2,
  History,
  Loader2,
  Pause,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Trash2,
  X
} from 'lucide-react'
import { useEffect, useState } from 'react'
import { confirmAction } from '../../lib/feedback'
import type {
  InspectionAnomalySeverity,
  ScheduledAnalysisStatus,
  ScheduledRunRecord,
  ScheduledRunStatus,
  ScheduledTask
} from '@shared/api'
import { useConnectionStore } from '../../stores/connection.store'
import { useScheduledStore } from '../../stores/scheduled.store'
import { useUiStore, type ScheduledPrefill } from '../../stores/ui.store'
import { ScheduledTaskDialog } from './ScheduledTaskDialog'

const STATUS_META: Record<ScheduledRunStatus, { label: string; className: string }> = {
  success: { label: '成功', className: 'chip-success' },
  partial: { label: '部分失败', className: 'chip-warn' },
  failed: { label: '失败', className: 'chip-danger' },
  skipped: { label: '已跳过', className: 'chip-info' }
}

const ANALYSIS_META: Record<ScheduledAnalysisStatus, { label: string; className: string }> = {
  ok: { label: 'AI 摘要', className: 'chip-success' },
  unavailable: { label: 'AI 不可用', className: 'chip-info' },
  failed: { label: 'AI 失败', className: 'chip-danger' }
}

const SEVERITY_CLASS: Record<InspectionAnomalySeverity, string> = {
  info: 'text-muted',
  warning: 'text-warn',
  critical: 'text-danger'
}

function formatTime(iso: string | null): string {
  if (!iso) return '—'
  return new Date(iso).toLocaleString()
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`
  return `${(ms / 1000).toFixed(1)}s`
}

function TriggerBadge({ trigger }: { trigger: ScheduledRunRecord['trigger'] }) {
  return <span className="chip shrink-0">{trigger === 'recovery' ? '恢复补检' : trigger === 'manual' ? '手动' : '定时'}</span>
}

function AnalysisBlock({ analysis }: { analysis: NonNullable<ScheduledRunRecord['analysis']> }) {
  const meta = ANALYSIS_META[analysis.status]
  return (
    <div className="rounded-xl bg-panel px-3 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className={`chip shrink-0 ${meta.className}`}>{meta.label}</span>
        {analysis.model && (
          <span className="shrink-0 font-mono text-[12px] text-muted">{analysis.model}</span>
        )}
        {analysis.degraded && (
          <span className="shrink-0 text-[12px] text-muted">输出非结构化，已降级为文本</span>
        )}
        <span className="ml-auto shrink-0 font-mono text-[12px] text-muted">
          {formatDuration(analysis.durationMs)}
        </span>
      </div>

      {analysis.summary && (
        <p className="mt-1 whitespace-pre-wrap break-words text-[12px] leading-4 text-ink/85">
          {analysis.summary}
        </p>
      )}
      {analysis.error && (
        <p className="mt-1 break-words text-[12px] leading-4 text-danger">{analysis.error}</p>
      )}

      {analysis.findings.length > 0 && (
        <ul className="mt-1.5 space-y-0.5">
          {analysis.findings.map((finding, index) => (
            <li key={`${finding.title}-${index}`} className="text-[12px] leading-4">
              <span className={`font-medium ${SEVERITY_CLASS[finding.severity]}`}>
                [{finding.severity}] {finding.title}
              </span>
              {finding.detail && <span className="text-muted">：{finding.detail}</span>}
            </li>
          ))}
        </ul>
      )}

      {analysis.recommendations.length > 0 && (
        <div className="mt-1.5">
          <p className="text-[12px] text-muted">建议</p>
          <ul className="mt-0.5 space-y-0.5">
            {analysis.recommendations.map((item, index) => (
              <li key={`${item}-${index}`} className="text-[12px] leading-4 text-ink/80">
                · {item}
              </li>
            ))}
          </ul>
        </div>
      )}

      {analysis.anomalies.length > 0 && (
        <p className="mt-1.5 text-[12px] text-muted">
          确定性异常 {analysis.anomalies.length} 条：
          {analysis.anomalies
            .slice(0, 3)
            .map((item) => item.title)
            .join('；')}
          {analysis.anomalies.length > 3 ? ' 等' : ''}
        </p>
      )}
    </div>
  )
}

function RunRow({ run }: { run: ScheduledRunRecord }) {
  const meta = STATUS_META[run.status]
  const failedItems = run.items.filter((item) => !item.ok)
  return (
    <details
      open={run.status === 'failed' || run.status === 'partial'}
      className="overflow-hidden rounded-xl bg-panel-soft/60"
    >
      <summary className="flex cursor-pointer list-none flex-wrap items-center gap-2 px-3 py-2.5 transition-colors duration-150 hover:bg-panel-soft">
        <span className={`chip shrink-0 ${meta.className}`}>{meta.label}</span>
        <TriggerBadge trigger={run.trigger} />
        <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-ink/80">
          {formatTime(run.startedAt)}
        </span>
        <span className="shrink-0 font-mono text-[12px] text-muted">
          {formatDuration(run.durationMs)}
        </span>
        <span className="shrink-0 text-[12px] text-muted">尝试 {run.attempts} 次</span>
        <span className="shrink-0 text-[12px] text-success">{run.successCount} 成功</span>
        <span
          className={`shrink-0 text-[12px] ${
            run.failureCount > 0 ? 'text-danger' : 'text-muted'
          }`}
        >
          {run.failureCount} 失败
        </span>
      </summary>

      <div className="space-y-1.5 px-3 pb-3 pt-1">
        {run.message && (
          <p className="rounded-xl bg-panel px-3 py-2 text-[12px] text-muted">
            {run.message}
          </p>
        )}

        {failedItems.length === 0 && run.items.length === 0 && !run.message && (
          <p className="text-[12px] text-muted">本次运行没有逐连接结果。</p>
        )}

        {run.items.map(item => {
          const sample = item.hostSample ?? item.containerSample
          if (!sample) return null
          const label = sample.source === 'docker-ps' ? 'Docker ps' : item.ok ? 'SSH 主机采样' : 'SSH 采集尝试'
          return <p key={'sample-' + item.connectionId} className="break-words text-[12px] text-muted">
            {item.name} · {label} · {new Date(sample.collectedAt).toLocaleString()}
            {' · 连接修订 '}{sample.targetRevision}
            {sample.missing && <span className="text-warn"> · {sample.missing}</span>}
          </p>
        })}
        {failedItems.map((item) => (
          <p
            key={item.connectionId}
            className="flex items-start gap-2 rounded-xl bg-danger-bg px-2.5 py-2 text-[12px] text-danger"
          >
            <AlertCircle size={11} className="mt-0.5 shrink-0" />
            <span className="min-w-0">
              <span className="font-medium">{item.name}</span>
              <span className="ml-1.5 break-all">{item.error ?? '执行失败'}</span>
            </span>
          </p>
        ))}

        {run.items.length > 0 && failedItems.length === 0 && (
          <p className="flex items-center gap-1.5 text-[12px] text-success">
            <CheckCircle2 size={11} />
            {run.items.length} 个连接全部成功
          </p>
        )}

        {run.analysis && <AnalysisBlock analysis={run.analysis} />}

        {run.faults && (
          <p
            className={`rounded-xl px-3 py-2 text-[12px] ${
              run.faults.created > 0
                ? 'bg-warn-bg text-warn'
                : 'bg-panel text-muted'
            }`}
          >
            自动建立 {run.faults.created} 个故障事件
            {run.faults.skipped > 0 ? `，跳过 ${run.faults.skipped} 个` : ''}
            {run.faults.error ? ` · ${run.faults.error}` : ''}
          </p>
        )}
      </div>
    </details>
  )
}

export function ScheduledView() {
  const tasks = useScheduledStore((s) => s.tasks)
  const loaded = useScheduledStore((s) => s.loaded)
  const selectedId = useScheduledStore((s) => s.selectedId)
  const runs = useScheduledStore((s) => s.runs)
  const runsLoading = useScheduledStore((s) => s.runsLoading)
  const busyId = useScheduledStore((s) => s.busyId)
  const error = useScheduledStore((s) => s.error)
  const notice = useScheduledStore((s) => s.notice)
  const load = useScheduledStore((s) => s.load)
  const select = useScheduledStore((s) => s.select)
  const loadRuns = useScheduledStore((s) => s.loadRuns)
  const remove = useScheduledStore((s) => s.remove)
  const setEnabled = useScheduledStore((s) => s.setEnabled)
  const runNow = useScheduledStore((s) => s.runNow)
  const subscribe = useScheduledStore((s) => s.subscribe)
  const clearNotice = useScheduledStore((s) => s.clearNotice)

  const connections = useConnectionStore((s) => s.items)
  const loadConnections = useConnectionStore((s) => s.load)

  const [dialogOpen, setDialogOpen] = useState(false)
  const [editing, setEditing] = useState<ScheduledTask | null>(null)
  const [prefill, setPrefill] = useState<ScheduledPrefill | null>(null)
  const destination = useUiStore((s) => s.destination)

  useEffect(() => {
    if (destination?.view === 'scheduled' && destination.section === 'prefill') {
      setEditing(null)
      setPrefill(destination.prefill)
      setDialogOpen(true)
      useUiStore.setState({ destination: undefined })
    }
  }, [destination])

  useEffect(() => {
    void loadConnections()
    void load()
    return subscribe()
  }, [loadConnections, load, subscribe])

  const selected = tasks.find((item) => item.id === selectedId) ?? null
  const selectedBusy = selected !== null && busyId === selected.id

  function connectionName(id: string): string {
    return connections.find((item) => item.id === id)?.name ?? id
  }

  function openCreate(): void {
    setEditing(null)
    setDialogOpen(true)
  }

  function openEdit(task: ScheduledTask): void {
    setEditing(task)
    setDialogOpen(true)
  }

  async function handleRemove(task: ScheduledTask): Promise<void> {
    if (!await confirmAction({ title: '删除定时任务？', message: `将删除「${task.name}」及其运行历史。`, confirmLabel: '删除任务', danger: true })) return
    void remove(task.id)
  }

  return (
    <div className="mx-auto w-full max-w-[1180px] p-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="brand-tile h-11 w-11 rounded-2xl">
            <CalendarClock size={19} />
          </span>
          <div>
            <h1 className="text-page-title text-ink">定时任务</h1>
            <p className="mt-0.5 text-body-sm text-muted">
              按本地 cron 执行内置只读巡检模板；支持暂停、失败重试与任务级并发限制。
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={openCreate}
          className="btn btn-primary h-8 px-3 text-[12px]"
        >
          <Plus size={13} />
          新建任务
        </button>
      </header>
      <WorkerStatusBar />

      {error && (
        <div className="mt-4 flex items-start gap-2 rounded-xl bg-danger-bg px-3 py-2 text-[12px] text-danger">
          <AlertCircle size={12} className="mt-0.5 shrink-0" />
          <span className="min-w-0">{error}</span>
        </div>
      )}
      {notice && (
        <div className="mt-4 flex items-center gap-2 rounded-xl bg-success-bg px-3 py-2 text-[12px] text-success">
          <CheckCircle2 size={12} className="shrink-0" />
          <span className="min-w-0 flex-1 truncate">{notice}</span>
          <button
            type="button"
            onClick={clearNotice}
            aria-label="关闭提示"
            className="shrink-0 text-success/70 hover:text-success"
          >
            <X size={11} />
          </button>
        </div>
      )}

      <div className="mt-5 grid gap-4 xl:grid-cols-[330px_minmax(0,1fr)]">
        <section className="h-fit rounded-[20px] border border-line bg-panel p-2 shadow-[var(--app-shadow-card)]">
          <div className="flex items-center justify-between px-3 pb-2 pt-2.5">
            <div>
              <h2 className="text-section-title text-ink">任务列表</h2>
              <p className="mt-0.5 text-[12px] text-muted">任务配置保存在本机</p>
            </div>
            <span className="chip chip-brand shrink-0">{tasks.length}</span>
          </div>

          <div className="p-1">
            {!loaded && (
              <p className="flex items-center justify-center gap-1.5 px-2 py-6 text-[12px] text-muted">
                <Loader2 size={11} className="animate-spin" />
                加载任务…
              </p>
            )}

            {loaded && tasks.length === 0 && (
              <div className="px-3 py-8 text-center">
                <p className="text-[12px] text-ink">还没有定时任务</p>
                <p className="mt-1 text-[12px] leading-4 text-muted">
                  新建任务后按 cron 自动执行只读巡检。
                </p>
                <button
                  type="button"
                  onClick={openCreate}
                  className="btn btn-secondary mt-3 h-7 px-2.5 text-[12px]"
                >
                  <Plus size={11} />
                  新建任务
                </button>
              </div>
            )}

            {tasks.map((task) => {
              const active = task.id === selectedId
              return (
                <button
                  key={task.id}
                  type="button"
                  onClick={() => select(task.id)}
                  className={`mb-0.5 w-full rounded-2xl border px-3 py-3 text-left transition-all duration-200 ${
                    active
                      ? 'border-transparent bg-brand-soft shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--app-brand)_16%,transparent),var(--app-shadow-card)]'
                      : 'border-transparent hover:bg-panel-soft'
                  }`}
                >
                  <span className="flex items-center gap-1.5">
                    <span
                      className={`min-w-0 flex-1 truncate text-[12px] ${
                        active ? 'font-medium text-brand' : 'text-ink'
                      }`}
                    >
                      {task.name}
                      {task.workspaceOnly && <span className="ml-2 text-[12px] text-muted">仅工作台</span>}
                    </span>
                    {task.running ? (
                      <span className="chip chip-info shrink-0">
                        <Loader2 size={9} className="animate-spin" />
                        运行中
                      </span>
                    ) : task.enabled ? (
                      <span className="chip chip-success shrink-0">启用</span>
                    ) : (
                      <span className="chip shrink-0">暂停</span>
                    )}
                  </span>
                  <span className="mt-0.5 block truncate text-[12px] text-muted">
                    {task.templateName}
                  </span>
                  <span className="mt-0.5 flex items-baseline gap-2">
                    <span className="shrink-0 font-mono text-[12px] text-muted">{task.cron}</span>
                    <span className="min-w-0 flex-1 truncate text-right text-[12px] text-muted">
                      {task.enabled ? `下次 ${formatTime(task.nextRunAt)}` : '已暂停'}
                    </span>
                  </span>
                </button>
              )
            })}
          </div>
        </section>

        <div className="min-w-0 space-y-4">
          {selected ? (
            <>
              <section className="rounded-[20px] border border-line bg-panel shadow-[var(--app-shadow-card)]">
                <div className="flex flex-wrap items-start justify-between gap-2 px-4 pb-2 pt-4">
                  <div className="min-w-0">
                    <h2 className="truncate text-[15px] font-semibold tracking-[-0.01em] text-ink">{selected.name}</h2>
                    <p className="select-text break-all text-[12px] text-muted">任务编号 {selected.id}</p>
                    {selected.workspaceOnly && <p className="text-[12px] text-muted">仅在工作台留存结果，不评估告警或外发。</p>}
                    <p className="mt-0.5 text-[12px] text-muted">
                      {selected.templateName} · 创建于 {formatTime(selected.createdAt)}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() => void runNow(selected.id)}
                      disabled={selectedBusy || selected.running}
                      className="btn btn-primary h-7 px-2.5 text-[12px]"
                    >
                      {selectedBusy ? (
                        <Loader2 size={11} className="animate-spin" />
                      ) : (
                        <Play size={11} />
                      )}
                      立即执行
                    </button>
                    <button
                      type="button"
                      onClick={() => void setEnabled(selected.id, !selected.enabled)}
                      disabled={selectedBusy}
                      className="btn btn-secondary h-7 px-2.5 text-[12px]"
                    >
                      {selected.enabled ? <Pause size={11} /> : <Play size={11} />}
                      {selected.enabled ? '暂停' : '恢复'}
                    </button>
                    <button
                      type="button"
                      onClick={() => openEdit(selected)}
                      className="btn btn-ghost h-7 px-2 text-[12px]"
                    >
                      <Pencil size={11} />
                      编辑
                    </button>
                    <button
                      type="button"
                      onClick={() => handleRemove(selected)}
                      className="btn btn-danger h-7 px-2 text-[12px]"
                    >
                      <Trash2 size={11} />
                      删除
                    </button>
                  </div>
                </div>

                <div className="grid gap-1.5 px-3 pb-3 sm:grid-cols-2">
                  {[
                    ['cron', selected.cron],
                    ['下次执行', selected.enabled ? formatTime(selected.nextRunAt) : '已暂停'],
                    ['失败重试', `${selected.maxRetries} 次（仅失败连接）`],
                    ['并发上限', `${selected.concurrency} 个实例`],
                    ['AI 分析', selected.aiAnalysis ? '开启' : '关闭'],
                    ['恢复补检', selected.catchUp ? '开启' : '关闭'],
                    ['异常转故障', selected.autoFault ? '开启' : '关闭'],
                    [
                      '最近结果',
                      selected.lastRun
                        ? `${STATUS_META[selected.lastRun.status].label} · ${formatTime(
                            selected.lastRun.startedAt
                          )}`
                        : '尚未运行'
                    ],
                    ['上次耗时', selected.lastRun ? formatDuration(selected.lastRun.durationMs) : '—']
                  ].map(([label, value]) => (
                    <div
                      key={label}
                      className="flex items-baseline justify-between gap-2 rounded-2xl bg-panel-soft px-3.5 py-2"
                    >
                      <span className="shrink-0 text-[12px] text-muted">{label}</span>
                      <span className="min-w-0 truncate font-mono text-[12px] text-ink">{value}</span>
                    </div>
                  ))}
                </div>

                <div className="px-4 pb-4 pt-1">
                  <p className="text-[11px] font-medium tracking-[0.02em] text-muted">目标连接（{selected.connectionIds.length}）</p>
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {selected.connectionIds.map((connectionId) => (
                      <span key={connectionId} className="chip" title={connectionId}>
                        {connectionName(connectionId)}
                      </span>
                    ))}
                  </div>
                </div>
              </section>

              <section className="rounded-2xl border border-line bg-panel shadow-[var(--app-shadow-card)]">
                <div className="flex items-center justify-between gap-2 px-4 pb-1 pt-4">
                  <div className="flex items-center gap-2">
                    <History size={13} className="text-muted" />
                    <h2 className="text-[14px] font-semibold text-ink">运行历史</h2>
                    <span className="chip shrink-0">最近 {runs.length} 条</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void loadRuns(selected.id)}
                    disabled={runsLoading}
                    className="btn btn-ghost h-7 px-2 text-[12px]"
                  >
                    {runsLoading ? (
                      <Loader2 size={11} className="animate-spin" />
                    ) : (
                      <RotateCcw size={11} />
                    )}
                    刷新
                  </button>
                </div>

                <div className="space-y-2 p-3">
                  {runsLoading && runs.length === 0 && (
                    <p className="flex items-center justify-center gap-1.5 px-2 py-6 text-[12px] text-muted">
                      <Loader2 size={11} className="animate-spin" />
                      加载历史…
                    </p>
                  )}

                  {!runsLoading && runs.length === 0 && (
                    <p className="px-2 py-8 text-center text-[12px] text-muted">
                      还没有运行记录，可点击「立即执行」验证配置。
                    </p>
                  )}

                  {runs.map((run) => (
                    <RunRow key={run.id} run={run} />
                  ))}
                </div>
              </section>
            </>
          ) : (
            <section className="flex flex-col items-center justify-center rounded-3xl border border-line bg-panel px-6 py-16 text-center shadow-[var(--app-shadow-card)]">
              <span className="grid h-11 w-11 place-items-center rounded-2xl bg-panel-soft text-muted">
                <CalendarClock size={18} />
              </span>
              <p className="mt-3 text-[12px] font-medium text-ink">创建第一个定时任务</p>
              <p className="mt-1 max-w-sm text-[12px] leading-4 text-muted">
                任务复用巡检中心的内置只读模板，按 cron 执行并保留运行历史；不执行任何自定义语句。
              </p>
              <button
                type="button"
                onClick={openCreate}
                className="btn btn-primary mt-3 h-8 px-3 text-[12px]"
              >
                <Plus size={12} />
                新建任务
              </button>
            </section>
          )}
        </div>
      </div>

      <ScheduledTaskDialog
        open={dialogOpen}
        editing={editing}
        initialPrefill={prefill}
        onClose={() => {
          setDialogOpen(false)
          setPrefill(null)
        }}
      />
    </div>
  )
}
