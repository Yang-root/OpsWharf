import { describe, expect, it } from 'vitest'
import type { DashboardWidget } from '../../shared/api'
import {
  DEFAULT_DASHBOARD_REFRESH,
  MAX_DASHBOARD_WIDGETS,
  defaultWidgetTitle,
  normalizeWidgetSql,
  reorderByIds,
  sanitizeChartSpec,
  sanitizeDashboardState,
  sanitizeRefreshInterval,
  sanitizeWidget
} from './dashboard.model'

function widget(id: string, overrides: Partial<DashboardWidget> = {}): DashboardWidget {
  return {
    id,
    title: `卡片 ${id}`,
    connectionId: 'conn-1',
    connectionName: '测试连接',
    sql: 'select 1',
    chart: {
      type: 'bar',
      xColumn: '城市',
      yColumn: '人数',
      title: ''
    },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides
  }
}

describe('sanitizeChartSpec', () => {
  it('补全默认值并回退非法枚举', () => {
    expect(
      sanitizeChartSpec({
        type: 'radar',
        xColumn: ' 城市 ',
        yColumn: '人数',
        title: ' 分布 ',
        aggregation: 'median',
        sort: 'random',
        topN: 99,
        seriesColumn: ' 渠道 '
      })
    ).toEqual({
      type: 'bar',
      xColumn: '城市',
      yColumn: '人数',
      title: '分布',
      aggregation: 'sum',
      sort: 'none',
      topN: 50,
      seriesColumn: '渠道'
    })
  })

  it('允许空 Y 列（按记录数），缺少 X 列时返回 null', () => {
    const chart = sanitizeChartSpec({ type: 'pie', xColumn: '城市', yColumn: '' })
    expect(chart?.yColumn).toBe('')
    expect(chart?.type).toBe('pie')
    expect(sanitizeChartSpec({ type: 'bar', xColumn: '  ', yColumn: '' })).toBeNull()
    expect(sanitizeChartSpec({ type: 'bar', xColumn: '城市', yColumn: 1 })).toBeNull()
  })
})

describe('defaultWidgetTitle', () => {
  it('优先图表标题，否则使用 Y 按 X', () => {
    expect(
      defaultWidgetTitle({ type: 'bar', xColumn: '城市', yColumn: '人数', title: '人数分布' })
    ).toBe('人数分布')
    expect(defaultWidgetTitle({ type: 'bar', xColumn: '城市', yColumn: '人数', title: '' })).toBe(
      '人数 按 城市'
    )
    expect(defaultWidgetTitle({ type: 'bar', xColumn: '城市', yColumn: '', title: '' })).toBe(
      '记录数 按 城市'
    )
  })
})

describe('normalizeWidgetSql', () => {
  it('压缩空白用于重复收藏判定', () => {
    expect(normalizeWidgetSql('  select  *\n from  t  ')).toBe('select * from t')
  })
})

describe('sanitizeRefreshInterval', () => {
  it('只接受白名单，其他回退关闭', () => {
    expect(sanitizeRefreshInterval(300)).toBe(300)
    expect(sanitizeRefreshInterval(120)).toBe(DEFAULT_DASHBOARD_REFRESH)
    expect(sanitizeRefreshInterval('300')).toBe(DEFAULT_DASHBOARD_REFRESH)
  })
})

describe('sanitizeWidget', () => {
  it('清洗字段并回退标题', () => {
    const cleaned = sanitizeWidget({
      id: ' w1 ',
      title: '   ',
      connectionId: 'conn-1',
      connectionName: ' 主库 ',
      sql: ' select 1 ',
      chart: { type: 'line', xColumn: 'day', yColumn: 'orders', title: '' },
      createdAt: '2026-01-01',
      updatedAt: '2026-01-02'
    })
    expect(cleaned?.id).toBe('w1')
    expect(cleaned?.title).toBe('orders 按 day')
    expect(cleaned?.connectionName).toBe('主库')
    expect(cleaned?.sql).toBe('select 1')
  })

  it('缺少关键字段时丢弃', () => {
    expect(sanitizeWidget({ id: '', connectionId: 'c', sql: 'select 1', chart: {} })).toBeNull()
    expect(sanitizeWidget({ id: 'w', connectionId: '', sql: 'select 1', chart: {} })).toBeNull()
    expect(sanitizeWidget({ id: 'w', connectionId: 'c', sql: ' ', chart: {} })).toBeNull()
    expect(
      sanitizeWidget({
        id: 'w',
        connectionId: 'c',
        sql: 'select 1',
        chart: { xColumn: '', yColumn: '' }
      })
    ).toBeNull()
  })
})

describe('sanitizeDashboardState', () => {
  it('去重、截断并回退刷新间隔', () => {
    const widgets = Array.from({ length: MAX_DASHBOARD_WIDGETS + 3 }, (_, index) =>
      widget(`w${index}`)
    )
    const state = sanitizeDashboardState({
      widgets: [...widgets, widget('w0')],
      refreshIntervalSeconds: 120
    })
    expect(state.widgets).toHaveLength(MAX_DASHBOARD_WIDGETS)
    expect(state.widgets[0].id).toBe('w0')
    expect(state.refreshIntervalSeconds).toBe(DEFAULT_DASHBOARD_REFRESH)
  })

  it('非法结构返回空状态', () => {
    expect(sanitizeDashboardState(null)).toEqual({
      widgets: [],
      refreshIntervalSeconds: DEFAULT_DASHBOARD_REFRESH
    })
  })
})

describe('reorderByIds', () => {
  it('按 id 顺序重排，未知 id 丢弃，缺失卡片追加', () => {
    const items = [widget('a'), widget('b'), widget('c')]
    expect(reorderByIds(items, ['c', 'unknown', 'a']).map((item) => item.id)).toEqual([
      'c',
      'a',
      'b'
    ])
    expect(reorderByIds(items, []).map((item) => item.id)).toEqual(['a', 'b', 'c'])
    expect(reorderByIds(items, ['a', 'a', 'b']).map((item) => item.id)).toEqual(['a', 'b', 'c'])
  })
})
