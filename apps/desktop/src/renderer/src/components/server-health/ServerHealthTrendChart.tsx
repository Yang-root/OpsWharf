import type { ServerHealthTrendPoint } from '@shared/api'
import { SegmentedControl, type SegmentedOption } from '../ui/SegmentedControl'
import type { ServerHealthTrendGroup } from '../../stores/server-health.store'
import { formatBps, formatClock } from './format'

const GROUP_OPTIONS: SegmentedOption[] = [
  { id: 'cpu', label: 'CPU & 负载' },
  { id: 'memory', label: '内存 & 磁盘' },
  { id: 'network', label: '网络速率' },
  { id: 'gpu', label: 'GPU' }
]

const WINDOW_OPTIONS: SegmentedOption[] = [
  { id: '5', label: '5 分钟' },
  { id: '15', label: '15 分钟' },
  { id: '30', label: '30 分钟' }
]

interface SeriesSpec {
  key: string
  label: string
  color: string
  values: (number | null)[]
  format: (v: number) => string
}

const WIDTH = 720
const HEIGHT = 210
const MARGIN = { top: 32, right: 18, bottom: 28, left: 52 }

function buildSeries(group: ServerHealthTrendGroup, points: ServerHealthTrendPoint[]): {
  series: SeriesSpec[]
  fixedMax?: number
  formatTick: (v: number) => string
} {
  if (group === 'cpu') {
    const hasCpuPct = points.some((p) => p.cpuUsagePercent !== null)
    if (hasCpuPct) {
      return {
        fixedMax: 100,
        formatTick: (v) => `${Math.round(v)}%`,
        series: [
          {
            key: 'cpuUsage',
            label: 'CPU 使用率',
            color: 'var(--app-brand)',
            values: points.map((p) => p.cpuUsagePercent),
            format: (v) => `${v.toFixed(1)}%`
          }
        ]
      }
    }
    return {
      formatTick: (v) => v.toFixed(1),
      series: [
        {
          key: 'load1',
          label: '1 分钟负载',
          color: 'var(--app-brand)',
          values: points.map((p) => p.load1),
          format: (v) => v.toFixed(2)
        }
      ]
    }
  }

  if (group === 'memory') {
    return {
      fixedMax: 100,
      formatTick: (v) => `${Math.round(v)}%`,
      series: [
        {
          key: 'mem',
          label: '内存占用',
          color: 'var(--app-warn)',
          values: points.map((p) => p.memoryUsedPercent),
          format: (v) => `${v.toFixed(1)}%`
        },
        {
          key: 'disk',
          label: '磁盘峰值',
          color: 'var(--app-danger)',
          values: points.map((p) => p.diskMaxUsedPercent),
          format: (v) => `${v.toFixed(1)}%`
        },
        {
          key: 'inode',
          label: 'Inode 峰值',
          color: 'var(--app-info)',
          values: points.map((p) => p.diskMaxInodePercent),
          format: (v) => `${v.toFixed(1)}%`
        }
      ]
    }
  }

  if (group === 'network') {
    return {
      formatTick: (v) => formatBps(v),
      series: [
        {
          key: 'rx',
          label: '下行接收',
          color: 'var(--app-success)',
          values: points.map((p) => p.netRxBps),
          format: (v) => formatBps(v)
        },
        {
          key: 'tx',
          label: '上行发送',
          color: 'var(--app-info)',
          values: points.map((p) => p.netTxBps),
          format: (v) => formatBps(v)
        }
      ]
    }
  }

  return {
    fixedMax: 100,
    formatTick: (v) => `${Math.round(v)}`,
    series: [
      {
        key: 'gpuUtil',
        label: 'GPU 利用率(%)',
        color: 'var(--app-brand)',
        values: points.map((p) => p.gpuMaxUtilPercent),
        format: (v) => `${v.toFixed(0)}%`
      },
      {
        key: 'gpuVram',
        label: '显存占比(%)',
        color: 'var(--app-info)',
        values: points.map((p) => p.gpuVramUsedPercent),
        format: (v) => `${v.toFixed(1)}%`
      },
      {
        key: 'gpuTemp',
        label: '最高温度(℃)',
        color: 'var(--app-danger)',
        values: points.map((p) => p.gpuMaxTempC),
        format: (v) => `${v.toFixed(0)}℃`
      }
    ]
  }
}

