import {
  AreaChart,
  BarChart3,
  BookmarkPlus,
  Download,
  LineChart,
  Loader2,
  PieChart,
  ScatterChart
} from 'lucide-react'
import { useMemo, useRef, useState } from 'react'
import type {
  ChartAggregation,
  ChartSort,
  ChartSpec,
  ChartType,
  QueryResult
} from '@shared/api'
import {
  COUNT_COLUMN,
  buildChartData,
  formatCompact,
  numericColumns,
  resolveChartSpec,
  type ChartPoint
} from '../../lib/chart-data'
import { useResolvedTheme, useSettingsStore } from '../../stores/settings.store'

interface ResultChartProps {
  result: QueryResult
  spec: ChartSpec | null
  onSpecChange?: (spec: ChartSpec) => void
  /** 仪表盘卡片：隐藏工具栏，按容器等比缩放 */
  compact?: boolean
  /** 提供时显示「收藏」按钮；返回提示文案 */
  onSaveToDashboard?: (spec: ChartSpec) => Promise<string | void>
}

const TYPE_OPTIONS: { id: ChartType; label: string; icon: typeof BarChart3 }[] = [
  { id: 'bar', label: '柱状', icon: BarChart3 },
  { id: 'line', label: '折线', icon: LineChart },
  { id: 'area', label: '面积', icon: AreaChart },
  { id: 'scatter', label: '散点', icon: ScatterChart },
  { id: 'pie', label: '饼图', icon: PieChart }
]

const AGGREGATION_OPTIONS: { id: ChartAggregation; label: string }[] = [
  { id: 'sum', label: '求和' },
  { id: 'avg', label: '平均' },
  { id: 'max', label: '最大' },
  { id: 'min', label: '最小' },
  { id: 'count', label: '计数' }
]

const SORT_OPTIONS: { id: ChartSort; label: string }[] = [
  { id: 'none', label: '原始' },
  { id: 'desc', label: '降序' },
  { id: 'asc', label: '升序' }
]

const TOP_OPTIONS = [0, 3, 5, 10, 20, 50]

/** 坐标轴标签字号 */
const AXIS_FONT = 11

const FALLBACK_SERIES = [
  '#4f46e5',
  '#10b981',
  '#f59e0b',
  '#ef4444',
  '#0ea5e9',
  '#8b5cf6',
  '#14b8a6',
  '#f97316'
]

interface ChartTheme {
  ink: string
  muted: string
  line: string
  panel: string
  series: string[]
}

function readTheme(): ChartTheme {
  if (typeof window === 'undefined') {
    return {
      ink: '#171a20',
      muted: '#6d7484',
      line: '#e7e9ee',
      panel: '#ffffff',
      series: FALLBACK_SERIES
    }
  }
  const style = getComputedStyle(document.documentElement)
  const read = (name: string, fallback: string): string =>
    style.getPropertyValue(name).trim() || fallback
  const brand = read('--app-brand', FALLBACK_SERIES[0])
  return {
    ink: read('--app-ink', '#171a20'),
    muted: read('--app-muted', '#6d7484'),
    line: read('--app-line', '#e7e9ee'),
    panel: read('--app-panel', '#ffffff'),
    series: [brand, ...FALLBACK_SERIES.slice(1)]
  }
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text
}

/** 估算文本像素宽度：全角按字号计，半角约 0.62 倍（略保守，避免标签相碰）。 */
function textWidth(text: string, fontSize: number): number {
  let width = 0
  for (const ch of text) {
    width += /[\u2e80-\u9fff\uff00-\uffef]/.test(ch) ? fontSize : fontSize * 0.62
  }
  return width
}

/** 超宽标签保留首尾、省略中间，长订单号这类前后都有辨识度的文本不会只剩前缀。 */
function middleEllipsis(label: string, maxWidth: number, fontSize: number): string {
  if (textWidth(label, fontSize) <= maxWidth) return label
  const chars = Array.from(label)
  const build = (h: number, t: number): string =>
    `${chars.slice(0, h).join('')}…${t > 0 ? chars.slice(chars.length - t).join('') : ''}`
  let head = Math.ceil(chars.length / 2)
  let tail = chars.length - head
  // 首尾交替削减，保证两头信息都尽量保留
  while (head + tail > 1 && textWidth(build(head, tail), fontSize) > maxWidth) {
    if (head >= tail && head > 1) head -= 1
    else if (tail > 0) tail -= 1
    else if (head > 1) head -= 1
    else break
  }
  return build(head, tail)
}

