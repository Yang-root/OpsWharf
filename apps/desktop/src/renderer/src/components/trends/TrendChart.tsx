import type { TrendSeries } from '../../lib/trend-data'

interface TrendChartProps {
  labels: string[]
  series: TrendSeries[]
}

const WIDTH = 640
const HEIGHT = 260
const MARGIN = { top: 38, right: 16, bottom: 30, left: 38 }

const SERIES_COLORS: Record<string, string> = {
  success: '#10b981',
  partial: '#f59e0b',
  failed: '#ef4444',
  skipped: '#94a3b8',
  warning: '#f59e0b',
  critical: '#ef4444'
}

const FALLBACK_COLORS = ['#4f46e5', '#0ea5e9', '#8b5cf6', '#14b8a6']

function colorOf(key: string, index: number): string {
  return SERIES_COLORS[key] ?? FALLBACK_COLORS[index % FALLBACK_COLORS.length]
}

export function TrendChart({ labels, series }: TrendChartProps) {
  const innerWidth = WIDTH - MARGIN.left - MARGIN.right
  const innerHeight = HEIGHT - MARGIN.top - MARGIN.bottom
  const maxValue = Math.max(4, ...[0, ...series.flatMap((item) => item.values)])
  const max = Math.ceil(maxValue / 4) * 4
  const x = (index: number): number =>
    labels.length > 1
      ? MARGIN.left + (innerWidth * index) / (labels.length - 1)
      : MARGIN.left + innerWidth / 2
  const y = (value: number): number =>
    MARGIN.top + innerHeight - (value / max) * innerHeight
  const ticks = Array.from({ length: 5 }, (_, index) => (max / 4) * index)
  const labelStep = Math.max(1, Math.ceil(labels.length / 7))

  return (
    <svg
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      width="100%"
      height="100%"
      role="img"
      aria-label="趋势图"
      preserveAspectRatio="xMidYMid meet"
      className="block"
    >
      {series.map((item, index) => {
        const itemWidth = Math.min(120, innerWidth / Math.max(series.length, 1))
        const legendX = MARGIN.left + itemWidth * index
        return (
          <g key={`legend-${item.key}`}>
            <rect
              x={legendX}
              y={12}
              width={8}
              height={8}
              rx={2}
              fill={colorOf(item.key, index)}
            />
            <text
              x={legendX + 12}
              y={19}
              fontSize={12}
              fill="var(--app-ink)"
              fontFamily="PingFang SC, Microsoft YaHei, sans-serif"
            >
              {item.label}
            </text>
          </g>
        )
      })}

      {ticks.map((tick) => {
        const lineY = y(tick)
        return (
          <g key={`tick-${tick}`}>
            <line
              x1={MARGIN.left}
              x2={WIDTH - MARGIN.right}
              y1={lineY}
              y2={lineY}
              stroke="var(--app-line)"
              strokeWidth={1}
              strokeDasharray={tick === 0 ? undefined : '3 4'}
              opacity={tick === 0 ? 0.9 : 0.65}
            />
            <text
              x={MARGIN.left - 8}
              y={lineY + 3}
              textAnchor="end"
              fontSize={12}
              fill="var(--app-muted)"
            >
              {Math.round(tick)}
            </text>
          </g>
        )
      })}

      {series.map((item, seriesIndex) => {
        const color = colorOf(item.key, seriesIndex)
        const points = item.values
          .map((value, index) => `${x(index)},${y(value)}`)
          .join(' ')
        return (
          <g key={`series-${item.key}`}>
            <polyline
              points={points}
              fill="none"
              stroke={color}
              strokeWidth={2}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
            {item.values.map((value, index) => (
              <g key={`point-${item.key}-${index}`}>
                <circle cx={x(index)} cy={y(value)} r={5.5} fill="transparent">
                  <title>
                    {labels[index]} · {item.label}：{value}
                  </title>
                </circle>
                {labels.length <= 14 && (
                  <circle cx={x(index)} cy={y(value)} r={2.8} fill={color} />
                )}
              </g>
            ))}
          </g>
        )
      })}

      {labels.map((label, index) => {
        if (index % labelStep !== 0) return null
        return (
          <text
            key={`label-${index}`}
            x={x(index)}
            y={HEIGHT - 10}
            textAnchor="middle"
            fontSize={12}
            fill="var(--app-muted)"
            fontFamily="PingFang SC, Microsoft YaHei, sans-serif"
          >
            {label}
          </text>
        )
      })}
    </svg>
  )
}
