import type { SshMetrics } from './ssh'

export type QueryCell = string | number | boolean | null

export interface QueryInput {
  connectionId: string
  sql: string
}

export interface QueryPageInfo {
  pageable?: boolean
  offset: number
  limit: number
  hasMore: boolean
}

export interface QueryPageInput {
  connectionId: string
  sql: string
  offset: number
  /** 每页行数，默认 500，范围 1–2000 */
  limit?: number
}

export interface QueryResult {
  columns: string[]
  rows: QueryCell[][]
  rowCount: number
  durationMs: number
  truncated: boolean
  /** SELECT 查询的分页信息；非 SELECT 不用于翻页 */
  page?: QueryPageInfo
}

/** SQL 对象浏览器：只返回元数据，不返回表数据。 */
export interface SqlObjectConnectionInput {
  connectionId: string
}

export interface SqlObjectTablesInput {
  connectionId: string
  namespace: string
}

export interface SqlObjectColumnsInput {
  connectionId: string
  namespace: string
  table: string
}

export interface SqlObjectNamespace {
  name: string
  kind: 'database' | 'schema'
  isCurrent: boolean
}

export interface SqlObjectTable {
  name: string
  type: 'table' | 'view'
  /** 表注释；SQLite 与权限不足时不提供 */
  comment?: string
}

export interface SqlObjectColumn {
  /** Same-schema, single-column foreign key from the database catalog. */
  references?: { table: string; column: string }
  name: string
  type: string
  nullable: boolean
  primaryKey: boolean
  /** 字段注释；SQLite 与权限不足时不提供 */
  comment?: string
}

/** MongoDB 只读结构化查询：不提供 shell 或任意 db.command。 */
export type MongoOperation = 'find' | 'aggregate' | 'count' | 'distinct'

export interface MongoObjectInput {
  connectionId: string
}

export interface MongoCollectionInput {
  connectionId: string
  database: string
}

export interface MongoIndexInput {
  connectionId: string
  database: string
  collection: string
}

export interface MongoDatabaseInfo {
  name: string
  /** listDatabases 无权限时回退为连接串默认库 */
  fallback: boolean
}

export interface MongoCollectionInfo {
  name: string
  type: 'collection' | 'view'
}

export interface MongoIndexInfo {
  name: string
  keys: string
  unique: boolean
}

export interface MongoFindInput {
  connectionId: string
  database: string
  collection: string
  filter?: Record<string, unknown>
  projection?: Record<string, unknown>
  sort?: Record<string, unknown>
  /** 默认 200，范围 1–2000 */
  limit?: number
  skip?: number
}

export interface MongoAggregateInput {
  connectionId: string
  database: string
  collection: string
  pipeline: Record<string, unknown>[]
  /** 默认 200，范围 1–2000 */
  limit?: number
}

export interface MongoCountInput {
  connectionId: string
  database: string
  collection: string
  filter?: Record<string, unknown>
}

export interface MongoDistinctInput {
  connectionId: string
  database: string
  collection: string
  field: string
  filter?: Record<string, unknown>
  /** 默认 200，范围 1–2000 */
  limit?: number
}

export interface MongoQueryResult {
  columns: string[]
  rows: QueryCell[][]
  rowCount: number
  durationMs: number
  truncated: boolean
  /** canonical EJSON 文本，供 JSON 视图与导出使用 */
  json: string
}

export interface MongoExportInput {
  defaultName: string
  json: string
}

export interface ExportCsvInput {
  defaultName: string
  columns: string[]
  rows: QueryCell[][]
}

export interface ExportCsvResult {
  saved: boolean
  path?: string
}

/** 写操作：仅允许 DML，DDL 与多语句在守卫层拒绝。 */
export type SqlWriteKind = 'insert' | 'update' | 'delete'

export interface QueryImpactInput {
  connectionId: string
  sql: string
}

export interface QueryImpact {
  mode: 'read' | 'write'
  kind: SqlWriteKind | null
  /** 去注释、去结尾分号后的单条语句 */
  statement: string
  /** 仅写语句返回：INSERT 为 1，UPDATE/DELETE 为 EXPLAIN 估算；无法预估为 null */
  estimatedRows: number | null
}

export interface QueryWriteInput {
  connectionId: string
  sql: string
  /** 必须与连接名称完全一致（trim 后） */
  confirmText: string
}

export interface QueryWriteResult {
  kind: SqlWriteKind
  affectedRows: number
  durationMs: number
}

export type ExportFormat = 'csv' | 'json'

export interface ExportResultInput {
  defaultName: string
  format: ExportFormat
  columns: string[]
  rows: QueryCell[][]
}

export interface ExportDataset {
  name: string
  columns: string[]
  rows: QueryCell[][]
}

export interface ExportAllInput {
  defaultName: string
  datasets: ExportDataset[]
}

export interface BatchMysqlInput {
  connectionIds: string[]
  sql: string
}

export interface BatchMysqlItem {
  connectionId: string
  name: string
  ok: boolean
  result?: QueryResult
  error?: string
  durationMs: number
}

export interface BatchMysqlResult {
  items: BatchMysqlItem[]
}

export interface BatchMetricsInput {
  connectionIds: string[]
}

export interface BatchMetricsItem {
  connectionId: string
  name: string
  ok: boolean
  metrics?: SshMetrics
  error?: string
}

export interface BatchMetricsResult {
  items: BatchMetricsItem[]
}
