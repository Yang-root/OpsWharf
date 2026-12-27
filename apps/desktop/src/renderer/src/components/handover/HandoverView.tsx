import {
  AlertCircle,
  CheckCircle2,
  ClipboardList,
  FileJson,
  FileText,
  Loader2,
  RefreshCw,
  ShieldAlert
} from 'lucide-react'
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { useUiStore } from '../../stores/ui.store'
import type {
  HandoverItem,
  HandoverOverall,
  HandoverPendingItem,
  HandoverReport,
  HandoverSourceId,
  HandoverSourceSummary
} from '@shared/api'

const PERIODS = [8, 24, 72]

const SOURCE_LABEL: Record<HandoverSourceId, string> = {
  inspection: '定时巡检',
  fault: '故障事件',
  alert: '告警通知',
  release: '发布与观察'
}

const OVERALL: Record<HandoverOverall, { label: string; chip: string; box: string }> = {
  normal: {
    label: '正常',
    chip: 'chip-success',
    box: 'border-success/25 bg-success/10 text-success'
  },
  attention: {
    label: '需要关注',
    chip: 'chip-warn',
    box: 'border-warn/25 bg-warn/10 text-warn'
  },
  critical: {
    label: '严重',
    chip: 'chip-danger',
    box: 'border-danger/25 bg-danger/10 text-danger'
  },
  incomplete: {
    label: '采集不完整',
    chip: 'chip-warn',
    box: 'border-warn/25 bg-warn/10 text-warn'
  }
}

const SEVERITY_CHIP: Record<HandoverItem['severity'], string> = {
  info: 'chip-info',
  warning: 'chip-warn',
  critical: 'chip-danger'
}

const SEVERITY_LABEL: Record<HandoverItem['severity'], string> = {
  info: '提示',
  warning: '警告',
  critical: '严重'
}

const SOURCE_STATUS_CHIP: Record<HandoverSourceSummary['status'], string> = {
  ok: 'chip-success',
  empty: 'chip-info',
  failed: 'chip-danger'
}

const SOURCE_STATUS_LABEL: Record<HandoverSourceSummary['status'], string> = {
  ok: '已采集',
  empty: '无数据',
  failed: '采集失败'
}

function formatTime(iso: string): string {
  const time = new Date(iso)
  return Number.isNaN(time.getTime()) ? iso : time.toLocaleString()
}

function ItemRow({ item }: { item: HandoverItem }) {
  return (
    <div className="rounded-lg border border-line bg-canvas/40 px-3 py-2">
      <div className="flex items-start gap-2">
        <span className={`chip shrink-0 ${SEVERITY_CHIP[item.severity]}`}>
          {SEVERITY_LABEL[item.severity]}
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-[12px] font-medium text-ink">{item.title}</p>
          <p className="mt-0.5 text-[12px] leading-4 text-muted">{item.detail}</p>
          <p className="mt-1 break-all text-[11px] leading-4 text-muted/80">{item.evidence}</p>
          <p className="mt-0.5 text-[11px] text-muted/70">
            {SOURCE_LABEL[item.source]} · {formatTime(item.occurredAt)}
            {item.connectionName ? ` · ${item.connectionName}` : ''}
            {item.previousOccurredAt
              ? ` · 上一周期首次：${formatTime(item.previousOccurredAt)}`
              : ''}
          </p>
        </div>
      </div>
    </div>
  )
}

function PendingRow({ item }: { item: HandoverPendingItem }) {
  return (
    <div className="rounded-lg border border-line bg-canvas/40 px-3 py-2">
      <div className="flex items-start gap-2">
        <span className={`chip shrink-0 ${SEVERITY_CHIP[item.severity]}`}>
          {SEVERITY_LABEL[item.severity]}
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-[12px] font-medium text-ink">{item.title}</p>
          <p className="mt-0.5 text-[12px] leading-4 text-muted">{item.detail}</p>
          <p className="mt-0.5 text-[11px] text-muted/70">
            {SOURCE_LABEL[item.source]}
            {item.connectionName ? ` · ${item.connectionName}` : ''}
            {item.ageMinutes !== undefined ? ` · 已持续 ${item.ageMinutes} 分钟` : ''}
          </p>
        </div>
      </div>
    </div>
  )
}

