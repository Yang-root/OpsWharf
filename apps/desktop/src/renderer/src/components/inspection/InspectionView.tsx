import {
  AlertCircle,
  CheckCircle2,
  ClipboardCheck,
  Database,
  FileJson,
  FileText,
  Layers,
  Loader2,
  Play,
  Server,
  ShieldCheck,
  X
} from 'lucide-react'
import { useEffect } from 'react'
import type {
  InspectionContainerHealth,
  InspectionReportItem,
  InspectionType,
  QueryCell,
  SshMetrics
} from '@shared/api'
import { useConnectionStore } from '../../stores/connection.store'
import {
  INSPECTION_MAX_CONNECTIONS,
  useInspectionStore
} from '../../stores/inspection.store'

const TYPE_ORDER: InspectionType[] = ['mysql', 'postgres', 'redis', 'ssh']

const TYPE_LABEL: Record<InspectionType, string> = {
  mysql: 'MySQL',
  postgres: 'PostgreSQL',
  redis: 'Redis',
  ssh: 'SSH'
}

const TYPE_ICON: Record<InspectionType, typeof Database> = {
  mysql: Database,
  postgres: Database,
  redis: Layers,
  ssh: Server
}

function formatBytes(value: number | null): string {
  if (value === null || value < 0) return '—'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let size = value
  let unit = 0
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024
    unit += 1
  }
  return `${size.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`
}

function formatPercent(used: number | null, total: number | null): string {
  if (used === null || total === null || total <= 0) return '—'
  return `${((used / total) * 100).toFixed(1)}%`
}

