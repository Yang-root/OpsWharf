import type {
  ChartAggregation,
  ChartSort,
  ChartSpec,
  ChartType,
  DashboardState,
  DashboardWidget
} from '../../shared/api'

export const MAX_DASHBOARD_WIDGETS = 12
export const MAX_DASHBOARD_SQL = 8000
export const MAX_DASHBOARD_TITLE = 60
export const MAX_CHART_TITLE = 80

/** 自动刷新间隔白名单；0 表示关闭。 */
export const DASHBOARD_REFRESH_INTERVALS = [0, 60, 300, 900, 1800]
export const DEFAULT_DASHBOARD_REFRESH = 0

const CHART_TYPES: ChartType[] = ['bar', 'line', 'pie', 'area', 'scatter']
const CHART_AGGREGATIONS: ChartAggregation[] = ['sum', 'avg', 'max', 'min', 'count']
const CHART_SORTS: ChartSort[] = ['none', 'asc', 'desc']

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/** 清洗来自渲染层或磁盘的图表配置；列缺失视为无效。 */
export function sanitizeChartSpec(value: unknown): ChartSpec | null {
  if (!isRecord(value)) return null
  const xColumn = readString(value.xColumn)
  if (!xColumn) return null
  if (typeof value.yColumn !== 'string') return null

  const topNInput = typeof value.topN === 'number' && Number.isFinite(value.topN) ? value.topN : 0
  return {
    type: CHART_TYPES.includes(value.type as ChartType) ? (value.type as ChartType) : 'bar',
    xColumn,
    yColumn: value.yColumn.trim(),
    title: readString(value.title).slice(0, MAX_CHART_TITLE),
    aggregation: CHART_AGGREGATIONS.includes(value.aggregation as ChartAggregation)
      ? (value.aggregation as ChartAggregation)
      : 'sum',
    sort: CHART_SORTS.includes(value.sort as ChartSort) ? (value.sort as ChartSort) : 'none',
    topN: Math.max(0, Math.min(50, Math.trunc(topNInput))),
    seriesColumn: readString(value.seriesColumn).slice(0, 128)
  }
}

/** 卡片标题回退：图表标题优先，其次「Y 按 X」。 */
export function defaultWidgetTitle(chart: ChartSpec): string {
  if (chart.title) return chart.title.slice(0, MAX_DASHBOARD_TITLE)
  const yColumn = chart.yColumn || '记录数'
  return `${yColumn} 按 ${chart.xColumn}`.slice(0, MAX_DASHBOARD_TITLE)
}

/** 重复收藏判定使用：压缩空白并去首尾空格。 */
export function normalizeWidgetSql(sql: string): string {
  return sql.replace(/\s+/g, ' ').trim()
}

export function isDashboardRefreshInterval(value: number): boolean {
  return DASHBOARD_REFRESH_INTERVALS.includes(value)
}

export function sanitizeRefreshInterval(value: unknown): number {
  return typeof value === 'number' && isDashboardRefreshInterval(value)
    ? value
    : DEFAULT_DASHBOARD_REFRESH
}

export function sanitizeWidget(value: unknown): DashboardWidget | null {
  if (!isRecord(value)) return null

  const id = readString(value.id)
  const connectionId = readString(value.connectionId)
  const sql = typeof value.sql === 'string' ? value.sql.trim() : ''
  const chart = sanitizeChartSpec(value.chart)
  if (!id || !connectionId || !sql || !chart || sql.length > MAX_DASHBOARD_SQL) return null

  const title = readString(value.title).slice(0, MAX_DASHBOARD_TITLE) || defaultWidgetTitle(chart)
  return {
    id,
    title,
    connectionId,
    connectionName: readString(value.connectionName),
    sql,
    chart,
    createdAt: readString(value.createdAt),
    updatedAt: readString(value.updatedAt)
  }
}

/** 读取磁盘或 IPC 入参时统一清洗；重复 id 只保留首个。 */
export function sanitizeDashboardState(value: unknown): DashboardState {
  if (!isRecord(value)) {
    return { widgets: [], refreshIntervalSeconds: DEFAULT_DASHBOARD_REFRESH }
  }
  const seen = new Set<string>()
  const widgets: DashboardWidget[] = []
  if (Array.isArray(value.widgets)) {
    for (const item of value.widgets) {
      const widget = sanitizeWidget(item)
      if (!widget || seen.has(widget.id)) continue
      seen.add(widget.id)
      widgets.push(widget)
      if (widgets.length >= MAX_DASHBOARD_WIDGETS) break
    }
  }
  return {
    widgets,
    refreshIntervalSeconds: sanitizeRefreshInterval(value.refreshIntervalSeconds)
  }
}

/** 按给定 id 顺序重排；未知 id 丢弃，未出现的卡片追加到末尾。 */
export function reorderByIds(
  widgets: DashboardWidget[],
  ids: string[]
): DashboardWidget[] {
  const byId = new Map(widgets.map((widget) => [widget.id, widget]))
  const used = new Set<string>()
  const next: DashboardWidget[] = []
  for (const id of ids) {
    const widget = byId.get(id)
    if (!widget || used.has(id)) continue
    used.add(id)
    next.push(widget)
  }
  for (const widget of widgets) {
    if (!used.has(widget.id)) next.push(widget)
  }
  return next
}
