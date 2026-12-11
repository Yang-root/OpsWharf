import { createPortal } from 'react-dom'
import {
  AlertCircle,
  ChevronDown,
  ChevronRight,
  Layers,
  Loader2,
  RefreshCw,
  X
} from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import type {
  AlertCorrelationEvent,
  AlertCorrelationPriority,
  AlertCorrelationReport,
  AlertCorrelationSource,
  AlertCorrelationSourceId,
  FaultEventStatus
} from '@shared/api'
import {
  ALERT_SEVERITY_META,
  describeAlertCondition,
  formatAlertValue
} from '@shared/alert-meta'

const WINDOW_OPTIONS = [15, 30, 60, 120]
const LOOKBACK_OPTIONS = [12, 24, 72]

const PRIORITY_META: Record<AlertCorrelationPriority, { label: string; chip: string }> = {
  P0: { label: 'P0 立即处理', chip: 'chip-danger' },
  P1: { label: 'P1 高', chip: 'chip-warn' },
  P2: { label: 'P2 中', chip: 'chip-brand' },
  P3: { label: 'P3 低', chip: 'chip-info' }
}

const SOURCE_LABEL: Record<AlertCorrelationSourceId, string> = {
  notifications: '告警通知',
  fault: '故障事件',
  release: '发布记录'
}

const SOURCE_STATUS_CHIP: Record<AlertCorrelationSource['status'], string> = {
  ok: 'chip-success',
  empty: 'chip-info',
  failed: 'chip-danger'
}

const SOURCE_STATUS_LABEL: Record<AlertCorrelationSource['status'], string> = {
  ok: '已采集',
  empty: '无数据',
  failed: '采集失败'
}

const FAULT_STATUS_LABEL: Record<FaultEventStatus, string> = {
  open: '待处理',
  diagnosing: '诊断中',
  'waiting-confirm': '等待确认',
  recovering: '恢复中',
  verifying: '验证中',
  recovered: '已恢复',
  failed: '处理失败',
  stopped: '已停止',
  interrupted: '已中断'
}

function formatTime(iso: string): string {
  const time = new Date(iso)
  return Number.isNaN(time.getTime()) ? iso : time.toLocaleString()
}

