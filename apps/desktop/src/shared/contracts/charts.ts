/** 图表类型：柱状 / 折线 / 饼图 / 面积 / 散点。 */
export type ChartType = 'bar' | 'line' | 'pie' | 'area' | 'scatter'

/** 图表聚合方式。 */
export type ChartAggregation = 'sum' | 'avg' | 'max' | 'min' | 'count'

/** 图表排序方式。 */
export type ChartSort = 'none' | 'asc' | 'desc'

/** 工作区图表配置；yColumn 为空字符串时按记录数统计。 */
export interface ChartSpec {
  type: ChartType
  xColumn: string
  yColumn: string
  title: string
  /** 聚合方式，默认 sum；count 不依赖 yColumn */
  aggregation?: ChartAggregation
  /** 排序方式，默认 none（按结果出现顺序） */
  sort?: ChartSort
  /** 取前 N 个分类，0 / 未设置为全部，最大 50 */
  topN?: number
  /** 可选：按该列拆分多序列；饼图忽略 */
  seriesColumn?: string
}
