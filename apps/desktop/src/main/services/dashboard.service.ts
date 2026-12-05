import { randomUUID } from 'node:crypto'
import type {
  DashboardSaveResult,
  DashboardState,
  DashboardWidget,
  DashboardWidgetInput
} from '../../shared/api'
import { readConnections } from '../models/connection.repository'
import {
  readDashboard,
  withDashboardLock,
  writeDashboard
} from '../models/dashboard.repository'
import {
  MAX_DASHBOARD_SQL,
  MAX_DASHBOARD_TITLE,
  MAX_DASHBOARD_WIDGETS,
  defaultWidgetTitle,
  isDashboardRefreshInterval,
  normalizeWidgetSql,
  reorderByIds,
  sanitizeChartSpec
} from './dashboard.model'
import { assertReadOnlySql } from './sql-guard'
import { dialectOf } from './sql-dialect'

export async function listDashboard(): Promise<DashboardState> {
  return readDashboard()
}

/**
 * 收藏 / 更新卡片：只接受单条只读 SQL；同一连接与归一化 SQL 视为同一张卡片。
 */
export async function saveDashboardWidget(
  input: DashboardWidgetInput
): Promise<DashboardSaveResult> {
  return withDashboardLock(async () => {
    const state = await readDashboard()
    const connectionId = typeof input.connectionId === 'string' ? input.connectionId.trim() : ''
    if (!connectionId) throw new Error('缺少连接 ID')

    const connection = (await readConnections()).find((item) => item.id === connectionId)

    if (typeof input.sql !== 'string' || !input.sql.trim()) throw new Error('SQL 不能为空')
    if (input.sql.length > MAX_DASHBOARD_SQL) {
      throw new Error(`SQL 最多 ${MAX_DASHBOARD_SQL} 个字符`)
    }
    const sql = assertReadOnlySql(input.sql, dialectOf(connection?.type))

    const chart = sanitizeChartSpec(input.chart)
    if (!chart) throw new Error('图表配置无效，请重新选择图表类型与列')

    const explicitId = typeof input.id === 'string' ? input.id.trim() : ''
    let index = explicitId
      ? state.widgets.findIndex((widget) => widget.id === explicitId)
      : -1
    if (explicitId && index === -1) throw new Error('仪表盘卡片不存在')

    if (index === -1) {
      const key = normalizeWidgetSql(sql)
      index = state.widgets.findIndex(
        (widget) =>
          widget.connectionId === connectionId && normalizeWidgetSql(widget.sql) === key
      )
    }
    const created = index === -1

    const titleInput =
      typeof input.title === 'string'
        ? input.title.trim().slice(0, MAX_DASHBOARD_TITLE)
        : ''
    const now = new Date().toISOString()
    let widgetId: string
    let widgets: DashboardWidget[]

    if (index >= 0) {
      const previous = state.widgets[index]
      widgetId = previous.id
      const next: DashboardWidget = {
        ...previous,
        connectionId,
        connectionName: connection?.name ?? previous.connectionName,
        sql,
        chart,
        title: titleInput || previous.title,
        updatedAt: now
      }
      widgets = state.widgets.map((widget, position) => (position === index ? next : widget))
    } else {
      if (!connection) throw new Error('连接不存在')
      if (state.widgets.length >= MAX_DASHBOARD_WIDGETS) {
        throw new Error(`仪表盘最多 ${MAX_DASHBOARD_WIDGETS} 张卡片`)
      }
      widgetId = randomUUID()
      const widget: DashboardWidget = {
        id: widgetId,
        title: titleInput || defaultWidgetTitle(chart),
        connectionId,
        connectionName: connection.name,
        sql,
        chart,
        createdAt: now,
        updatedAt: now
      }
      widgets = [...state.widgets, widget]
    }

    const nextState: DashboardState = { ...state, widgets }
    await writeDashboard(nextState)
    return { state: nextState, widgetId, created }
  })
}

export async function removeDashboardWidget(id: string): Promise<DashboardState> {
  return withDashboardLock(async () => {
    const state = await readDashboard()
    const nextState = {
      ...state,
      widgets: state.widgets.filter((widget) => widget.id !== id)
    }
    await writeDashboard(nextState)
    return nextState
  })
}

export async function reorderDashboardWidgets(ids: string[]): Promise<DashboardState> {
  return withDashboardLock(async () => {
    const state = await readDashboard()
    const order = Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : []
    const nextState = { ...state, widgets: reorderByIds(state.widgets, order) }
    await writeDashboard(nextState)
    return nextState
  })
}

export async function setDashboardRefreshInterval(seconds: number): Promise<DashboardState> {
  if (!isDashboardRefreshInterval(seconds)) {
    throw new Error('自动刷新间隔不合法')
  }
  return withDashboardLock(async () => {
    const state = await readDashboard()
    const nextState = { ...state, refreshIntervalSeconds: seconds }
    await writeDashboard(nextState)
    return nextState
  })
}
