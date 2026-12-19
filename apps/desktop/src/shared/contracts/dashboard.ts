import type { ChartSpec } from './charts'

/** 欢迎页活跃热力图：按本地日期聚合的 Agent 自动化运维操作次数。 */
export interface ActivitySummary {
  counts: Record<string, number>
  updatedAt: string
}

/** 仪表盘图表卡片；sql 为收藏时执行的单条只读查询。 */
export interface DashboardWidget {
  id: string
  title: string
  connectionId: string
  connectionName: string
  sql: string
  chart: ChartSpec
  createdAt: string
  updatedAt: string
}

export interface DashboardState {
  widgets: DashboardWidget[]
  /** 自动刷新间隔（秒）；0 表示关闭 */
  refreshIntervalSeconds: number
}

export interface DashboardWidgetInput {
  /** 传入时更新已有卡片 */
  id?: string
  /** 新建时可选；更新时省略表示保留原卡片标题 */
  title?: string
  connectionId: string
  sql: string
  chart: ChartSpec
}

export interface DashboardSaveResult {
  state: DashboardState
  widgetId: string
  created: boolean
}