function formatUptime(seconds: number | null): string {
  if (seconds === null || seconds < 0) return '—'
  const days = Math.floor(seconds / 86400)
  const hours = Math.floor((seconds % 86400) / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  if (days > 0) return `${days} 天 ${hours} 小时`
  if (hours > 0) return `${hours} 小时 ${minutes} 分钟`
  return `${minutes} 分钟`
}

function MetricsView({ metrics }: { metrics: SshMetrics }) {
  const rows: [string, string][] = [
    [
      '负载 (1/5/15m)',
      `${metrics.load1 ?? '—'} / ${metrics.load5 ?? '—'} / ${metrics.load15 ?? '—'}`
    ],
    ['CPU 核数', metrics.cpuCount === null ? '—' : String(metrics.cpuCount)],
    [
      '内存',
      `${formatBytes(metrics.memoryUsed)} / ${formatBytes(metrics.memoryTotal)}（${formatPercent(
        metrics.memoryUsed,
        metrics.memoryTotal
      )}）`
    ],
    [
      '磁盘',
      `${formatBytes(metrics.diskUsed)} / ${formatBytes(metrics.diskTotal)}（${formatPercent(
        metrics.diskUsed,
        metrics.diskTotal
      )}）`
    ],
    ['运行时长', formatUptime(metrics.uptimeSeconds)],
    [
      '累计流量',
      `接收 ${formatBytes(metrics.netRxBytes)} · 发送 ${formatBytes(metrics.netTxBytes)}`
    ]
  ]

  return (
    <div className="grid gap-1.5 sm:grid-cols-2">
      {rows.map(([label, value]) => (
        <div
          key={label}
          className="flex items-baseline justify-between gap-2 rounded-md bg-panel px-2 py-1.5"
        >
          <span className="shrink-0 text-[12px] text-muted">{label}</span>
          <span className="min-w-0 truncate font-mono text-[12px] text-ink">{value}</span>
        </div>
      ))}
    </div>
  )
}

function ResultTable({
  columns,
  rows
}: {
  columns: string[]
  rows: (QueryCell | string)[][]
}) {
  return (
    <div className="max-h-64 overflow-auto rounded-lg border border-line">
      <table className="w-full border-collapse text-[12px]">
        <thead className="sticky top-0 z-10 bg-panel-soft">
          <tr>
            {columns.map((column, index) => (
              <th
                key={`${column}-${index}`}
                className="whitespace-nowrap border-b border-line px-2 py-1.5 text-left font-medium text-muted"
              >
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td
                colSpan={Math.max(1, columns.length)}
                className="px-2 py-4 text-center text-muted"
              >
                无数据
              </td>
            </tr>
          ) : (
            rows.map((row, rowIndex) => (
              <tr key={rowIndex} className="hover:bg-panel-soft/60">
                {row.map((cell, cellIndex) => {
                  const text = cell === null ? 'NULL' : String(cell)
                  return (
                    <td
                      key={cellIndex}
                      title={text}
                      className="max-w-72 truncate whitespace-nowrap border-b border-line/50 px-2 py-1 font-mono text-ink/85"
                    >
                      {text}
                    </td>
                  )
                })}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  )
}

const CONTAINER_HEALTH_LABEL: Record<InspectionContainerHealth['health'], string> = {
  healthy: '健康',
  unhealthy: '不健康',
  starting: '启动中',
  none: '无检查'
}

function ContainerTable({ containers }: { containers: InspectionContainerHealth[] }) {
  if (containers.length === 0) {
    return <p className="text-[12px] text-muted">未发现容器</p>
  }

  return (
    <div className="max-h-64 overflow-auto rounded-lg border border-line">
      <table className="w-full border-collapse text-[12px]">
        <thead className="sticky top-0 z-10 bg-panel-soft">
          <tr>
            {['容器', '状态', '健康', '项目 / 服务', '镜像'].map((column) => (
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
          {containers.map((container) => {
            const danger =
              container.health === 'unhealthy' ||
              container.state === 'exited' ||
              container.state === 'dead'
            const warn = container.state === 'restarting'
            return (
              <tr
                key={container.id}
                className={
                  danger ? 'bg-danger/10 text-danger' : warn ? 'bg-warn/10 text-warn' : 'hover:bg-panel-soft/60'
                }
              >
                <td className="max-w-48 truncate whitespace-nowrap border-b border-line/50 px-2 py-1 font-mono">
                  <span title={container.id}>{container.name}</span>
                </td>
                <td className="whitespace-nowrap border-b border-line/50 px-2 py-1 font-mono">
                  {container.state}
                </td>
                <td className="whitespace-nowrap border-b border-line/50 px-2 py-1">
                  {CONTAINER_HEALTH_LABEL[container.health] ?? container.health}
                </td>
                <td className="max-w-48 truncate whitespace-nowrap border-b border-line/50 px-2 py-1 font-mono">
                  {[container.project, container.service].filter(Boolean).join(' / ') || '—'}
                </td>
                <td
                  className="max-w-64 truncate whitespace-nowrap border-b border-line/50 px-2 py-1 font-mono"
                  title={container.image}
                >
                  {container.image}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

function ReportItem({ item }: { item: InspectionReportItem }) {
  return (
    <details
      open={!item.ok}
      className="overflow-hidden rounded-lg border border-line bg-canvas/40"
    >
      <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 transition-colors hover:bg-panel-soft/60">
        {item.ok ? (
          <CheckCircle2 size={12} className="shrink-0 text-success" />
        ) : (
          <AlertCircle size={12} className="shrink-0 text-danger" />
        )}
        <span className="min-w-0 flex-1 truncate text-[12px] text-ink">{item.name}</span>
        <span className="chip shrink-0">{TYPE_LABEL[item.type]}</span>
        <span className="shrink-0 font-mono text-[12px] text-muted">{item.durationMs}ms</span>
        {!item.ok && (
          <span className="max-w-[220px] shrink-0 truncate text-[12px] text-danger">
            {item.error}
          </span>
        )}
      </summary>

      <div className="border-t border-line px-3 py-2">
        {!item.ok && (
          <p className="rounded-md border border-danger/25 bg-danger/10 px-2 py-1.5 text-[12px] text-danger">
            {item.error ?? '执行失败'}
          </p>
        )}

        {item.ok && item.query && (
          <div className="space-y-1.5">
            <ResultTable columns={item.query.columns} rows={item.query.rows} />
            <p className="text-[12px] text-muted">
              共 {item.query.rowCount} 行
              {item.query.truncated ? ' · 已截断' : ''}
            </p>
          </div>
        )}

        {item.ok && item.redis && (
          <ResultTable columns={item.redis.columns} rows={item.redis.rows} />
        )}

        {item.ok && item.metrics && <MetricsView metrics={item.metrics} />}

        {item.containerSample && <p className="mb-2 text-[12px] text-muted">
          Docker ps · {new Date(item.containerSample.collectedAt).toLocaleString()} · 连接修订 {item.containerSample.targetRevision}
          {item.containerSample.missing && <span className="text-warn"> · {item.containerSample.missing}</span>}
        </p>}
        {item.ok && item.containers && <ContainerTable containers={item.containers} />}
      </div>
    </details>
  )
}

export function InspectionView() {
  const connections = useConnectionStore((s) => s.items)
  const connectionsLoaded = useConnectionStore((s) => s.loaded)
  const loadConnections = useConnectionStore((s) => s.load)

  const templates = useInspectionStore((s) => s.templates)
  const templatesLoaded = useInspectionStore((s) => s.templatesLoaded)
  const templateId = useInspectionStore((s) => s.templateId)
  const selectedIds = useInspectionStore((s) => s.selectedIds)
  const running = useInspectionStore((s) => s.running)
  const error = useInspectionStore((s) => s.error)
  const notice = useInspectionStore((s) => s.notice)
  const report = useInspectionStore((s) => s.report)
  const loadTemplates = useInspectionStore((s) => s.loadTemplates)
  const selectTemplate = useInspectionStore((s) => s.selectTemplate)
  const toggleConnection = useInspectionStore((s) => s.toggleConnection)
  const setSelectedIds = useInspectionStore((s) => s.setSelectedIds)
  const run = useInspectionStore((s) => s.run)
  const exportReport = useInspectionStore((s) => s.exportReport)
  const clearNotice = useInspectionStore((s) => s.clearNotice)

  useEffect(() => {
    void loadConnections()
    void loadTemplates()
  }, [loadConnections, loadTemplates])

  const activeTemplate = templates.find((item) => item.id === templateId) ?? null
  const candidates = activeTemplate
    ? connections.filter((item) => item.type === activeTemplate.type)
    : []
  const selectedSet = new Set(selectedIds)
  const allSelected = candidates.length > 0 && candidates.every((item) => selectedSet.has(item.id))

  const groups = TYPE_ORDER.map((type) => ({
    type,
    items: templates.filter((item) => item.type === type)
  })).filter((group) => group.items.length > 0)

  function toggleAll(): void {
    if (allSelected) {
      setSelectedIds([])
      return
    }
    setSelectedIds(candidates.map((item) => item.id))
  }

  return (
    <div className="mx-auto w-full max-w-[1180px] p-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-brand-soft text-brand">
            <ClipboardCheck size={18} />
          </span>
          <div>
            <h1 className="text-[18px] font-semibold tracking-tight text-ink">巡检中心</h1>
            <p className="mt-0.5 text-[12px] text-muted">
              内置只读模板，批量执行并汇总报告；不执行任何写操作或自定义命令。
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1">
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

      <div className="mt-5 grid gap-4 xl:grid-cols-[320px_minmax(0,1fr)]">
        <section className="rounded-xl border border-line bg-panel shadow-[var(--app-shadow-card)]">
          <div className="flex items-center justify-between border-b border-line px-4 py-3">
            <div>
              <h2 className="text-[14px] font-semibold text-ink">巡检模板</h2>
              <p className="mt-0.5 text-[12px] text-muted">由主进程内置，界面不可编辑</p>
            </div>
            <span className="chip chip-brand shrink-0">{templates.length}</span>
          </div>

          <div className="p-2">
            {!templatesLoaded && (
              <p className="flex items-center justify-center gap-1.5 px-2 py-6 text-[12px] text-muted">
                <Loader2 size={11} className="animate-spin" />
                加载模板…
              </p>
            )}

            {templatesLoaded && groups.length === 0 && (
              <p className="px-2 py-6 text-center text-[12px] text-muted">暂无可用模板</p>
            )}

            {groups.map((group) => {
              const Icon = TYPE_ICON[group.type]
              return (
                <div key={group.type} className="mb-2 last:mb-0">
                  <p className="flex items-center gap-1.5 px-1.5 pb-1 pt-1.5 text-[12px] font-medium uppercase tracking-wide text-muted">
                    <Icon size={10} />
                    {TYPE_LABEL[group.type]}
                  </p>
                  <div className="space-y-0.5">
                    {group.items.map((item) => {
                      const active = item.id === templateId
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => selectTemplate(item.id)}
                          disabled={running}
                          className={`w-full rounded-lg border px-2.5 py-1.5 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                            active
                              ? 'border-brand/45 bg-brand-soft/50'
                              : 'border-transparent hover:bg-panel-soft'
                          }`}
                        >
                          <span className="flex items-center gap-1.5">
                            <span
                              className={`min-w-0 flex-1 truncate text-[12px] ${
                                active ? 'font-medium text-brand' : 'text-ink'
                              }`}
                            >
                              {item.name}
                            </span>
                            {active && <CheckCircle2 size={11} className="shrink-0 text-brand" />}
                          </span>
                          <span className="mt-0.5 block text-[12px] leading-4 text-muted">
                            {item.description}
                          </span>
                        </button>
                      )
                    })}
                  </div>
                </div>
              )
            })}
          </div>
        </section>

        <div className="min-w-0 space-y-4">
          <section className="rounded-xl border border-line bg-panel shadow-[var(--app-shadow-card)]">
            <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
              <div className="min-w-0">
                <h2 className="text-[14px] font-semibold text-ink">目标连接</h2>
                <p className="mt-0.5 truncate text-[12px] text-muted">
                  {activeTemplate
                    ? `${TYPE_LABEL[activeTemplate.type]} · 已选 ${selectedIds.length} / ${INSPECTION_MAX_CONNECTIONS}`
                    : '先选择左侧巡检模板'}
                </p>
              </div>
              <button
                type="button"
                onClick={toggleAll}
                disabled={candidates.length === 0 || running}
                className="btn btn-ghost h-7 shrink-0 px-2 text-[12px]"
              >
                {allSelected ? '清空' : '全选'}
              </button>
            </div>

            <div className="max-h-56 overflow-y-auto p-1">
              {!connectionsLoaded && (
                <p className="flex items-center justify-center gap-1.5 px-2 py-6 text-[12px] text-muted">
                  <Loader2 size={11} className="animate-spin" />
                  加载连接…
                </p>
              )}

              {connectionsLoaded && candidates.length === 0 && (
                <p className="px-2 py-6 text-center text-[12px] text-muted">
                  {activeTemplate
                    ? `没有可用的 ${TYPE_LABEL[activeTemplate.type]} 连接`
                    : '选择模板后显示可用连接'}
                </p>
              )}

              {candidates.map((item) => (
                <label
                  key={item.id}
                  className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-[12px] text-muted transition-colors hover:bg-panel-soft"
                >
                  <input
                    type="checkbox"
                    checked={selectedSet.has(item.id)}
                    disabled={running}
                    onChange={() => toggleConnection(item.id)}
                  />
                  <span className="min-w-0 flex-1 truncate text-ink">{item.name}</span>
                  <span className="shrink-0 font-mono text-[12px] text-muted">
                    {item.host}:{item.port}
                  </span>
                  {item.readonly && <span className="chip chip-brand shrink-0">只读</span>}
                </label>
              ))}
            </div>

            <div className="flex items-center gap-2 border-t border-line px-3 py-2.5">
              <button
                type="button"
                onClick={() => void run()}
                disabled={running || !templateId || selectedIds.length === 0}
                className="btn btn-primary h-8 px-3 text-[12px]"
              >
                {running ? <Loader2 size={12} className="animate-spin" /> : <Play size={12} />}
                {running ? '巡检中…' : `开始巡检（${selectedIds.length}）`}
              </button>
              <span className="text-[12px] text-muted">逐台串行执行 · 只读</span>
            </div>
          </section>

          {report ? (
            <section className="rounded-xl border border-line bg-panel shadow-[var(--app-shadow-card)]">
              <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3">
                <div className="min-w-0 flex-1">
                  <h2 className="truncate text-[14px] font-semibold text-ink">
                    {report.templateName} · 巡检报告
                  </h2>
                  <p className="mt-0.5 text-[12px] text-muted">
                    {new Date(report.startedAt).toLocaleString()} · 总耗时 {report.durationMs}ms
                  </p>
                </div>
                <span className="chip chip-success shrink-0">成功 {report.successCount}</span>
                <span className={`chip shrink-0 ${report.failureCount > 0 ? 'chip-warn' : ''}`}>
                  失败 {report.failureCount}
                </span>
              </div>

              <div className="space-y-2 p-3">
                {report.items.map((item) => (
                  <ReportItem key={item.connectionId} item={item} />
                ))}
              </div>
            </section>
          ) : (
            <section className="flex flex-col items-center justify-center rounded-xl border border-dashed border-line bg-panel/60 px-6 py-12 text-center">
              <span className="grid h-10 w-10 place-items-center rounded-xl bg-panel-soft text-muted">
                <ShieldCheck size={18} />
              </span>
              <p className="mt-3 text-[12px] font-medium text-ink">选择模板与连接后开始巡检</p>
              <p className="mt-1 max-w-sm text-[12px] leading-4 text-muted">
                报告只保留在当前会话，可导出 JSON 或 Markdown；不会自动落盘，仅在你显式导出时保存。
              </p>
            </section>
          )}
        </div>
      </div>
    </div>
  )
}