/** 把轴刻度规整到 1 / 2 / 2.5 / 5 / 10 × 10^n 的舒适步长。 */
function niceStep(span: number, intervals: number): number {
  const raw = span / Math.max(1, intervals)
  const magnitude = Math.pow(10, Math.floor(Math.log10(raw || 1)))
  const norm = raw / magnitude
  const step = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10
  return step * magnitude
}

function downloadBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.rel = 'noopener'
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function polar(cx: number, cy: number, radius: number, angle: number): { x: number; y: number } {
  const rad = (angle * Math.PI) / 180
  return { x: cx + radius * Math.cos(rad), y: cy + radius * Math.sin(rad) }
}

function wedgePath(
  cx: number,
  cy: number,
  radius: number,
  start: number,
  end: number
): string {
  const from = polar(cx, cy, radius, start)
  const to = polar(cx, cy, radius, end)
  const large = end - start > 180 ? 1 : 0
  return `M ${cx} ${cy} L ${from.x} ${from.y} A ${radius} ${radius} 0 ${large} 1 ${to.x} ${to.y} Z`
}

/** 饼图最多显示 10 个分类，其余合并为「其他」。 */
function foldPiePoints(points: ChartPoint[]): ChartPoint[] {
  if (points.length <= 10) return points
  const sorted = [...points].sort((a, b) => b.value - a.value)
  const head = sorted.slice(0, 9)
  const rest = sorted.slice(9).reduce((sum, point) => sum + Math.max(0, point.value), 0)
  return rest > 0 ? [...head, { label: '其他', value: rest }] : head
}

