import { useEffect, useState } from 'react'
import type { SshMetricsSample } from '@shared/api'

function percent(used: number | null, total: number | null): number | null {
  if (used === null || total === null || total <= 0) return null
  return (used / total) * 100
}

function formatPercent(value: number | null): string {
  return value === null ? '—' : `${value.toFixed(0)}%`
}

function formatRate(value: number | null): string {
  if (value === null) return '—'
  if (value < 1024) return `${value.toFixed(0)} B/s`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB/s`
  return `${(value / 1024 / 1024).toFixed(1)} MB/s`
}

function Sparkline({ values, color }: { values: (number | null)[]; color: string }) {
  const width = 140
  const height = 30
  const numeric = values.filter((value): value is number => value !== null)
  const ceiling = Math.max(1, ...numeric)

  if (values.length < 2) {
    return <div className="h-7" />
  }

  const step = width / Math.max(1, values.length - 1)
  const points = values
    .map((value, index) => {
      if (value === null) return null
      const x = index * step
      const y = height - (Math.min(value, ceiling) / ceiling) * (height - 2) - 1
      return `${x.toFixed(1)},${y.toFixed(1)}`
    })
    .filter((point): point is string => point !== null)
    .join(' ')

  return (
    <svg viewBox={`0 0 ${width} ${height}`} className={`h-7 w-full ${color}`} preserveAspectRatio="none">
      <polyline
        points={points}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.2"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  )
}

function MetricCard({
  label,
  value,
  values,
  color
}: {
  label: string
  value: string
  values: (number | null)[]
  color: string
}) {
  return (
    <div className="rounded-lg border border-line bg-panel-soft/50 px-2.5 py-1.5">
      <div className="flex items-baseline justify-between gap-1">
        <span className="text-[12px] text-muted">{label}</span>
        <span className="truncate font-mono text-[12px] text-ink">{value}</span>
      </div>
      <Sparkline values={values} color={color} />
    </div>
  )
}

/** SSH 主机监控趋势：主进程每 5 秒采样，这里只负责拉取与绘制。 */
export function SshMonitor({ sessionId, active }: { sessionId: string; active: boolean }) {
  const [samples, setSamples] = useState<SshMetricsSample[]>([])

  useEffect(() => {
    if (!active) {
      setSamples([])
      return
    }

    let alive = true
    const pull = async (): Promise<void> => {
      try {
        const history = await window.api.ssh.metricsHistory({ sessionId })
        if (alive) setSamples(history.samples)
      } catch {
        if (alive) setSamples([])
      }
    }

    void pull()
    const timer = window.setInterval(() => void pull(), 5000)
    return () => {
      alive = false
      window.clearInterval(timer)
    }
  }, [sessionId, active])

  const latest = samples.length > 0 ? samples[samples.length - 1] : null
  const memory = samples.map((sample) => percent(sample.memoryUsed, sample.memoryTotal))
  const disk = samples.map((sample) => percent(sample.diskUsed, sample.diskTotal))
  const net = samples.map((sample) =>
    sample.netRxBps === null && sample.netTxBps === null
      ? null
      : (sample.netRxBps ?? 0) + (sample.netTxBps ?? 0)
  )

  const latestMemory = latest ? percent(latest.memoryUsed, latest.memoryTotal) : null
  const latestDisk = latest ? percent(latest.diskUsed, latest.diskTotal) : null
  const latestNet =
    latest && (latest.netRxBps !== null || latest.netTxBps !== null)
      ? (latest.netRxBps ?? 0) + (latest.netTxBps ?? 0)
      : null

  return (
    <div className="h-[150px] shrink-0 border-t border-line bg-panel px-3 py-2">
      <div className="mb-1.5 flex items-center justify-between">
        <span className="text-[12px] font-medium tracking-wide text-muted">主机监控</span>
        <span className="text-[12px] text-muted">
          {samples.length > 0 ? `${samples.length} 个采样点 · 每 5 秒` : '暂无采样'}
        </span>
      </div>
      <div className="grid grid-cols-4 gap-2">
        <MetricCard
          label="负载"
          value={
            latest?.load1 === null || latest?.load1 === undefined ? '—' : latest.load1.toFixed(2)
          }
          values={samples.map((sample) => sample.load1)}
          color="spark-brand"
        />
        <MetricCard label="内存" value={formatPercent(latestMemory)} values={memory} color="spark-warn" />
        <MetricCard label="磁盘" value={formatPercent(latestDisk)} values={disk} color="spark-danger" />
        <MetricCard label="网络" value={formatRate(latestNet)} values={net} color="spark-info" />
      </div>
    </div>
  )
}