export function ServerHealthTrendChart({
  points,
  group,
  windowMinutes,
  summary,
  onGroupChange,
  onWindowChange
}: {
  points: ServerHealthTrendPoint[]
  group: ServerHealthTrendGroup
  windowMinutes: 5 | 15 | 30
  summary?: string
  onGroupChange: (group: ServerHealthTrendGroup) => void
  onWindowChange: (minutes: 5 | 15 | 30) => void
}) {
  const { series, fixedMax, formatTick } = buildSeries(group, points)
  const numericAll = series.flatMap((s) =>
    s.values.filter((v): v is number => v !== null && Number.isFinite(v))
  )
  const hasEnoughPoints = points.length >= 2 && numericAll.length >= 2

  const innerW = WIDTH - MARGIN.left - MARGIN.right
  const innerH = HEIGHT - MARGIN.top - MARGIN.bottom
  const rawMax = Math.max(1, ...numericAll)
  const maxVal = fixedMax ? Math.max(fixedMax, rawMax) : rawMax * 1.15
  const x = (idx: number): number =>
    points.length > 1
      ? MARGIN.left + (innerW * idx) / (points.length - 1)
      : MARGIN.left + innerW / 2
  const y = (val: number): number => MARGIN.top + innerH - (val / maxVal) * innerH
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((r) => maxVal * r)
  const labelStep = Math.max(1, Math.ceil(points.length / 6))

  return (
    <section aria-label="近 30 分钟短期趋势" className="card min-w-0 overflow-hidden p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-[15px] font-semibold text-ink">短期趋势（本地内存）</h2>
          <p className="mt-0.5 text-[12px] text-muted">
            {summary || `当前会话保留最近 ${windowMinutes} 分钟采样点（不落盘、不建时序库）`}
          </p>
        </div>
        <div className="flex max-w-full flex-wrap items-center gap-2 overflow-x-auto">
          <SegmentedControl
            aria-label="趋势指标维度"
            size="sm"
            value={group}
            onChange={(val) => onGroupChange(val as ServerHealthTrendGroup)}
            options={GROUP_OPTIONS}
          />
          <SegmentedControl
            aria-label="趋势时间窗口"
            size="sm"
            value={String(windowMinutes)}
            onChange={(val) => onWindowChange(Number(val) as 5 | 15 | 30)}
            options={WINDOW_OPTIONS}
          />
        </div>
      </div>

      {!hasEnoughPoints ? (
        <div className="mt-4 flex h-[160px] flex-col items-center justify-center rounded-2xl bg-panel-soft/60 px-4 text-center">
          <p className="text-[13px] font-medium text-ink">
            {group === 'gpu' && points.length >= 2
              ? '当前窗口内暂无有效 GPU 趋势采样'
              : '采样点不足 2 个，暂无法绘制折线'}
          </p>
          <p className="mt-1 text-[12px] text-muted">
            手动刷新或按需开启自动刷新（5s / 10s / 30s）后即可实时呈现短期波动曲线。
          </p>
        </div>
      ) : (
        <div className="mt-3 w-full overflow-hidden">
          <svg
            viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
            width="100%"
            height="210"
            role="img"
            aria-label="服务器短期监测趋势图"
            preserveAspectRatio="xMidYMid meet"
            className="block"
          >
            {series.map((s, idx) => {
              const legendX = MARGIN.left + idx * 124
              return (
                <g key={s.key}>
                  <rect x={legendX} y={8} width={9} height={9} rx={2.5} fill={s.color} />
                  <text
                    x={legendX + 14}
                    y={16}
                    fontSize={11.5}
                    fill="var(--app-ink)"
                  >
                    {s.label}
                  </text>
                </g>
              )
            })}

            {ticks.map((tick, idx) => {
              const ly = y(tick)
              return (
                <g key={idx}>
                  <line
                    x1={MARGIN.left}
                    x2={WIDTH - MARGIN.right}
                    y1={ly}
                    y2={ly}
                    stroke="var(--app-line)"
                    strokeWidth={1}
                    strokeDasharray={idx === 0 ? undefined : '3 4'}
                    opacity={idx === 0 ? 0.9 : 0.65}
                  />
                  <text
                    x={MARGIN.left - 8}
                    y={ly + 3.5}
                    textAnchor="end"
                    fontSize={11}
                    fill="var(--app-muted)"
                  >
                    {formatTick(tick)}
                  </text>
                </g>
              )
            })}

            {series.map((s) => {
              const segments: string[] = []
              let cur: string[] = []
              s.values.forEach((v, idx) => {
                if (v === null || !Number.isFinite(v)) {
                  if (cur.length >= 2) segments.push(cur.join(' '))
                  cur = []
                  return
                }
                cur.push(`${x(idx).toFixed(1)},${y(v).toFixed(1)}`)
              })
              if (cur.length >= 2) segments.push(cur.join(' '))

              return (
                <g key={s.key}>
                  {segments.map((pts, segIdx) => (
                    <polyline
                      key={segIdx}
                      points={pts}
                      fill="none"
                      stroke={s.color}
                      strokeWidth={2}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  ))}
                  {s.values.map((v, idx) => {
                    if (v === null || !Number.isFinite(v)) return null
                    return (
                      <g key={`${s.key}-${idx}`}>
                        <circle cx={x(idx)} cy={y(v)} r={5.5} fill="transparent">
                          <title>
                            {formatClock(points[idx].at)} · {s.label}：{s.format(v)}
                          </title>
                        </circle>
                        {points.length <= 24 && (
                          <circle cx={x(idx)} cy={y(v)} r={2.6} fill={s.color} />
                        )}
                      </g>
                    )
                  })}
                </g>
              )
            })}

            {points.map((pt, idx) => {
              if (idx % labelStep !== 0 && idx !== points.length - 1) return null
              return (
                <text
                  key={pt.at}
                  x={x(idx)}
                  y={HEIGHT - 8}
                  textAnchor="middle"
                  fontSize={11}
                  fill="var(--app-muted)"
                >
                  {formatClock(pt.at)}
                </text>
              )
            })}
          </svg>
        </div>
      )}
    </section>
  )
}