export function ResultChart({
  result,
  spec,
  onSpecChange,
  compact = false,
  onSaveToDashboard
}: ResultChartProps) {
  const resolvedTheme = useResolvedTheme()
  const accent = useSettingsStore((state) => state.accent)
  const theme = useMemo(() => readTheme(), [resolvedTheme, accent])
  const svgRef = useRef<SVGSVGElement>(null)
  const [exporting, setExporting] = useState<'png' | 'svg' | null>(null)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)

  function emitChange(next: ChartSpec): void {
    onSpecChange?.(next)
  }

  const resolved = useMemo(() => resolveChartSpec(result, spec), [result, spec])
  const data = useMemo(() => buildChartData(result, resolved), [result, resolved])
  const yOptions = useMemo(() => numericColumns(result), [result])
  const isPie = resolved.type === 'pie'
  const points = useMemo(
    () => (isPie ? foldPiePoints(data.points) : data.points),
    [isPie, data.points]
  )
  const series = useMemo(
    () =>
      isPie
        ? []
        : data.series.map((item, index) => ({
            ...item,
            color: theme.series[index % theme.series.length]
          })),
    [isPie, data.series, theme]
  )

  const aggregation = resolved.aggregation ?? 'sum'
  const sort = resolved.sort ?? 'none'
  const topN = resolved.topN ?? 0
  const labels = data.labels
  const multiSeries = series.length > 1
  const seriesOptions = useMemo(
    () =>
      result.columns.filter(
        (column) =>
          column !== resolved.xColumn &&
          column !== resolved.yColumn &&
          column !== COUNT_COLUMN
      ),
    [result.columns, resolved.xColumn, resolved.yColumn]
  )

  const xLabel = resolved.xColumn || '分类'
  const yLabel =
    aggregation === 'count' || resolved.yColumn === COUNT_COLUMN
      ? '记录数'
      : resolved.yColumn || '数值'
  const title = resolved.title.trim() || `${yLabel} 按 ${xLabel}`
  const aggregationLabel =
    AGGREGATION_OPTIONS.find((option) => option.id === aggregation)?.label ?? '求和'
  const subtitle = [
    `${yLabel} / ${xLabel}`,
    aggregation !== 'sum' ? aggregationLabel : '',
    data.seriesColumn ? `按 ${data.seriesColumn} 分组` : '',
    isPie && spec?.seriesColumn ? '饼图已忽略分组列' : '',
    data.truncated ? '数据已截断' : ''
  ]
    .filter(Boolean)
    .join(' · ')

  const longestLabel = labels.reduce(
    (longest, label) => Math.max(longest, textWidth(label, AXIS_FONT)),
    0
  )
  const idealBand = Math.max(56, Math.min(72, longestLabel + 16))
  const perLabel = multiSeries ? Math.max(idealBand, series.length * 16 + 24) : idealBand
  const width = isPie ? 560 : Math.max(560, Math.min(labels.length, 60) * perLabel + 96)
  const height = isPie ? 300 : 320
  const margin = { top: multiSeries ? 72 : 56, right: 32, bottom: 46, left: 64 }
  const innerWidth = width - margin.left - margin.right
  const innerHeight = height - margin.top - margin.bottom

  const values = useMemo(
    () =>
      series.length > 0
        ? series.flatMap((item) => item.points.map((point) => point.value))
        : points.map((point) => point.value),
    [series, points]
  )
  const rawMin = Math.min(0, ...values)
  const rawMax = Math.max(0, ...values)
  const allZero = rawMax === rawMin
  const dataSpan = rawMax - rawMin || Math.abs(rawMax) || 1
  const yStep = niceStep(allZero ? 4 : dataSpan, 4)
  const min = Math.floor(rawMin / yStep) * yStep
  const max = Math.ceil((allZero ? yStep : rawMax + dataSpan * 0.04) / yStep) * yStep
  const yScale = (value: number): number =>
    margin.top + innerHeight - ((value - min) / (max - min)) * innerHeight
  const tickCount = Math.max(1, Math.round((max - min) / yStep))
  const ticks = Array.from({ length: tickCount + 1 }, (_, index) => min + yStep * index)
  const band = labels.length > 0 ? innerWidth / labels.length : innerWidth
  const lineX = (index: number): number =>
    labels.length > 1
      ? margin.left + (innerWidth * index) / (labels.length - 1)
      : margin.left + innerWidth / 2
  // X 轴标签统一水平放置：按点位间距自适应截断（保留首尾），过密时等距抽稀
  const labelSpacing =
    resolved.type === 'bar'
      ? band
      : labels.length > 1
        ? innerWidth / (labels.length - 1)
        : innerWidth
  const labelStep = Math.max(1, Math.ceil(44 / Math.max(labelSpacing, 1)))
  const labelFit = Math.max(24, Math.min(96, labelSpacing * labelStep - 10))

  const pieTotal = points.reduce((sum, point) => sum + Math.max(0, point.value), 0)
  const pieCenter = { x: 190, y: 168, radius: 104 }
  let angle = -90
  const pieSlices = points.map((point, index) => {
    const value = Math.max(0, point.value)
    const sweep = pieTotal > 0 ? (value / pieTotal) * 360 : 0
    const slice = {
      point,
      color: theme.series[index % theme.series.length],
      start: angle,
      end: angle + sweep,
      percent: pieTotal > 0 ? (value / pieTotal) * 100 : 0
    }
    angle += sweep
    return slice
  })

  function seriesName(key: string): string {
    return key || yLabel
  }

  async function handleExport(format: 'png' | 'svg'): Promise<void> {
    const svg = svgRef.current
    if (!svg || points.length === 0) return
    setExporting(format)
    setNotice(null)
    try {
      const clone = svg.cloneNode(true) as SVGSVGElement
      clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
      clone.setAttribute('width', String(width))
      clone.setAttribute('height', String(height))
      clone.removeAttribute('style')
      const text = new XMLSerializer().serializeToString(clone)
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')
      const base = title.replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 40) || 'chart'
      if (format === 'svg') {
        downloadBlob(new Blob([text], { type: 'image/svg+xml;charset=utf-8' }), `${base}-${stamp}.svg`)
        setNotice('已导出 SVG')
        return
      }

      const image = new Image()
      const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}`
      await new Promise<void>((resolve, reject) => {
        image.onload = () => resolve()
        image.onerror = () => reject(new Error('图表渲染失败'))
        image.src = url
      })
      const scale = 2
      const canvas = document.createElement('canvas')
      canvas.width = width * scale
      canvas.height = height * scale
      const context = canvas.getContext('2d')
      if (!context) throw new Error('无法创建画布')
      context.scale(scale, scale)
      context.fillStyle = theme.panel
      context.fillRect(0, 0, width, height)
      context.drawImage(image, 0, 0, width, height)
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
      if (!blob) throw new Error('导出 PNG 失败')
      downloadBlob(blob, `${base}-${stamp}.png`)
      setNotice('已导出 PNG')
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '导出失败')
    } finally {
      setExporting(null)
    }
  }

  async function handleSaveToDashboard(): Promise<void> {
    if (!onSaveToDashboard) return
    setSaving(true)
    setNotice(null)
    try {
      const message = await onSaveToDashboard(resolved)
      setNotice(message || '已加入仪表盘')
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '收藏失败')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {!compact && (
        <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-line/70 px-3 py-1.5">
        <div className="flex items-center gap-0.5 rounded-md border border-line bg-panel-soft p-0.5">
          {TYPE_OPTIONS.map((option) => {
            const Icon = option.icon
            const active = resolved.type === option.id
            return (
              <button
                key={option.id}
                type="button"
                onClick={() => emitChange({ ...resolved, type: option.id })}
                className={`flex h-6 items-center gap-1 rounded px-1.5 text-[12px] transition-colors ${
                  active ? 'bg-panel text-brand shadow-sm' : 'text-muted hover:text-ink'
                }`}
              >
                <Icon size={11} />
                {option.label}
              </button>
            )
          })}
        </div>

        <label className="flex items-center gap-1 text-[12px] text-muted">
          X
          <select
            value={resolved.xColumn}
            onChange={(event) => emitChange({ ...resolved, xColumn: event.target.value })}
            className="field h-6 w-auto max-w-28 px-1 text-[12px]"
          >
            {result.columns.map((column) => (
              <option key={column} value={column}>
                {column}
              </option>
            ))}
          </select>
        </label>

        <label className="flex items-center gap-1 text-[12px] text-muted">
          Y
          <select
            value={resolved.yColumn}
            onChange={(event) => emitChange({ ...resolved, yColumn: event.target.value })}
            className="field h-6 w-auto max-w-28 px-1 text-[12px]"
          >
            {yOptions.map((column) => (
              <option key={column} value={column}>
                {column}
              </option>
            ))}
            <option value={COUNT_COLUMN}>记录数</option>
          </select>
        </label>

        <label className="flex items-center gap-1 text-[12px] text-muted">
          聚合
          <select
            value={aggregation}
            onChange={(event) =>
              emitChange({ ...resolved, aggregation: event.target.value as ChartAggregation })
            }
            className="field h-6 w-auto px-1 text-[12px]"
          >
            {AGGREGATION_OPTIONS.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        </label>

        {!isPie && (
          <label className="flex items-center gap-1 text-[12px] text-muted">
            分组
            <select
              value={resolved.seriesColumn}
              onChange={(event) => emitChange({ ...resolved, seriesColumn: event.target.value })}
              className="field h-6 w-auto max-w-24 px-1 text-[12px]"
            >
              <option value="">无</option>
              {seriesOptions.map((column) => (
                <option key={column} value={column}>
                  {column}
                </option>
              ))}
            </select>
          </label>
        )}

        <label className="flex items-center gap-1 text-[12px] text-muted">
          排序
          <select
            value={sort}
            onChange={(event) =>
              emitChange({ ...resolved, sort: event.target.value as ChartSort })
            }
            className="field h-6 w-auto px-1 text-[12px]"
          >
            {SORT_OPTIONS.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        </label>

        <label className="flex items-center gap-1 text-[12px] text-muted">
          Top
          <select
            value={String(topN)}
            onChange={(event) =>
              emitChange({ ...resolved, topN: Number(event.target.value) })
            }
            className="field h-6 w-auto px-1 text-[12px]"
          >
            {TOP_OPTIONS.map((value) => (
              <option key={value} value={String(value)}>
                {value === 0 ? '全部' : `Top ${value}`}
              </option>
            ))}
          </select>
        </label>

        <input
          value={resolved.title}
          onChange={(event) => emitChange({ ...resolved, title: event.target.value })}
          placeholder={title}
          spellCheck={false}
          className="field h-6 min-w-24 flex-1 px-2 text-[12px]"
        />

        {onSaveToDashboard && (
          <button
            type="button"
            onClick={() => void handleSaveToDashboard()}
            disabled={points.length === 0 || saving}
            title="收藏到仪表盘"
            className="btn btn-ghost h-6 px-1.5 text-[12px]"
          >
            {saving ? (
              <Loader2 size={10} className="animate-spin" />
            ) : (
              <BookmarkPlus size={10} />
            )}
            收藏
          </button>
        )}
        <button
          type="button"
          onClick={() => void handleExport('png')}
          disabled={points.length === 0 || exporting !== null}
          title="导出 PNG"
          className="btn btn-ghost h-6 px-1.5 text-[12px]"
        >
          {exporting === 'png' ? <Loader2 size={10} className="animate-spin" /> : <Download size={10} />}
          PNG
        </button>
        <button
          type="button"
          onClick={() => void handleExport('svg')}
          disabled={points.length === 0 || exporting !== null}
          title="导出 SVG"
          className="btn btn-ghost h-6 px-1.5 text-[12px]"
        >
          SVG
        </button>
        {notice && <span className="text-[12px] text-muted">{notice}</span>}
        </div>
      )}

      {points.length === 0 || (isPie && pieTotal <= 0) ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1.5 text-center">
          <div className="grid h-9 w-9 place-items-center rounded-xl bg-panel-soft text-muted">
            <BarChart3 size={16} />
          </div>
          <p className="text-[12px] text-muted">当前结果没有可用于绘图的数值</p>
          <p className="text-[12px] text-muted">更换 Y 列，或让 SQL 返回数值字段</p>
        </div>
      ) : (
        <div
          className={
            compact
              ? 'min-h-0 flex-1 overflow-hidden bg-panel p-1'
              : 'min-h-0 flex-1 overflow-auto bg-panel p-2'
          }
        >
          <svg
            ref={svgRef}
            width={width}
            height={height}
            viewBox={`0 0 ${width} ${height}`}
            role="img"
            aria-label={title}
            style={
              compact
                ? { width: '100%', height: '100%' }
                : { maxHeight: '100%', width: 'auto', height: 'auto' }
            }
            className={compact ? 'block' : 'mx-auto block'}
          >
            <rect x={0} y={0} width={width} height={height} fill={theme.panel} />
            <text
              x={margin.left}
              y={24}
              fontSize={12}
              fontWeight={600}
              fill={theme.ink}
              fontFamily="PingFang SC, Microsoft YaHei, sans-serif"
            >
              {truncate(title, 42)}
            </text>
            <text
              x={margin.left}
              y={40}
              fontSize={12}
              fill={theme.muted}
              fontFamily="PingFang SC, Microsoft YaHei, sans-serif"
            >
              {truncate(subtitle, 64)}
            </text>

            {multiSeries && (
              <g>
                {series.map((item, index) => {
                  const itemWidth = Math.min(120, innerWidth / series.length)
                  const x = margin.left + itemWidth * index
                  return (
                    <g key={`legend-${item.key}`}>
                      <rect
                        x={x}
                        y={margin.top - 24}
                        width={8}
                        height={8}
                        rx={2}
                        fill={item.color}
                      />
                      <text
                        x={x + 12}
                        y={margin.top - 17}
                        fontSize={12}
                        fill={theme.ink}
                        fontFamily="PingFang SC, Microsoft YaHei, sans-serif"
                      >
                        {truncate(seriesName(item.key), 10)}
                      </text>
                    </g>
                  )
                })}
              </g>
            )}

            {resolved.type === 'area' && (
              <defs>
                {series.map((item, index) => (
                  <linearGradient
                    key={`area-grad-${index}`}
                    id={`area-grad-${index}`}
                    x1="0"
                    y1="0"
                    x2="0"
                    y2="1"
                  >
                    <stop offset="0%" stopColor={item.color} stopOpacity={0.34} />
                    <stop offset="100%" stopColor={item.color} stopOpacity={0.02} />
                  </linearGradient>
                ))}
              </defs>
            )}

            {isPie ? (
              <>
                {pieSlices.map((slice, index) =>
                  pieSlices.length === 1 ? (
                    <circle
                      key={`slice-${index}`}
                      cx={pieCenter.x}
                      cy={pieCenter.y}
                      r={pieCenter.radius}
                      fill={slice.color}
                    >
                      <title>
                        {slice.point.label}: {formatCompact(slice.point.value)}（
                        {slice.percent.toFixed(1)}%）
                      </title>
                    </circle>
                  ) : (
                    <path
                      key={`slice-${index}`}
                      d={wedgePath(
                        pieCenter.x,
                        pieCenter.y,
                        pieCenter.radius,
                        slice.start,
                        slice.end
                      )}
                      fill={slice.color}
                      stroke={theme.panel}
                      strokeWidth={1.5}
                    >
                      <title>
                        {slice.point.label}: {formatCompact(slice.point.value)}（
                        {slice.percent.toFixed(1)}%）
                      </title>
                    </path>
                  )
                )}
                <circle
                  cx={pieCenter.x}
                  cy={pieCenter.y}
                  r={pieCenter.radius * 0.56}
                  fill={theme.panel}
                />
                <text
                  x={pieCenter.x}
                  y={pieCenter.y - 2}
                  textAnchor="middle"
                  fontSize={16}
                  fontWeight={600}
                  fill={theme.ink}
                >
                  {formatCompact(pieTotal)}
                </text>
                <text
                  x={pieCenter.x}
                  y={pieCenter.y + 14}
                  textAnchor="middle"
                  fontSize={12}
                  fill={theme.muted}
                >
                  合计
                </text>

                {pieSlices.map((slice, index) => (
                  <g key={`legend-${index}`}>
                    <rect
                      x={340}
                      y={70 + index * 20 - 8}
                      width={8}
                      height={8}
                      rx={2}
                      fill={slice.color}
                    />
                    <text
                      x={354}
                      y={70 + index * 20}
                      fontSize={12}
                      fill={theme.ink}
                      fontFamily="PingFang SC, Microsoft YaHei, sans-serif"
                    >
                      {middleEllipsis(slice.point.label, 84, 12)}
                    </text>
                    <text
                      x={530}
                      y={70 + index * 20}
                      fontSize={12}
                      textAnchor="end"
                      fill={theme.muted}
                    >
                      {formatCompact(slice.point.value)} · {slice.percent.toFixed(1)}%
                    </text>
                  </g>
                ))}
              </>
            ) : (
              <>
                {ticks.map((tick, index) => {
                  const y = yScale(tick)
                  return (
                    <g key={`tick-${index}`}>
                      <line
                        x1={margin.left}
                        x2={width - margin.right}
                        y1={y}
                        y2={y}
                        stroke={theme.line}
                        strokeWidth={1}
                        strokeDasharray={tick === 0 ? undefined : '3 4'}
                        opacity={tick === 0 ? 0.9 : 0.65}
                      />
                      <text
                        x={margin.left - 8}
                        y={y + 3.5}
                        textAnchor="end"
                        fontSize={AXIS_FONT}
                        fill={theme.muted}
                      >
                        {formatCompact(tick)}
                      </text>
                    </g>
                  )
                })}

                {resolved.type === 'bar' &&
                  series.map((item, seriesIndex) => {
                    const groupWidth = Math.min(36, band * 0.62)
                    const gap = series.length > 1 ? 1.5 : 0
                    const barWidth = Math.max(
                      2,
                      (groupWidth - gap * (series.length - 1)) / series.length
                    )
                    return item.points.map((point, index) => {
                      const center = margin.left + band * (index + 0.5)
                      const x =
                        center - groupWidth / 2 + seriesIndex * (barWidth + gap)
                      const valueY = yScale(point.value)
                      const baseY = yScale(0)
                      const top = Math.min(valueY, baseY)
                      const barHeight = Math.max(1, Math.abs(baseY - valueY))
                      // 单系列柱状图沿用多色分类配色，多系列按系列分色
                      const color = multiSeries
                        ? item.color
                        : theme.series[index % theme.series.length]
                      return (
                        <g key={`bar-${seriesIndex}-${index}`}>
                          <rect
                            x={x}
                            y={top}
                            width={barWidth}
                            height={barHeight}
                            rx={3}
                            fill={color}
                          >
                            <title>
                              {point.label} · {seriesName(item.key)}:{' '}
                              {formatCompact(point.value)}
                            </title>
                          </rect>
                          {!multiSeries && labels.length <= 16 && (
                            <text
                              x={center}
                              y={top - 6}
                              textAnchor="middle"
                              fontSize={AXIS_FONT}
                              fill={theme.muted}
                            >
                              {formatCompact(point.value)}
                            </text>
                          )}
                        </g>
                      )
                    })
                  })}

                {resolved.type === 'line' || resolved.type === 'area'
                  ? series.map((item, seriesIndex) => {
                      const coords = item.points.map(
                        (point, index) => `${lineX(index)},${yScale(point.value)}`
                      )
                      return (
                        <g key={`line-${seriesIndex}`}>
                          {resolved.type === 'area' && item.points.length > 0 && (
                            <polygon
                              points={[
                                `${lineX(0)},${yScale(0)}`,
                                ...coords,
                                `${lineX(item.points.length - 1)},${yScale(0)}`
                              ].join(' ')}
                              fill={`url(#area-grad-${seriesIndex})`}
                            />
                          )}
                          <polyline
                            points={coords.join(' ')}
                            fill="none"
                            stroke={item.color}
                            strokeWidth={2}
                            strokeLinejoin="round"
                            strokeLinecap="round"
                          />
                          {labels.length <= 24 &&
                            item.points.map((point, index) => (
                              <circle
                                key={`dot-${seriesIndex}-${index}`}
                                cx={lineX(index)}
                                cy={yScale(point.value)}
                                r={3}
                                fill={theme.panel}
                                stroke={item.color}
                                strokeWidth={2}
                              >
                                <title>
                                  {point.label} · {seriesName(item.key)}:{' '}
                                  {formatCompact(point.value)}
                                </title>
                              </circle>
                            ))}
                        </g>
                      )
                    })
                  : null}

                {resolved.type === 'scatter' &&
                  series.map((item, seriesIndex) =>
                    item.points.map((point, index) => (
                      <circle
                        key={`scatter-${seriesIndex}-${index}`}
                        cx={lineX(index)}
                        cy={yScale(point.value)}
                        r={3.6}
                        fill={item.color}
                        opacity={0.9}
                      >
                        <title>
                          {point.label} · {seriesName(item.key)}:{' '}
                          {formatCompact(point.value)}
                        </title>
                      </circle>
                    ))
                  )}

                {labels.map((label, index) => {
                  const isEdge = labels.length > 1 && index === labels.length - 1
                  if (
                    labelStep > 1 &&
                    index % labelStep !== 0 &&
                    !(isEdge && (labels.length - 1) % labelStep >= Math.ceil(labelStep / 2))
                  ) {
                    return null
                  }
                  const x =
                    resolved.type === 'bar'
                      ? margin.left + band * (index + 0.5)
                      : lineX(index)
                  return (
                    <text
                      key={`label-${index}`}
                      x={x}
                      y={height - 14}
                      textAnchor="middle"
                      fontSize={AXIS_FONT}
                      fill={theme.muted}
                      fontFamily="PingFang SC, Microsoft YaHei, sans-serif"
                    >
                      <title>{label}</title>
                      {middleEllipsis(label, labelFit, AXIS_FONT)}
                    </text>
                  )
                })}
              </>
            )}
          </svg>
        </div>
      )}
    </div>
  )
}