function Section({
  title,
  hint,
  items,
  render
}: {
  title: string
  hint: string
  items: number
  render: () => ReactNode
}) {
  return (
    <section className="rounded-2xl border border-line bg-panel shadow-[var(--app-shadow-card)]">
      <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
        <div>
          <h2 className="text-[14px] font-semibold text-ink">{title}</h2>
          <p className="mt-0.5 text-[12px] text-muted">{hint}</p>
        </div>
        <span className={`chip shrink-0 ${items > 0 ? 'chip-brand' : ''}`}>{items}</span>
      </div>
      <div className="space-y-2 p-3">
        {items === 0 ? (
          <p className="px-1 py-3 text-center text-[12px] text-muted">无</p>
        ) : (
          render()
        )}
      </div>
    </section>
  )
}

export function HandoverView() {
  const destination = useUiStore(s => s.destination)
  const graph = destination?.section === 'k8s' ? destination.evidence : undefined
  const [includeGraph, setIncludeGraph] = useState(false)
  const [periodHours, setPeriodHours] = useState(24)
  const [report, setReport] = useState<HandoverReport | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const generate = useCallback(async (hours: number) => {
    setLoading(true)
    setError(null)
    try {
      const next = await window.api.handover.generate({ periodHours: hours })
      setReport(next)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void generate(24)
  }, [generate])

  function changePeriod(hours: number): void {
    setPeriodHours(hours)
    setNotice(null)
    void generate(hours)
  }

  async function exportReport(format: 'json' | 'markdown'): Promise<void> {
    if (!report) return
    setError(null)
    setNotice(null)
    try {
      const stamp = new Date(report.generatedAt).toISOString().slice(0, 19).replace(/[:T]/g, '-')
      const result = await window.api.handover.exportReport({
        defaultName: `交接班报告-${stamp}`,
        format,
        report: graph && includeGraph ? { ...report, graphEvidence: {
          clusterId: graph.clusterId, nodeId: graph.nodeId, observedAt: graph.observedAt, summary: graph.summary
        } } : report
      })
      if (result.saved && result.path) setNotice(`已导出：${result.path}`)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  const overall = report ? OVERALL[report.overall] : null

  return (
    <div className="mx-auto w-full max-w-[1180px] p-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="brand-tile h-11 w-11 rounded-2xl">
            <ClipboardList size={18} />
          </span>
          <div>
            <h1 className="text-page-title text-ink">交接班</h1>
            <p className="mt-0.5 text-[12px] text-muted">
              只读汇总定时巡检、故障事件、告警通知与发布观察，按周期对比上一周期；采集失败不记正常。
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1">
          {graph && <label className="text-[12px]">
            <input type="checkbox" checked={includeGraph} onChange={e=>setIncludeGraph(e.target.checked)} /> 导出时附上图谱证据
          </label>}
          {PERIODS.map((hours) => (
            <button
              key={hours}
              type="button"
              onClick={() => changePeriod(hours)}
              disabled={loading}
              className={`btn h-7 px-2 text-[12px] ${
                periodHours === hours ? 'btn-secondary' : 'btn-ghost'
              }`}
            >
              {hours} 小时
            </button>
          ))}
          <button
            type="button"
            onClick={() => void generate(periodHours)}
            disabled={loading}
            className="btn btn-ghost h-7 px-2 text-[12px]"
          >
            {loading ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
            刷新
          </button>
          {report && (
            <>
              <button
                type="button"
                onClick={() => void exportReport('json')}
                className="btn btn-ghost h-7 px-2 text-[12px]"
              >
                <FileJson size={12} />
                JSON
              </button>
              <button
                type="button"
                onClick={() => void exportReport('markdown')}
                className="btn btn-ghost h-7 px-2 text-[12px]"
              >
                <FileText size={12} />
                Markdown
              </button>
            </>
          )}
        </div>
      </header>
      <HandoverNotes />

      {error && (
        <div className="mt-4 flex items-start gap-2 rounded-lg border border-danger/25 bg-danger/10 px-3 py-2 text-[12px] text-danger">
          <AlertCircle size={12} className="mt-0.5 shrink-0" />
          <span className="min-w-0">{error}</span>
        </div>
      )}
      {notice && (
        <div className="mt-4 flex items-center gap-2 rounded-lg border border-success/25 bg-success/10 px-3 py-2 text-[12px] text-success">
          <CheckCircle2 size={12} className="shrink-0" />
          <span className="min-w-0 flex-1 truncate">{notice}</span>
        </div>
      )}

      {!report && (
        <section className="mt-5 flex flex-col items-center justify-center rounded-xl border border-dashed border-line bg-panel/60 px-6 py-12 text-center">
          {loading ? (
            <>
              <Loader2 size={18} className="animate-spin text-muted" />
              <p className="mt-3 text-[12px] text-muted">正在汇总本地记录…</p>
            </>
          ) : (
            <>
              <span className="grid h-10 w-10 place-items-center rounded-xl bg-panel-soft text-muted">
                <ShieldAlert size={18} />
              </span>
              <p className="mt-3 text-[12px] font-medium text-ink">暂无报告</p>
              <p className="mt-1 max-w-sm text-[12px] leading-4 text-muted">
                点击刷新重新聚合；报告只在内存中生成，不会自动落盘。
              </p>
            </>
          )}
        </section>
      )}

      {report && (
        <div className="mt-5 space-y-4">
          <section className={`rounded-xl border px-4 py-3 ${overall?.box ?? ''}`}>
            <div className="flex flex-wrap items-center gap-2">
              <span className={`chip ${overall?.chip ?? ''}`}>{overall?.label}</span>
              <span className="min-w-0 flex-1 text-[12px] font-medium">{report.headline}</span>
            </div>
            <p className="mt-1 text-[11px] opacity-80">
              生成于 {formatTime(report.generatedAt)} · 周期 {report.periodHours} 小时 ·{' '}
              {formatTime(report.periodStart)} ~ {formatTime(report.periodEnd)} · 对比{' '}
              {formatTime(report.previousStart)} ~ {formatTime(report.previousEnd)}
            </p>
          </section>

          <section className="rounded-2xl border border-line bg-panel shadow-[var(--app-shadow-card)]">
            <div className="flex items-center justify-between border-b border-line px-4 py-3">
              <div>
                <h2 className="text-[14px] font-semibold text-ink">数据源</h2>
                <p className="mt-0.5 text-[12px] text-muted">
                  任一来源采集失败时整体结论为「采集不完整」
                </p>
              </div>
              <span className="chip shrink-0">
                已巡检 {report.coverage.inspectedConnections} / {report.coverage.totalConnections}
              </span>
            </div>
            <div className="grid gap-2 p-3 sm:grid-cols-2 xl:grid-cols-4">
              {report.sources.map((source) => (
                <div key={source.id} className="rounded-lg border border-line bg-canvas/40 p-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[12px] font-medium text-ink">{source.label}</span>
                    <span className={`chip shrink-0 ${SOURCE_STATUS_CHIP[source.status]}`}>
                      {SOURCE_STATUS_LABEL[source.status]}
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] leading-4 text-muted">{source.detail}</p>
                  {source.error && (
                    <p className="mt-1 break-all text-[11px] leading-4 text-danger">
                      {source.error}
                    </p>
                  )}
                </div>
              ))}
            </div>
            <div className="border-t border-line px-4 py-2 text-[11px] text-muted">
              未覆盖连接（本周期未被定时巡检尝试）：
              {report.coverage.uncovered.length > 0
                ? report.coverage.uncovered.join('、')
                : '无'}
            </div>
          </section>

          <section className="rounded-2xl border border-line bg-panel shadow-[var(--app-shadow-card)]">
            <div className="border-b border-line px-4 py-3">
              <h2 className="text-[14px] font-semibold text-ink">周期对比</h2>
              <p className="mt-0.5 text-[12px] text-muted">本周期与紧邻的上一等长周期</p>
            </div>
            <div className="overflow-x-auto p-3">
              <table className="w-full border-collapse text-[12px]">
                <thead>
                  <tr>
                    {['指标', '本周期', '上一周期'].map((column) => (
                      <th
                        key={column}
                        className="whitespace-nowrap border-b border-line px-2 py-1.5 text-left font-medium text-muted"
                      >
                        {column}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {[
                    ['巡检运行', report.stats.inspection.runs, report.stats.inspection.previousRuns],
                    [
                      '巡检失败运行',
                      report.stats.inspection.failedRuns,
                      report.stats.inspection.previousFailedRuns
                    ],
                    [
                      '连接级巡检失败',
                      report.stats.inspection.connectionFailures,
                      report.stats.inspection.previousConnectionFailures
                    ],
                    [
                      '巡检异常',
                      report.stats.inspection.anomalies,
                      report.stats.inspection.previousAnomalies
                    ],
                    ['新增故障事件', report.stats.faults.added, report.stats.faults.previousAdded],
                    ['未结束故障', report.stats.faults.open, '—'],
                    ['已恢复故障', report.stats.faults.recovered, '—'],
                    ['告警通知', report.stats.alerts.added, report.stats.alerts.previousAdded],
                    ['未读告警', report.stats.alerts.unread, '—'],
                    [
                      '发布次数',
                      report.stats.releases.total,
                      report.stats.releases.previousTotal
                    ],
                    ['发布失败', report.stats.releases.failed, '—'],
                    ['观察失败或中断', report.stats.releases.observationFailed, '—']
                  ].map(([label, current, previous]) => (
                    <tr key={String(label)} className="hover:bg-panel-soft/60">
                      <td className="border-b border-line/50 px-2 py-1 text-muted">{label}</td>
                      <td className="border-b border-line/50 px-2 py-1 font-mono text-ink">
                        {current}
                      </td>
                      <td className="border-b border-line/50 px-2 py-1 font-mono text-muted">
                        {previous}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <Section
            title="新增异常"
            hint="本周期首次出现，需要优先处理"
            items={report.newItems.length}
            render={() => report.newItems.map((item) => <ItemRow key={item.id} item={item} />)}
          />
          <Section
            title="遗留问题"
            hint="上一周期已存在，本周期仍未解决"
            items={report.ongoingItems.length}
            render={() => report.ongoingItems.map((item) => <ItemRow key={item.id} item={item} />)}
          />
          <Section
            title="已恢复"
            hint="仅在有成功证据时标记恢复"
            items={report.resolvedItems.length}
            render={() =>
              report.resolvedItems.map((item) => <ItemRow key={item.id} item={item} />)
            }
          />
          <Section
            title="待处理项"
            hint="下一班需要跟进的事项"
            items={report.pendingItems.length}
            render={() =>
              report.pendingItems.map((item) => <PendingRow key={item.id} item={item} />)
            }
          />
        </div>
      )}
    </div>
  )
}

function HandoverNotes() {
  const [items,setItems] = useState<import('@shared/api').HandoverNote[]>([])
  const [error,setError] = useState(false)
  const [now,setNow] = useState(Date.now)
  useEffect(() => {
    let mounted = true
    const load = async () => {
      try {
        const rows = await window.api.handover.notes()
        if (mounted) {setItems(rows);setError(false);setNow(Date.now())}
      } catch { if (mounted) setError(true) }
    }
    void load()
    const timer = setInterval(load,60000)
    return () => {mounted = false;clearInterval(timer)}
  },[])
  if (error) return <p className="text-danger">交接事项读取失败，请稍后刷新</p>
  if (!items.length) return null
  return <section className="mt-4 rounded-xl border border-line bg-panel p-4">
    <h2 className="text-section-title">交接待办 · {items.filter(n => !n.confirmedAt).length} 项未确认</h2>
    <div className="max-h-60 overflow-auto">
      {items.map(n => <article key={n.id} className="mt-2 border-t border-line pt-2 text-xs">
        <div className="flex flex-wrap gap-2 text-muted">
          <strong className={n.confirmedAt ? '' : 'text-brand'}>{n.confirmedAt ? '已确认' : '待确认'}</strong>
          <span>连接 {n.connectionId}</span>
          {n.dueAt && <span className={!n.confirmedAt && Date.parse(n.dueAt) <= now ? 'text-danger' : ''}>
            到期 {new Date(n.dueAt).toLocaleString()}</span>}
          {n.evidenceRef && <span>{n.evidenceRef}</span>}
        </div>
        <p className="mt-1 whitespace-pre-wrap break-words text-ink">{n.content}</p>
      </article>)}
    </div>
  </section>
}