function EventCard({
  event,
  expanded,
  onToggle
}: {
  event: AlertCorrelationEvent
  expanded: boolean
  onToggle: () => void
}) {
  const priority = PRIORITY_META[event.priority]
  return (
    <div className="rounded-lg border border-line bg-canvas/40 px-3 py-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className={`chip shrink-0 ${priority.chip}`}>{priority.label}</span>
        <span className={`chip shrink-0 ${event.severity === 'critical' ? 'chip-danger' : 'chip-warn'}`}>
          {ALERT_SEVERITY_META[event.severity].label}
        </span>
        <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-ink">
          {event.ruleName || '未命名规则'}
        </span>
        {event.independent ? (
          <span className="chip shrink-0">独立</span>
        ) : (
          <span className="chip chip-brand shrink-0">
            {event.count > 1 ? `合并 ${event.count} 条` : '单条'}
          </span>
        )}
        <span className="shrink-0 font-mono text-[11px] text-muted">
          {formatTime(event.lastAt)}
        </span>
      </div>

      <p className="mt-1 text-[12px] leading-4 text-ink/90">{event.message}</p>
      <p className="mt-1 text-[12px] leading-4 text-muted">{event.impact}</p>

      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-muted">
        <span className="chip shrink-0">{event.templateName}</span>
        {event.connectionName && <span className="chip shrink-0">连接：{event.connectionName}</span>}
        {event.taskName && <span className="chip shrink-0">任务：{event.taskName}</span>}
        <span className="truncate font-mono">
          {describeAlertCondition(event.metric, event.operator, event.threshold)}
        </span>
      </div>

      {event.faults.length > 0 && (
        <div className="mt-1.5 space-y-1 rounded-md border border-line/70 bg-panel/50 px-2 py-1.5">
          <p className="text-[11px] font-medium text-muted">关联故障事件</p>
          {event.faults.map((fault) => (
            <div key={fault.id} className="flex items-center gap-1.5 text-[11px]">
              <span className="chip shrink-0">{FAULT_STATUS_LABEL[fault.status]}</span>
              <span className="min-w-0 flex-1 truncate text-ink/85">{fault.title}</span>
              <span className="shrink-0 font-mono text-muted">{formatTime(fault.updatedAt)}</span>
            </div>
          ))}
        </div>
      )}

      {event.releases.length > 0 && (
        <div className="mt-1.5 space-y-1 rounded-md border border-line/70 bg-panel/50 px-2 py-1.5">
          <p className="text-[11px] font-medium text-muted">近期发布（可能相关）</p>
          {event.releases.map((release) => (
            <div key={release.id} className="flex items-center gap-1.5 text-[11px]">
              <span className={`chip shrink-0 ${release.failed ? 'chip-danger' : 'chip-success'}`}>
                {release.failed ? '失败' : '成功'}
              </span>
              <span className="min-w-0 flex-1 truncate text-ink/85">
                {release.applicationName} {release.imageTag}
              </span>
              <span className="shrink-0 font-mono text-muted">{formatTime(release.startedAt)}</span>
            </div>
          ))}
        </div>
      )}

      {event.notes.length > 0 && (
        <ul className="mt-1.5 space-y-0.5 text-[11px] leading-4 text-muted/90">
          {event.notes.map((note) => (
            <li key={note}>· {note}</li>
          ))}
        </ul>
      )}

      <button
        type="button"
        onClick={onToggle}
        className="btn btn-ghost mt-1 h-6 px-1.5 text-[12px]"
      >
        {expanded ? <ChevronDown size={10} /> : <ChevronRight size={10} />}
        原始告警 {event.count} 条
      </button>

      {expanded && (
        <div className="mt-1 space-y-1 rounded-md border border-line/70 bg-panel/60 px-2 py-1.5">
          {event.notifications.map((item) => (
            <div key={item.id} className="flex items-start gap-1.5 text-[11px] leading-4">
              <span className="shrink-0 font-mono text-muted">{formatTime(item.createdAt)}</span>
              <span className="min-w-0 flex-1 break-all text-ink/85">{item.message}</span>
              <span className="shrink-0 font-mono text-brand">
                {formatAlertValue(event.metric, item.value)}
              </span>
              {!item.read && <span className="chip chip-brand shrink-0">未读</span>}
            </div>
          ))}
          <p className="pt-0.5 text-[11px] text-muted/70">
            降噪只做聚合展示，原始通知仍保留在站内通知列表，不会被删除或标记已读。
          </p>
        </div>
      )}
    </div>
  )
}

