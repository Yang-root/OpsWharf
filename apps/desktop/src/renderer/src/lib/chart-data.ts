import type {
  ChartAggregation,
  ChartSort,
  ChartSpec,
  ChartType,
  QueryCell,
  QueryResult
} from '@shared/api'

/** Y 轴使用记录数而不是结果列。 */
export const COUNT_COLUMN = '__count__'
export const MAX_CHART_POINTS = 60
export const MAX_SERIES_POINTS = 12
export const MAX_CHART_SERIES = 4
/** 合并序列的显示名；超过前 4 的序列归入此项。 */
export const OTHER_SERIES = '其他'

const CHART_TYPES: ChartType[] = ['bar', 'line', 'pie', 'area', 'scatter']
const AGGREGATIONS: ChartAggregation[] = ['sum', 'avg', 'max', 'min', 'count']
const SORTS: ChartSort[] = ['none', 'asc', 'desc']
/** 构建阶段最多保留的分类数，避免超大结果占用内存。 */
const MAX_BUILD_BUCKETS = 500

export interface ChartPoint {
  label: string
  value: number
}

export interface ChartSeries {
  key: string
  points: ChartPoint[]
}

export interface ChartData {
  /** X 标签顺序（已排序 / 截断） */
  labels: string[]
  series: ChartSeries[]
  /** 单序列便捷视图，保持现有调用方兼容 */
  points: ChartPoint[]
  total: number
  truncated: boolean
  aggregation: ChartAggregation
  seriesColumn: string | null
}

interface Stat {
  sum: number
  count: number
  max: number
  min: number
}

interface Bucket {
  label: string
  order: number
  stats: Map<string, Stat>
}

export function toNumber(cell: QueryCell): number | null {
  if (typeof cell === 'number') return Number.isFinite(cell) ? cell : null
  if (typeof cell === 'string') {
    const text = cell.trim()
    if (!text) return null
    const value = Number(text)
    return Number.isFinite(value) ? value : null
  }
  return null
}

export function isNumericColumn(result: QueryResult, column: string): boolean {
  const index = result.columns.indexOf(column)
  if (index === -1) return false
  let seen = 0
  for (const row of result.rows.slice(0, 100)) {
    const cell = row[index]
    if (cell === null || cell === '') continue
    if (toNumber(cell) === null) return false
    seen += 1
    if (seen >= 3) return true
  }
  return seen > 0
}

export function numericColumns(result: QueryResult): string[] {
  return result.columns.filter((column) => isNumericColumn(result, column))
}

export function defaultChartSpec(result: QueryResult): ChartSpec {
  const numeric = numericColumns(result)
  const xColumn =
    result.columns.find((column) => !numeric.includes(column)) ?? result.columns[0] ?? ''
  const yColumn = numeric.find((column) => column !== xColumn) ?? numeric[0] ?? COUNT_COLUMN
  return {
    type: 'bar',
    xColumn,
    yColumn,
    title: '',
    aggregation: 'sum',
    sort: 'none',
    topN: 0,
    seriesColumn: ''
  }
}

function normalizeTopN(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0
  return Math.max(0, Math.min(50, Math.trunc(value)))
}

/** 把 AI 或用户配置对齐到当前结果列，缺失时回退到可用列。 */
export function resolveChartSpec(result: QueryResult, spec: ChartSpec | null): ChartSpec {
  const fallback = defaultChartSpec(result)
  if (!spec) return fallback
  const numeric = numericColumns(result)
  const type = CHART_TYPES.includes(spec.type) ? spec.type : fallback.type
  const aggregation = AGGREGATIONS.includes(spec.aggregation as ChartAggregation)
    ? (spec.aggregation as ChartAggregation)
    : 'sum'
  const sort = SORTS.includes(spec.sort as ChartSort) ? (spec.sort as ChartSort) : 'none'

  const xColumn = result.columns.includes(spec.xColumn) ? spec.xColumn : fallback.xColumn
  const yColumn =
    spec.yColumn === '' || spec.yColumn === COUNT_COLUMN
      ? COUNT_COLUMN
      : numeric.includes(spec.yColumn)
        ? spec.yColumn
        : fallback.yColumn

  const seriesCandidate = typeof spec.seriesColumn === 'string' ? spec.seriesColumn.trim() : ''
  const seriesColumn =
    type !== 'pie' &&
    seriesCandidate &&
    seriesCandidate !== xColumn &&
    seriesCandidate !== yColumn &&
    result.columns.includes(seriesCandidate)
      ? seriesCandidate
      : ''

  return {
    type,
    xColumn,
    yColumn,
    title: typeof spec.title === 'string' ? spec.title : '',
    aggregation,
    sort,
    topN: normalizeTopN(spec.topN),
    seriesColumn
  }
}

