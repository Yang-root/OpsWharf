import { useUiStore } from '../../stores/ui.store'
import { AlertCircle, Loader2, RefreshCw, TrendingUp } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import type { AlertNotification, ScheduledRunRecord } from '@shared/api'
import {
  DEFAULT_TREND_DAYS,
  TREND_DAYS_OPTIONS,
  scopedRuns, scopedAlerts,
  buildAlertTrend,
  buildRunTrend,
  parseTrendDays,
  type TrendDays
} from '../../lib/trend-data'
import { TrendChart } from './TrendChart'

const DAYS_KEY = 'ops:trends-days:v1'

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function readDays(): TrendDays {
  if (typeof localStorage === 'undefined') return DEFAULT_TREND_DAYS
  return parseTrendDays(localStorage.getItem(DAYS_KEY))
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-2xl border border-line bg-panel shadow-[var(--app-shadow-card)] px-3 py-2">
      <p className="text-[12px] text-muted">{label}</p>
      <p className="mt-0.5 text-[16px] font-semibold tabular-nums text-ink">{value}</p>
      {hint && <p className="mt-0.5 text-[12px] text-muted">{hint}</p>}
    </div>
  )
}

function EmptyPanel({ title, hint }: { title: string; hint: string }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-1 text-center">
      <p className="text-[12px] text-muted">{title}</p>
      <p className="text-[12px] text-muted">{hint}</p>
    </div>
  )
}

