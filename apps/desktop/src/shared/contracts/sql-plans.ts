/** SQL 优化：只执行 EXPLAIN，不执行原 SQL，也不自动执行 DDL。 */
export type SqlOptimizeDialect = 'mysql' | 'postgres'

export interface SqlExplainInput {
  connectionId: string
  sql: string
}

export interface SqlExplainCompareInput extends SqlExplainInput {
  candidateSql: string
}

export type SqlPlanAccessKind = 'fullScan' | 'fullIndex' | 'index' | 'other'

export interface SqlPlanNode {
  /** table：真实表 / 视图；operation：连接、排序、聚合等计划节点 */
  kind: 'table' | 'operation'
  table: string
  alias: string | null
  accessType: string
  accessKind: SqlPlanAccessKind
  key: string | null
  rows: number | null
  filteredPercent: number | null
  cost: number | null
  extra: string[]
}

export type SqlSuggestionSeverity = 'info' | 'warning' | 'critical'
export type SqlSuggestionKind = 'index' | 'rewrite' | 'general'

export interface SqlOptimizationSuggestion {
  id: string
  kind: SqlSuggestionKind
  severity: SqlSuggestionSeverity
  title: string
  detail: string
  table?: string
  columns?: string[]
  /** 供人工复制；工具不会执行 */
  ddl?: string
}

export interface SqlExplainPlan {
  dialect: SqlOptimizeDialect
  sql: string
  nodes: SqlPlanNode[]
  warnings: string[]
  totalCost: number | null
  /** 各表节点预估扫描行数之和 */
  totalRows: number | null
  rawPlan: string
  durationMs: number
}

export interface SqlOptimizationReport extends SqlExplainPlan {
  suggestions: SqlOptimizationSuggestion[]
}

export interface SqlOptimizationCompare {
  original: SqlOptimizationReport
  candidate: SqlOptimizationReport
  costDeltaPercent: number | null
  rowsDeltaPercent: number | null
  verdict: 'better' | 'worse' | 'similar' | 'unknown'
  summary: string
}