export function AlertCorrelationDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [windowMinutes, setWindowMinutes] = useState(30)
  const [lookbackHours, setLookbackHours] = useState(24)
  const [report, setReport] = useState<AlertCorrelationReport | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [expandedId, setExpandedId] = useState<string | null>(null)

  const load = useCallback(async (hours: number, minutes: number) => {
    setLoading(true)
    setError(null)
    setExpandedId(null)
    try {
      setReport(await window.api.alerts.correlate({ lookbackHours: hours, windowMinutes: minutes }))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (open) void load(lookbackHours, windowMinutes)
    // 打开或切换窗口/回看时重新计算；关闭时不请求
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, lookbackHours, windowMinutes, load])

  if (!open) return null

  return createPortal(
    <div className="dialog-backdrop" onMouseDown={onClose}>
      <div
        className="dialog-panel w-[900px] max-w-full"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-line px-6 py-4">
          <div className="flex items-start gap-3">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-brand-soft text-brand">
              <Layers size={16} />
            </span>
            <div>
              <h2 className="text-[14px] font-semibold tracking-tight text-ink">告警关联分析</h2>
              <p className="mt-0.5 text-[12px] text-muted">
                同规则同目标在窗口内合并为事件，关联同连接故障与近期发布；只读分析，不修改通知。
              </p>
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="关闭" className="icon-btn -mr-1 -mt-1">
            <X size={15} />
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 border-b border-line px-6 py-2.5">
          <span className="text-[12px] text-muted">聚合窗口</span>
          {WINDOW_OPTIONS.map((minutes) => (
            <button
              key={minutes}
              type="button"
              onClick={() => setWindowMinutes(minutes)}
              disabled={loading}
              className={`btn h-6 px-2 text-[12px] ${
                windowMinutes === minutes ? 'btn-secondary' : 'btn-ghost'
              }`}
            >
              {minutes} 分钟
            </button>
          ))}
          <span className="ml-2 text-[12px] text-muted">回看</span>
          {LOOKBACK_OPTIONS.map((hours) => (
            <button
              key={hours}
              type="button"
              onClick={() => setLookbackHours(hours)}
              disabled={loading}
              className={`btn h-6 px-2 text-[12px] ${
                lookbackHours === hours ? 'btn-secondary' : 'btn-ghost'
              }`}
            >
              {hours} 小时
            </button>
          ))}
          <button
            type="button"
            onClick={() => void load(lookbackHours, windowMinutes)}
            disabled={loading}
            className="btn btn-ghost ml-auto h-6 px-2 text-[12px]"
          >
            {loading ? <Loader2 size={11} className="animate-spin" /> : <RefreshCw size={11} />}
            刷新
          </button>
        </div>

        <div className="max-h-[calc(100vh-240px)] overflow-y-auto px-6 py-4">
          {error && (
            <div className="mb-3 flex items-start gap-2 rounded-lg border border-danger/25 bg-danger/10 px-3 py-2 text-[12px] text-danger">
              <AlertCircle size={12} className="mt-0.5 shrink-0" />
              <span className="min-w-0">{error}</span>
            </div>
          )}

          {!report && loading && (
            <p className="flex items-center justify-center gap-1.5 py-10 text-[12px] text-muted">
              <Loader2 size={12} className="animate-spin" />
              正在聚合告警通知…
            </p>
          )}

          {report && (
            <div className="space-y-3">
              <section className="rounded-lg border border-line bg-canvas/40 px-3 py-2">
                <p className="text-[12px] font-medium text-ink">{report.headline}</p>
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px]">
                  <span className="chip">通知 {report.stats.notifications}</span>
                  <span className="chip">事件 {report.stats.events}</span>
                  <span className="chip">合并 {report.stats.deduped}</span>
                  <span className={`chip ${report.stats.independent > 0 ? 'chip-brand' : ''}`}>
                    独立 {report.stats.independent}
                  </span>
                  <span className={`chip ${report.stats.p0 > 0 ? 'chip-danger' : ''}`}>
                    P0 {report.stats.p0}
                  </span>
                  <span className="chip">关联未结束故障 {report.stats.activeFaults}</span>
                  <span className="chip">失败发布 {report.stats.failedReleases}</span>
                  {report.truncated && <span className="chip chip-warn">事件已截断</span>}
                  <span className="font-mono text-muted">
                    {formatTime(report.generatedAt)} · {report.windowMinutes} 分钟窗口 /
                    回看 {report.lookbackHours} 小时
                  </span>
                </div>
              </section>

              <section className="grid gap-2 sm:grid-cols-3">
                {report.sources.map((source) => (
                  <div key={source.id} className="rounded-lg border border-line bg-canvas/40 p-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[12px] font-medium text-ink">
                        {SOURCE_LABEL[source.id]}
                      </span>
                      <span className={`chip shrink-0 ${SOURCE_STATUS_CHIP[source.status]}`}>
                        {SOURCE_STATUS_LABEL[source.status]}
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] leading-4 text-muted">{source.detail}</p>
                    {source.error && (
                      <p className="mt-0.5 break-all text-[11px] leading-4 text-danger">
                        {source.error}
                      </p>
                    )}
                  </div>
                ))}
              </section>

              {report.events.length === 0 ? (
                <div className="rounded-lg border border-dashed border-line px-4 py-8 text-center">
                  <p className="text-[12px] text-ink">没有可分析的告警事件</p>
                  <p className="mt-1 text-[12px] leading-4 text-muted">
                    回看窗口内没有告警通知，或通知已被清空；这不代表系统未发生故障。
                  </p>
                </div>
              ) : (
                <div className="space-y-2">
                  {report.events.map((event) => (
                    <EventCard
                      key={event.id}
                      event={event}
                      expanded={expandedId === event.id}
                      onToggle={() =>
                        setExpandedId((current) => (current === event.id ? null : event.id))
                      }
                    />
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  )
}