export function TrendsView() {
  const dest = useUiStore(s => s.destination)
  const scope = dest?.section === 'scope' ? dest : undefined
  const [days, setDays] = useState<TrendDays>(readDays)
  const [runs, setRuns] = useState<ScheduledRunRecord[]>([])
  const [notifications, setNotifications] = useState<AlertNotification[]>([])
  const [unreadCount, setUnreadCount] = useState(0)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [refreshedAt, setRefreshedAt] = useState<string | null>(null)

  async function load(): Promise<void> {
    setLoading(true)
    setError(null)
    const [runResult, alertResult] = await Promise.allSettled([
      window.api.scheduled.runs({ limit: 200 }),
      window.api.alerts.notifications({ limit: 200 })
    ])

    const errors: string[] = []
    if (runResult.status === 'fulfilled') {
      setRuns(scope ? scopedRuns(runResult.value,scope.connectionIds) : runResult.value)
    } else {
      errors.push(`任务运行记录加载失败：${messageOf(runResult.reason)}`)
    }
    if (alertResult.status === 'fulfilled') {
      const items = scope ? scopedAlerts(alertResult.value.items,scope.connectionIds) : alertResult.value.items
      setNotifications(items)
      setUnreadCount(scope ? items.filter(a => !a.read).length : alertResult.value.unreadCount)
    } else {
      errors.push(`告警通知加载失败：${messageOf(alertResult.reason)}`)
    }

    setError(errors.length > 0 ? errors.join('；') : null)
    setRefreshedAt(new Date().toISOString())
    setLoading(false)
  }

  useEffect(() => {
    setRuns([])
    setNotifications([])
    setUnreadCount(0)
    setDays(scope?.days ?? readDays())
    void load()
  }, [scope])

  const runTrend = useMemo(() => buildRunTrend(runs, days), [runs, days])
  const alertTrend = useMemo(() => buildAlertTrend(notifications, days), [notifications, days])

  function changeDays(next: TrendDays): void {
    setDays(next)
    try {
      localStorage.setItem(DAYS_KEY, String(next))
    } catch {
      // 隐私模式或容量不足时只保留当前会话
    }
  }

  const initialLoading = loading && refreshedAt === null

  return (
    <div className="mx-auto w-full max-w-[1240px] p-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="brand-tile h-11 w-11 rounded-2xl">
            <TrendingUp size={18} />
          </span>
          <div>
            <h1 className="text-page-title text-ink">趋势</h1>
            {scope && <p className="text-xs text-brand">任务范围 · {scope.connectionIds.length} 个连接 · 仅统计完整授权批次</p>}
            <p className="mt-0.5 text-[12px] text-muted">
              定时任务运行与告警通知的按天走势；数据来自本机最近 200 条记录。
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex items-center gap-0.5 rounded-md border border-line bg-panel-soft p-0.5">
            {TREND_DAYS_OPTIONS.map((option) => {
              const active = option === days
              return (
                <button
                  key={option}
                  type="button"
                  onClick={() => changeDays(option)}
                  className={`h-7 rounded px-2 text-[12px] transition-colors ${
                    active ? 'bg-panel text-brand shadow-sm' : 'text-muted hover:text-ink'
                  }`}
                >
                  近 {option} 天
                </button>
              )
            })}
          </div>
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading}
            className="btn btn-secondary h-8 px-3 text-[12px]"
          >
            <RefreshCw size={12} className={loading ? 'animate-spin' : undefined} />
            刷新
          </button>
        </div>
      </header>

      <div className="mt-2 flex flex-wrap items-center gap-2 text-[12px] text-muted">
        <span>按本地自然日统计</span>
        {refreshedAt && (
          <span>· 更新于 {new Date(refreshedAt).toLocaleTimeString('zh-CN', { hour12: false })}</span>
        )}
      </div>

      {error && (
        <div className="mt-4 flex items-start gap-2 rounded-lg border border-danger/25 bg-danger/10 px-3 py-2 text-[12px] text-danger">
          <AlertCircle size={12} className="mt-0.5 shrink-0" />
          <span className="min-w-0">{error}</span>
        </div>
      )}

      {initialLoading ? (
        <p className="mt-10 flex items-center justify-center gap-1.5 text-[12px] text-muted">
          <Loader2 size={12} className="animate-spin" />
          加载趋势数据…
        </p>
      ) : (
        <>
          <div className="mt-5 grid grid-cols-2 gap-3 md:grid-cols-5">
            <Stat label="运行总数" value={String(runTrend.total)} hint={`近 ${days} 天`} />
            <Stat
              label="成功率"
              value={`${runTrend.successRate}%`}
              hint={`${runTrend.success} 次成功`}
            />
            <Stat
              label="失败运行"
              value={String(runTrend.failed)}
              hint={`${runTrend.skipped} 次跳过`}
            />
            <Stat
              label="告警总数"
              value={String(alertTrend.total)}
              hint={`严重 ${alertTrend.critical} 条`}
            />
            <Stat label="未读通知" value={String(unreadCount)} hint="当前未读" />
          </div>

          <div className="mt-4 grid gap-4 xl:grid-cols-2">
            <section className="overflow-hidden rounded-2xl border border-line bg-panel shadow-[var(--app-shadow-card)]">
              <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
                <div>
                  <h2 className="text-[14px] font-semibold text-ink">任务运行趋势</h2>
                  <p className="mt-0.5 text-[12px] text-muted">按运行状态统计每日次数</p>
                </div>
                <span className="chip chip-brand shrink-0">{runTrend.total} 次</span>
              </div>
              <div className="h-[300px] p-3">
                {runTrend.total === 0 ? (
                  <EmptyPanel
                    title="暂无运行记录"
                    hint="定时任务执行后会在此显示趋势"
                  />
                ) : (
                  <TrendChart labels={runTrend.labels} series={runTrend.series} />
                )}
              </div>
            </section>

            <section className="overflow-hidden rounded-2xl border border-line bg-panel shadow-[var(--app-shadow-card)]">
              <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
                <div>
                  <h2 className="text-[14px] font-semibold text-ink">告警趋势</h2>
                  <p className="mt-0.5 text-[12px] text-muted">按严重级别统计每日通知数</p>
                </div>
                <span className="chip shrink-0">{alertTrend.total} 条</span>
              </div>
              <div className="h-[300px] p-3">
                {alertTrend.total === 0 ? (
                  <EmptyPanel
                    title="暂无告警通知"
                    hint="巡检命中阈值规则后会在此显示趋势"
                  />
                ) : (
                  <TrendChart labels={alertTrend.labels} series={alertTrend.series} />
                )}
              </div>
            </section>
          </div>
        </>
      )}
    </div>
  )
}
