import { describe, expect, it } from 'vitest'
import type { ChartSpec, QueryResult } from '@shared/api'
import {
  COUNT_COLUMN,
  MAX_CHART_POINTS,
  MAX_SERIES_POINTS,
  OTHER_SERIES,
  buildChartData,
  defaultChartSpec,
  formatCompact,
  isChartIntent,
  isNumericColumn,
  numericColumns,
  resolveChartSpec,
  toNumber
} from './chart-data'

function result(columns: string[], rows: QueryResult['rows']): QueryResult {
  return {
    columns,
    rows,
    rowCount: rows.length,
    durationMs: 3,
    truncated: false
  }
}

function spec(input: Partial<ChartSpec> & Pick<ChartSpec, 'type' | 'xColumn' | 'yColumn'>): ChartSpec {
  return { title: '', ...input }
}

const sample = result(
  ['城市', '人数', '备注'],
  [
    ['上海', 2000, 'a'],
    ['北京', '1500', 'b'],
    ['上海', 500, 'c'],
    ['广州', null, 'd'],
    ['深圳', 'n/a', 'e']
  ]
)

const sales = result(
  ['城市', '品类', '金额'],
  [
    ['上海', 'A', 10],
    ['上海', 'B', 5],
    ['北京', 'A', 20],
    ['北京', 'C', 7],
    ['深圳', 'B', 3],
    ['深圳', 'D', 1],
    ['广州', 'E', 2]
  ]
)

describe('toNumber', () => {
  it('解析数字与数字字符串', () => {
    expect(toNumber(12)).toBe(12)
    expect(toNumber(' 3.5 ')).toBe(3.5)
    expect(toNumber('')).toBeNull()
    expect(toNumber(null)).toBeNull()
    expect(toNumber('abc')).toBeNull()
  })
})

describe('numericColumns', () => {
  it('识别数值列', () => {
    expect(isNumericColumn(sample, '人数')).toBe(true)
    expect(isNumericColumn(sample, '城市')).toBe(false)
    expect(numericColumns(sample)).toEqual(['人数'])
  })

  it('样本中混有非数值时判定为非数值列', () => {
    const mixed = result(['值'], [[1], ['x'], [3]])
    expect(isNumericColumn(mixed, '值')).toBe(false)
  })
})

describe('defaultChartSpec', () => {
  it('优先选择非数值列作为 X，数值列作为 Y', () => {
    expect(defaultChartSpec(sample)).toEqual({
      type: 'bar',
      xColumn: '城市',
      yColumn: '人数',
      title: '',
      aggregation: 'sum',
      sort: 'none',
      topN: 0,
      seriesColumn: ''
    })
  })

  it('没有数值列时按记录数统计', () => {
    const textOnly = result(['城市'], [['上海'], ['北京']])
    expect(defaultChartSpec(textOnly)).toEqual({
      type: 'bar',
      xColumn: '城市',
      yColumn: COUNT_COLUMN,
      title: '',
      aggregation: 'sum',
      sort: 'none',
      topN: 0,
      seriesColumn: ''
    })
  })
})

describe('resolveChartSpec', () => {
  it('保留有效配置并回退非法列', () => {
    expect(
      resolveChartSpec(sample, { type: 'pie', xColumn: '城市', yColumn: '人数', title: '分布' })
    ).toEqual({
      type: 'pie',
      xColumn: '城市',
      yColumn: '人数',
      title: '分布',
      aggregation: 'sum',
      sort: 'none',
      topN: 0,
      seriesColumn: ''
    })

    expect(
      resolveChartSpec(sample, { type: 'line', xColumn: '不存在', yColumn: '也不存在', title: '' })
    ).toEqual({
      type: 'line',
      xColumn: '城市',
      yColumn: '人数',
      title: '',
      aggregation: 'sum',
      sort: 'none',
      topN: 0,
      seriesColumn: ''
    })
  })

  it('保留合法的序列列，饼图忽略', () => {
    const barSpec = spec({ type: 'bar', xColumn: '城市', yColumn: '人数', seriesColumn: '备注' })
    expect(resolveChartSpec(sample, barSpec).seriesColumn).toBe('备注')

    const pieSpec = spec({ type: 'pie', xColumn: '城市', yColumn: '人数', seriesColumn: '备注' })
    expect(resolveChartSpec(sample, pieSpec).seriesColumn).toBe('')
  })

  it('topN 限制在 0-50，空 Y 列按记录数统计', () => {
    const resolved = resolveChartSpec(
      sample,
      spec({ type: 'bar', xColumn: '城市', yColumn: '', topN: 99 })
    )
    expect(resolved.topN).toBe(50)
    expect(resolved.yColumn).toBe(COUNT_COLUMN)

    const negative = resolveChartSpec(
      sample,
      spec({ type: 'bar', xColumn: '城市', yColumn: '人数', topN: -3 })
    )
    expect(negative.topN).toBe(0)
  })
})