function addStat(stat: Stat | undefined, value: number): Stat {
  if (!stat) return { sum: value, count: 1, max: value, min: value }
  return {
    sum: stat.sum + value,
    count: stat.count + 1,
    max: Math.max(stat.max, value),
    min: Math.min(stat.min, value)
  }
}

function mergeStat(target: Stat | undefined, source: Stat): Stat {
  if (!target) return { ...source }
  return {
    sum: target.sum + source.sum,
    count: target.count + source.count,
    max: Math.max(target.max, source.max),
    min: Math.min(target.min, source.min)
  }
}

function statValue(stat: Stat, aggregation: ChartAggregation): number {
  switch (aggregation) {
    case 'avg':
      return stat.count > 0 ? stat.sum / stat.count : 0
    case 'max':
      return stat.max
    case 'min':
      return stat.min
    case 'count':
      return stat.count
    default:
      return stat.sum
  }
}

/**
 * 按分类聚合，可选按第二列拆分序列。
 * 单序列最多 60 点、多序列最多 12 个标签 × 4 条序列；缺失值补 0。
 */
export function buildChartData(result: QueryResult, spec: ChartSpec): ChartData {
  const aggregation = AGGREGATIONS.includes(spec.aggregation as ChartAggregation)
    ? (spec.aggregation as ChartAggregation)
    : 'sum'
  const sort = SORTS.includes(spec.sort as ChartSort) ? (spec.sort as ChartSort) : 'none'
  const topN = normalizeTopN(spec.topN)
  const useSeries = Boolean(spec.seriesColumn) && spec.type !== 'pie'

  const empty: ChartData = {
    labels: [],
    series: [],
    points: [],
    total: 0,
    truncated: false,
    aggregation,
    seriesColumn: useSeries ? (spec.seriesColumn as string) : null
  }

  const xIndex = result.columns.indexOf(spec.xColumn)
  if (xIndex === -1) return empty
  const countMode =
    aggregation === 'count' || spec.yColumn === COUNT_COLUMN || spec.yColumn === ''
  const yIndex = countMode ? -1 : result.columns.indexOf(spec.yColumn)
  if (!countMode && yIndex === -1) return empty
  const seriesIndex =
    useSeries && spec.seriesColumn ? result.columns.indexOf(spec.seriesColumn) : -1
  const seriesColumn = seriesIndex >= 0 ? (spec.seriesColumn as string) : ''
  if (useSeries && !seriesColumn) return { ...empty, seriesColumn: null }

  const buckets = new Map<string, Bucket>()
  let truncated = false

  for (const row of result.rows) {
    const raw = row[xIndex]
    const label = raw === null || raw === '' ? '(空)' : String(raw)
    const value = yIndex === -1 || aggregation === 'count' ? 1 : toNumber(row[yIndex])
    if (value === null) continue

    let bucket = buckets.get(label)
    if (!bucket) {
      if (buckets.size >= MAX_BUILD_BUCKETS) {
        truncated = true
        continue
      }
      bucket = { label, order: buckets.size, stats: new Map() }
      buckets.set(label, bucket)
    }
    const rawSeries = seriesColumn ? row[seriesIndex] : ''
    const key = rawSeries === null || rawSeries === '' ? '(空)' : String(rawSeries)
    bucket.stats.set(key, addStat(bucket.stats.get(key), value))
  }

  if (buckets.size === 0) return { ...empty, seriesColumn: seriesColumn || null }

  // 多序列：按序列总量取前 4，其余合并为「其他」
  let seriesKeys: string[] = ['']
  let otherKeys = new Set<string>()
  if (seriesColumn) {
    const totals = new Map<string, number>()
    for (const bucket of buckets.values()) {
      for (const [key, stat] of bucket.stats) {
        totals.set(key, (totals.get(key) ?? 0) + statValue(stat, aggregation))
      }
    }
    const ranked = [...totals].sort((a, b) => b[1] - a[1]).map(([key]) => key)
    seriesKeys = ranked.slice(0, MAX_CHART_SERIES)
    otherKeys = new Set(ranked.slice(MAX_CHART_SERIES))
    if (otherKeys.size > 0 && !seriesKeys.includes(OTHER_SERIES)) {
      seriesKeys = [...seriesKeys, OTHER_SERIES]
    }
  }

  const buildValues = (bucket: Bucket): Map<string, number> => {
    const values = new Map<string, number>()
    if (!seriesColumn) {
      const stat = bucket.stats.get('') ?? bucket.stats.values().next().value
      values.set('', stat ? statValue(stat, aggregation) : 0)
      return values
    }
    for (const key of seriesKeys) {
      if (key === OTHER_SERIES) {
        let merged: Stat | undefined
        for (const other of otherKeys) {
          const stat = bucket.stats.get(other)
          if (stat) merged = mergeStat(merged, stat)
        }
        values.set(key, merged ? statValue(merged, aggregation) : 0)
      } else {
        const stat = bucket.stats.get(key)
        values.set(key, stat ? statValue(stat, aggregation) : 0)
      }
    }
    return values
  }

  const entries = [...buckets.values()].map((bucket) => ({
    bucket,
    values: buildValues(bucket),
    total: seriesColumn
      ? [...buildValues(bucket).values()].reduce((sum, value) => sum + value, 0)
      : (buildValues(bucket).get('') ?? 0)
  }))

  let ordered = entries
  if (sort !== 'none' || topN > 0) {
    const direction = sort === 'asc' ? 1 : -1
    ordered = [...entries].sort((a, b) => (a.total - b.total) * direction)
  }

  if (topN > 0 && ordered.length > topN) ordered = ordered.slice(0, topN)
  const limit = seriesColumn ? MAX_SERIES_POINTS : MAX_CHART_POINTS
  if (ordered.length > limit) {
    ordered = ordered.slice(0, limit)
    truncated = true
  }

  const labels = ordered.map((entry) => entry.bucket.label)
  const series: ChartSeries[] = seriesKeys.map((key) => ({
    key,
    points: ordered.map((entry) => ({
      label: entry.bucket.label,
      value: entry.values.get(key) ?? 0
    }))
  }))
  const points = ordered.map((entry) => ({
    label: entry.bucket.label,
    value: seriesColumn
      ? [...entry.values.values()].reduce((sum, value) => sum + value, 0)
      : (entry.values.get('') ?? 0)
  }))
  const total = points.reduce((sum, point) => sum + point.value, 0)

  return {
    labels,
    series,
    points,
    total,
    truncated,
    aggregation,
    seriesColumn: seriesColumn || null
  }
}

export function formatCompact(value: number): string {
  const abs = Math.abs(value)
  if (abs >= 1e8) return `${trimDecimal(value / 1e8)}亿`
  if (abs >= 1e4) return `${trimDecimal(value / 1e4)}万`
  const digits = abs > 0 && abs < 1 ? 4 : 2
  return new Intl.NumberFormat('zh-CN', { maximumFractionDigits: digits }).format(value)
}

/** 用户是否明确要求图表/可视化。 */
export function isChartIntent(text: string): boolean {
  return /(图表|可视化|条形图|柱状图|饼图|折线图|面积图|散点图|趋势图|画图|图形|chart|graph)/i.test(text)
}

function trimDecimal(value: number): string {
  const digits = Math.abs(value) >= 100 ? 0 : Math.abs(value) >= 10 ? 1 : 2
  return value.toFixed(digits).replace(/\.?0+$/, '')
}
