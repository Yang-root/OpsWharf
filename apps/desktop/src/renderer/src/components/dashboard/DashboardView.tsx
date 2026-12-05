import { AlertCircle, CheckCircle2, LayoutGrid, Loader2, RefreshCw, X } from 'lucide-react'
import { useEffect } from 'react'
import { useDashboardStore } from '../../stores/dashboard.store'
import { useUiStore } from '../../stores/ui.store'
import { DashboardCard } from './DashboardCard'

const REFRESH_OPTIONS = [
  { value: 0, label: '自动刷新：关闭' },
  { value: 60, label: '每分钟' },
  { value: 300, label: '每 5 分钟' },
  { value: 900, label: '每 15 分钟' },
  { value: 1800, label: '每 30 分钟' }
]

export function DashboardView() {
  const widgets = useDashboardStore((s) => s.widgets)
  const runtimes = useDashboardStore((s) => s.runtimes)
  const refreshIntervalSeconds = useDashboardStore((s) => s.refreshIntervalSeconds)
  const loaded = useDashboardStore((s) => s.loaded)
  const loading = useDashboardStore((s) => s.loading)
  const refreshingAll = useDashboardStore((s) => s.refreshingAll)
  const error = useDashboardStore((s) => s.error)
  const notice = useDashboardStore((s) => s.notice)
  const load = useDashboardStore((s) => s.load)
  const refreshAll = useDashboardStore((s) => s.refreshAll)
  const refreshPending = useDashboardStore((s) => s.refreshPending)
  const setRefreshInterval = useDashboardStore((s) => s.setRefreshInterval)
  const clearNotice = useDashboardStore((s) => s.clearNotice)
  const setView = useUiStore((s) => s.setView)

  useEffect(() => {
    void load()
  }, [load])

  // 打开视图后补齐尚未加载的卡片；新建卡片也会触发一次
  useEffect(() => {
    if (!loaded || widgets.length === 0) return
    void refreshPending()
  }, [loaded, widgets.length, refreshPending])

  // 自动刷新仅在仪表盘视图打开期间运行
  useEffect(() => {
    if (!loaded || refreshIntervalSeconds <= 0) return
    const timer = window.setInterval(() => {
      void refreshAll()
    }, refreshIntervalSeconds * 1000)
    return () => window.clearInterval(timer)
  }, [loaded, refreshIntervalSeconds, refreshAll])

  return (
    <div className="mx-auto w-full max-w-[1440px] p-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-brand-soft text-brand">
            <LayoutGrid size={18} />
          </span>
          <div>
            <h1 className="text-[18px] font-semibold tracking-tight text-ink">仪表盘</h1>
            <p className="mt-0.5 text-[12px] text-muted">
              集中查看收藏的只读查询图表；支持手动刷新与自动刷新，配置保存在本机。
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <select
            value={String(refreshIntervalSeconds)}
            onChange={(event) => void setRefreshInterval(Number(event.target.value))}
            className="field h-8 px-2 text-[12px]"
            title="自动刷新间隔"
          >
            {REFRESH_OPTIONS.map((option) => (
              <option key={option.value} value={String(option.value)}>
                {option.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => void refreshAll()}
            disabled={refreshingAll || widgets.length === 0}
            className="btn btn-secondary h-8 px-3 text-[12px]"
          >
            <RefreshCw size={12} className={refreshingAll ? 'animate-spin' : undefined} />
            刷新全部
          </button>
        </div>
      </header>

      <div className="mt-3 flex items-center gap-2 text-[12px] text-muted">
        <span className="chip chip-brand">{widgets.length} 张卡片</span>
        <span>
          自动刷新：
          {refreshIntervalSeconds === 0 ? '关闭' : `${refreshIntervalSeconds / 60} 分钟`}
        </span>
        <span className="text-muted">最多 12 张 · 仅仪表盘打开时运行</span>
      </div>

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

      {loading && !loaded ? (
        <p className="mt-10 flex items-center justify-center gap-1.5 text-[12px] text-muted">
          <Loader2 size={12} className="animate-spin" />
          加载仪表盘…
        </p>
      ) : widgets.length === 0 ? (
        <div className="mt-10 rounded-xl border border-dashed border-line bg-panel/60 px-6 py-12 text-center">
          <div className="mx-auto grid h-10 w-10 place-items-center rounded-xl bg-panel-soft text-muted">
            <LayoutGrid size={18} />
          </div>
          <p className="mt-3 text-[12px] font-medium text-ink">仪表盘还没有卡片</p>
          <p className="mt-1 text-[12px] leading-5 text-muted">
            在 SQL 结果中切到图表视图，点击工具栏「收藏」即可加入仪表盘。
          </p>
          <button
            type="button"
            onClick={() => setView('workbench')}
            className="btn btn-secondary mt-3 h-7 px-2.5 text-[12px]"
          >
            去工作台
          </button>
        </div>
      ) : (
        <div className="mt-5 grid gap-4 xl:grid-cols-2 2xl:grid-cols-3">
          {widgets.map((widget, index) => (
            <DashboardCard
              key={widget.id}
              widget={widget}
              runtime={runtimes[widget.id]}
              canMoveUp={index > 0}
              canMoveDown={index < widgets.length - 1}
            />
          ))}
        </div>
      )}
    </div>
  )
}