describe('buildChartData', () => {
  it('按分类聚合数值并跳过非法值', () => {
    const data = buildChartData(sample, spec({ type: 'bar', xColumn: '城市', yColumn: '人数' }))
    expect(data.points).toEqual([
      { label: '上海', value: 2500 },
      { label: '北京', value: 1500 }
    ])
    expect(data.total).toBe(4000)
    expect(data.truncated).toBe(false)
    expect(data.aggregation).toBe('sum')
    expect(data.seriesColumn).toBeNull()
    expect(data.series).toEqual([
      {
        key: '',
        points: [
          { label: '上海', value: 2500 },
          { label: '北京', value: 1500 }
        ]
      }
    ])
  })

  it('按记录数统计，空 Y 列同样按记录数', () => {
    const counted = buildChartData(
      sample,
      spec({ type: 'pie', xColumn: '城市', yColumn: COUNT_COLUMN })
    )
    expect(counted.points).toEqual([
      { label: '上海', value: 2 },
      { label: '北京', value: 1 },
      { label: '广州', value: 1 },
      { label: '深圳', value: 1 }
    ])
    expect(counted.total).toBe(5)

    const emptyY = buildChartData(sample, spec({ type: 'bar', xColumn: '城市', yColumn: '' }))
    expect(emptyY.total).toBe(5)
  })

  it('支持平均、最大、最小聚合', () => {
    const avg = buildChartData(
      sample,
      spec({ type: 'bar', xColumn: '城市', yColumn: '人数', aggregation: 'avg' })
    )
    expect(avg.points).toEqual([
      { label: '上海', value: 1250 },
      { label: '北京', value: 1500 }
    ])

    const max = buildChartData(
      sample,
      spec({ type: 'bar', xColumn: '城市', yColumn: '人数', aggregation: 'max' })
    )
    expect(max.points[0]).toEqual({ label: '上海', value: 2000 })

    const min = buildChartData(
      sample,
      spec({ type: 'bar', xColumn: '城市', yColumn: '人数', aggregation: 'min' })
    )
    expect(min.points[0]).toEqual({ label: '上海', value: 500 })
  })

  it('支持升序 / 降序排序与 Top N', () => {
    const asc = buildChartData(
      sample,
      spec({ type: 'bar', xColumn: '城市', yColumn: '人数', sort: 'asc' })
    )
    expect(asc.points.map((point) => point.label)).toEqual(['北京', '上海'])

    const top = buildChartData(
      sample,
      spec({ type: 'bar', xColumn: '城市', yColumn: '人数', sort: 'desc', topN: 1 })
    )
    expect(top.points).toEqual([{ label: '上海', value: 2500 }])
    expect(top.truncated).toBe(false)
  })

  it('按第二列拆分序列，超出前 4 的合并为其他', () => {
    const data = buildChartData(
      sales,
      spec({ type: 'bar', xColumn: '城市', yColumn: '金额', seriesColumn: '品类' })
    )
    expect(data.labels).toEqual(['上海', '北京', '深圳', '广州'])
    expect(data.seriesColumn).toBe('品类')
    expect(data.series.map((item) => item.key)).toEqual(['A', 'B', 'C', 'E', OTHER_SERIES])
    expect(data.series[0].points.map((point) => point.value)).toEqual([10, 20, 0, 0])
    expect(data.series[1].points.map((point) => point.value)).toEqual([5, 0, 3, 0])
    expect(data.series[4].points.map((point) => point.value)).toEqual([0, 0, 1, 0])
    expect(data.points.map((point) => point.value)).toEqual([15, 27, 4, 2])
    expect(data.total).toBe(48)
  })

  it('饼图忽略序列列', () => {
    const data = buildChartData(
      sales,
      spec({ type: 'pie', xColumn: '城市', yColumn: '金额', seriesColumn: '品类' })
    )
    expect(data.seriesColumn).toBeNull()
    expect(data.series).toHaveLength(1)
    expect(data.points).toEqual([
      { label: '上海', value: 15 },
      { label: '北京', value: 27 },
      { label: '深圳', value: 4 },
      { label: '广州', value: 2 }
    ])
  })

  it('超过上限时截断并标记 truncated', () => {
    const rows = Array.from({ length: 70 }, (_, index) => [`C${index}`, index + 1])
    const wide = result(['类别', '值'], rows)
    const data = buildChartData(
      wide,
      spec({ type: 'bar', xColumn: '类别', yColumn: '值', sort: 'desc' })
    )
    expect(data.points).toHaveLength(MAX_CHART_POINTS)
    expect(data.truncated).toBe(true)

    const seriesRows = Array.from({ length: 15 }, (_, index) => [
      `C${index}`,
      'A',
      index + 1
    ])
    const seriesWide = result(['类别', '品类', '值'], seriesRows)
    const seriesData = buildChartData(
      seriesWide,
      spec({ type: 'line', xColumn: '类别', yColumn: '值', seriesColumn: '品类' })
    )
    expect(seriesData.labels).toHaveLength(MAX_SERIES_POINTS)
    expect(seriesData.truncated).toBe(true)
  })

  it('列不存在时返回空数据', () => {
    const data = buildChartData(
      sample,
      spec({ type: 'bar', xColumn: '不存在', yColumn: '人数' })
    )
    expect(data.points).toEqual([])

    const seriesMissing = buildChartData(
      sample,
      spec({ type: 'bar', xColumn: '城市', yColumn: '人数', seriesColumn: '不存在' })
    )
    expect(seriesMissing.points).toEqual([])
    expect(seriesMissing.seriesColumn).toBeNull()
  })
})

describe('formatCompact', () => {
  it('按万/亿缩写', () => {
    expect(formatCompact(999)).toBe('999')
    expect(formatCompact(12000)).toBe('1.2万')
    expect(formatCompact(120000000)).toBe('1.2亿')
  })
})

describe('isChartIntent', () => {
  it('识别图表相关请求', () => {
    expect(isChartIntent('按照城市生成条形图')).toBe(true)
    expect(isChartIntent('把结果做成可视化')).toBe(true)
    expect(isChartIntent('画一个面积图')).toBe(true)
    expect(isChartIntent('用散点图看分布')).toBe(true)
    expect(isChartIntent('show me a chart')).toBe(true)
    expect(isChartIntent('查询最近 10 条订单')).toBe(false)
  })
})
