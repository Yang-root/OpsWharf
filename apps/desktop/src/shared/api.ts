/** 跨进程共享的契约类型：preload 实现、渲染进程消费。 */

export interface AppInfo {
  name: string
  version: string
  platform: string
}

export type ConnectionType = 'mysql' | 'postgres' | 'redis' | 'ssh' | 'sqlite' | 'mongodb'
export type Environment = 'prod' | 'test' | 'local'

/**
 * 数据库 TLS 模式：
 * - disable：不加密
 * - require：加密但不校验证书（无法防中间人）
 * - verify-ca：校验证书链，跳过主机名
 * - verify-full：校验证书链与主机名
 */
export type TlsMode = 'disable' | 'require' | 'verify-ca' | 'verify-full'

export interface ConnectionSummary {
  id: string
  name: string
  type: ConnectionType
  host: string
  port: number
  username: string
  database: string
  /** SQLite 数据库文件绝对路径；其他类型为空 */
  filePath: string
  /** MongoDB 连接串（不含密码）；其他类型为空 */
  mongoUri: string
  env: Environment
  /** 自定义分组；为空时按 env 归组 */
  group: string
  readonly: boolean
  /** MySQL / PostgreSQL 的 TLS 模式；其他类型恒为 disable */
  tlsMode: TlsMode
  /** CA 证书 PEM 文本；仅 verify-* 使用，公共材料，可随连接导出 */
  tlsCa: string
  /** SSH 主机公钥 SHA-256 指纹，格式 `SHA256:<base64>`；空表示尚未固定 */
  hostKeyFingerprint: string
  hasSecret: boolean
  hasPrivateKey: boolean
  createdAt: string
  updatedAt: string
}

export interface ConnectionInput {
  id?: string
  /** 编辑时提交打开表单时的连接修订，避免覆盖另一个窗口的更改。 */
  expectedUpdatedAt?: string
  name: string
  type: ConnectionType
  host: string
  port: number
  username: string
  password?: string
  /** SSH 私钥（PEM），仅保存时传入，永不回传渲染层 */
  privateKey?: string
  passphrase?: string
  database: string
  /** SQLite 数据库文件绝对路径；其他类型忽略 */
  filePath?: string
  /** MongoDB 连接串（不含密码）；其他类型忽略 */
  mongoUri?: string
  env: Environment
  group?: string
  readonly: boolean
  /** MySQL / PostgreSQL 的 TLS 模式；缺省 disable */
  tlsMode?: TlsMode
  /** CA 证书 PEM 文本；verify-* 必填 */
  tlsCa?: string
  /** SSH 主机公钥指纹；保存后用于固定主机身份 */
  hostKeyFingerprint?: string
}

export interface TestConnectionResult {
  ok: boolean
  message: string
  latencyMs?: number
}

/** SSH 主机公钥探测结果：只读取 host key，不做认证。 */
export interface SshProbeResult {
  ok: boolean
  message: string
  /** `SHA256:<base64>` */
  fingerprint?: string
  algorithm?: string
}

/** 连接配置导入导出：不包含 id、密码、私钥与时间戳。 */
export interface ConnectionPortable {
  name: string
  type: ConnectionType
  host: string
  port: number
  username: string
  database: string
  /** SQLite 数据库文件路径（导出时会写入文件，迁移到其他机器需重新选择） */
  filePath?: string
  /** MongoDB 连接串（不含密码） */
  mongoUri?: string
  env: Environment
  group: string
  readonly: boolean
  /** TLS 模式与 CA 是公共材料，随连接导出 */
  tlsMode?: TlsMode
  tlsCa?: string
  hostKeyFingerprint?: string
}

export interface ConnectionExportResult {
  saved: boolean
  path?: string
  count: number
}

export interface ConnectionImportResult {
  imported: number
  skipped: number
}

/** 对话附件：本 spec 只把文本类内联进上下文，图片仅登记（视觉能力见 040）。 */
export type AttachmentKind = 'text' | 'image' | 'document' | 'unsupported'
export type AttachmentStatus = 'ready' | 'failed'

export interface AttachmentMeta {
  id: string
  name: string
  kind: AttachmentKind
  mime: string
  bytes: number
  status: AttachmentStatus
  /** 给用户看的读取说明，如「已读取 12.3KB」「已截断，读取前 512KB」 */
  detail: string
  /** status=failed 时的原因 */
  error?: string
  createdAt: string
}

/** 图片附件的内嵌预览：data URL 供界面直接展示，不依赖系统图片关联 */
export interface AttachmentPreview {
  name: string
  mime: string
  dataUrl: string
}

/** 拖入 / 粘贴：渲染层把文件内容转 base64 交给主进程 */
export interface AttachmentFileInput {
  name: string
  mime: string
  dataBase64: string
}

export interface AttachmentPickInput {
  /** 预填给系统选择器的扩展名过滤；为空则用主进程默认白名单 */
  extensions?: string[]
}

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

/** 运维巡检：模板固定在主进程，渲染层只能选择模板与连接。 */
export type InspectionType = 'mysql' | 'postgres' | 'redis' | 'ssh'

export interface InspectionTemplateSummary {
  id: string
  type: InspectionType
  name: string
  description: string
  /** 该模板的异常可转为 046 故障事件（首期仅容器健康巡检） */
  supportsFault?: boolean
}

/** 容器健康巡检结果：只读 docker ps 的稳定字段。 */
export interface InspectionContainerHealth {
  id: string
  name: string
  image: string
  state: 'running' | 'exited' | 'paused' | 'restarting' | 'created' | 'dead'
  health: DockerHealthState
  project: string
  service: string
  status: string
}

export interface InspectionRunInput {
  templateId: string
  connectionIds: string[]
}

export interface InspectionQueryData {
  columns: string[]
  rows: QueryCell[][]
  rowCount: number
  truncated: boolean
}

export interface InspectionRedisData {
  columns: string[]
  rows: string[][]
}

export interface InspectionReportItem {
  hostSample?: { source: 'ssh-metrics'; collectedAt: string; targetRevision: string; missing?: string }
  containerSample?: { source: 'docker-ps'; collectedAt: string; targetRevision: string; missing?: string }
  connectionId: string
  name: string
  type: InspectionType
  ok: boolean
  durationMs: number
  error?: string
  query?: InspectionQueryData
  redis?: InspectionRedisData
  metrics?: SshMetrics
  /** 容器健康巡检结果 */
  containers?: InspectionContainerHealth[]
}

export interface InspectionReport {
  templateId: string
  templateName: string
  type: InspectionType
  startedAt: string
  durationMs: number
  successCount: number
  failureCount: number
  items: InspectionReportItem[]
}

export type InspectionExportFormat = 'json' | 'markdown'

export interface InspectionExportInput {
  defaultName: string
  format: InspectionExportFormat
  report: InspectionReport
}

export interface InspectionExportResult {
  saved: boolean
  path?: string
}

/** 巡检异常：确定性识别，不依赖模型。 */
export type InspectionAnomalyKind = 'connection-failed' | 'container-health'
export type InspectionAnomalySeverity = 'info' | 'warning' | 'critical'

export interface InspectionAnomaly {
  id: string
  connectionId: string
  connectionName: string
  kind: InspectionAnomalyKind
  severity: InspectionAnomalySeverity
  title: string
  detail: string
  containerId?: string
  containerName?: string
}

export type ScheduledAnalysisStatus = 'ok' | 'failed' | 'unavailable'

export interface ScheduledAnalysisFinding {
  severity: InspectionAnomalySeverity
  title: string
  detail: string
}

/** 定时任务运行后的 AI 分析结果；失败不改变巡检运行状态。 */
export interface ScheduledAnalysis {
  status: ScheduledAnalysisStatus
  /** 模型摘要；失败时为空字符串 */
  summary: string
  findings: ScheduledAnalysisFinding[]
  recommendations: string[]
  /** 确定性异常，不依赖模型 */
  anomalies: InspectionAnomaly[]
  model: string | null
  durationMs: number
  /** 模型输出无法解析为 JSON 时为 true，此时 summary 为原始文本摘要 */
  degraded?: boolean
  error?: string
}

export interface ScheduledFaultOutcome {
  created: number
  skipped: number
  eventIds: string[]
  error?: string
}

/** 定时任务：复用巡检模板，不接受自定义 SQL 或命令。 */
export interface ScheduledTaskInput {
  id?: string
  name: string
  templateId: string
  connectionIds: string[]
  /** 5 段 cron：分 时 日 月 周 */
  cron: string
  enabled: boolean
  /** 失败连接重试次数，0–3 */
  maxRetries: number
  /** 同一任务允许同时运行的实例数，1–3 */
  concurrency: number
  /** 运行后 AI 分析，默认 false */
  aiAnalysis: boolean
  /** 心跳恢复后合并漏跑的计划，默认关闭 */
  catchUp?: boolean
  /** 异常自动转故障事件，默认 false；仅 supportsFault 模板可用 */
  autoFault: boolean
}

export type ScheduledRunStatus = 'success' | 'partial' | 'failed' | 'skipped'
export type ScheduledRunTrigger = 'schedule' | 'manual' | 'recovery'

export interface ScheduledRunConnectionResult {
  hostSample?: InspectionReportItem['hostSample']
  containerSample?: InspectionReportItem['containerSample']
  connectionId: string
  name: string
  ok: boolean
  durationMs: number
  error?: string
}

export interface ScheduledRunRecord {
  id: string
  taskId: string
  taskName: string
  templateId: string
  templateName: string
  trigger: ScheduledRunTrigger
  status: ScheduledRunStatus
  startedAt: string
  finishedAt: string
  durationMs: number
  /** 实际执行次数（含重试） */
  attempts: number
  successCount: number
  failureCount: number
  /** skipped 的跳过原因或批次级失败原因 */
  message?: string
  items: ScheduledRunConnectionResult[]
  /** 运行后 AI 分析（任务开启时存在） */
  analysis?: ScheduledAnalysis
  /** 异常转故障事件结果（任务开启时存在） */
  faults?: ScheduledFaultOutcome
}

export interface ScheduledTask {
  workspaceOnly?: boolean
  id: string
  name: string
  templateId: string
  templateName: string
  connectionIds: string[]
  cron: string
  enabled: boolean
  maxRetries: number
  concurrency: number
  aiAnalysis: boolean
  catchUp?: boolean
  autoFault: boolean
  createdAt: string
  updatedAt: string
  /** 仅启用任务返回；暂停或表达式无效为 null */
  nextRunAt: string | null
  running: boolean
  lastRun: ScheduledRunRecord | null
}

export interface ScheduledCronPreview {
  valid: boolean
  error?: string
  nextRuns: string[]
}

export interface ScheduledRunQueryInput {
  taskId?: string
  limit?: number
}

export interface ScheduledRunAccepted {
  accepted: boolean
  message?: string
}

export interface ScheduledTaskToggleInput {
  id: string
  enabled: boolean
}

export interface ScheduledChangeEvent {
  type: 'tasks' | 'runs'
  taskId?: string
}

/** OPS-01：日常巡检与交接班报告（只读聚合）。 */
export type HandoverSourceId = 'inspection' | 'fault' | 'alert' | 'release'

export type HandoverSourceStatus = 'ok' | 'empty' | 'failed'

export interface HandoverSourceSummary {
  id: HandoverSourceId
  label: string
  status: HandoverSourceStatus
  detail: string
  collectedAt: string
  /** status=failed 时的错误摘要 */
  error?: string
}

export type HandoverItemKind =
  | 'inspection-failure'
  | 'inspection-anomaly'
  | 'fault-event'
  | 'alert'
  | 'release'

export type HandoverItemState = 'new' | 'ongoing' | 'resolved'

export interface HandoverItem {
  /** 跨周期稳定键，用于判断新增 / 持续 */
  id: string
  kind: HandoverItemKind
  state: HandoverItemState
  severity: FaultSeverity
  title: string
  detail: string
  source: HandoverSourceId
  /** 证据摘要：来源、记录 ID、采集时间 */
  evidence: string
  occurredAt: string
  /** 上一周期首次出现时间；仅持续项存在 */
  previousOccurredAt?: string
  connectionId?: string
  connectionName?: string
  eventId?: string
}

export interface HandoverPendingItem {
  id: string
  severity: FaultSeverity
  title: string
  detail: string
  source: HandoverSourceId
  connectionId?: string
  connectionName?: string
  /** 事项已持续分钟数；无明确起点时为空 */
  ageMinutes?: number
}

export interface HandoverInspectionStats {
  runs: number
  failedRuns: number
  connectionFailures: number
  anomalies: number
  previousRuns: number
  previousFailedRuns: number
  previousConnectionFailures: number
  previousAnomalies: number
}

export interface HandoverFaultStats {
  added: number
  recovered: number
  open: number
  previousAdded: number
}

export interface HandoverAlertStats {
  added: number
  unread: number
  previousAdded: number
}

export interface HandoverReleaseStats {
  total: number
  failed: number
  observationFailed: number
  previousTotal: number
}

export interface HandoverStats {
  inspection: HandoverInspectionStats
  faults: HandoverFaultStats
  alerts: HandoverAlertStats
  releases: HandoverReleaseStats
}

export interface HandoverCoverage {
  totalConnections: number
  inspectedConnections: number
  /** 本周期未被任何定时巡检尝试的连接名称，最多 20 个 */
  uncovered: string[]
}

export type HandoverOverall = 'normal' | 'attention' | 'critical' | 'incomplete'

export interface HandoverReport {
  generatedAt: string
  periodHours: number
  periodStart: string
  periodEnd: string
  previousStart: string
  previousEnd: string
  overall: HandoverOverall
  headline: string
  sources: HandoverSourceSummary[]
  stats: HandoverStats
  coverage: HandoverCoverage
  newItems: HandoverItem[]
  ongoingItems: HandoverItem[]
  resolvedItems: HandoverItem[]
  pendingItems: HandoverPendingItem[]
}

export interface HandoverGenerateInput {
  /** 周期小时数，1–168，默认 24 */
  periodHours?: number
}

export type HandoverExportFormat = 'json' | 'markdown'

export interface HandoverExportInput {
  defaultName: string
  format: HandoverExportFormat
  report: HandoverReport
}

export interface HandoverExportResult {
  saved: boolean
  path?: string
}

/** OPS-09：日志与存储治理（只读扫描 + 受控清理）。 */
export type StorageRuleId = 'logs' | 'archives' | 'large-files'

export interface StorageRetentionRule {
  id: StorageRuleId
  label: string
  /** 固定 glob 模式，不接受用户自定义 */
  patterns: string[]
  olderThanDays: number
  minSizeBytes: number
  description: string
}

export interface StorageScanInput {
  connectionId: string
  /** 绝对路径扫描根目录，1–5 个 */
  roots: string[]
  /** find 最大深度，1–5，默认 3 */
  maxDepth?: number
  /** 修改时间小于该分钟数的文件按活跃排除，10–1440，默认 60 */
  activeMinutes?: number
  /** 增长统计窗口天数，1–30，默认 7 */
  growthDays?: number
  /** 日志保留天数，1–365，默认 7 */
  logRetentionDays?: number
  /** 历史制品保留天数，1–365，默认 30 */
  archiveRetentionDays?: number
  /** 大文件阈值（MB），1–102400，默认 512 */
  largeFileMb?: number
  /** 大文件保留天数，1–365，默认 7 */
  largeFileAgeDays?: number
}

export type StorageRootStatus = 'ok' | 'partial' | 'failed'

export interface StorageScanRoot {
  path: string
  status: StorageRootStatus
  /** 目录总量；du 不可用时按文件清单估算 */
  totalBytes: number | null
  fileCount: number
  symlinkCount: number
  /** 活跃窗口内修改、被排除的文件数 */
  activeCount: number
  /** 受保护路径、被排除的文件数 */
  protectedCount: number
  recentFileCount: number
  /** 近 growthDays 天修改文件的总大小（增长近似） */
  recentBytes: number
  truncated: boolean
  error?: string
}

export interface StorageScanSummary {
  totalBytes: number
  fileCount: number
  symlinkCount: number
  activeCount: number
  protectedCount: number
  candidateCount: number
  candidateBytes: number
  displayedCandidates: number
  hiddenCandidates: number
  recentFileCount: number
  recentBytes: number
  failedRoots: number
  truncated: boolean
}

export interface StorageCandidate {
  path: string
  root: string
  size: number
  modifiedAt: string
  ageDays: number
  ruleId: StorageRuleId
  ruleLabel: string
  reason: string
}

export interface StorageScanReport {
  scanId: string
  generatedAt: string
  connectionId: string
  connectionName: string
  env: Environment
  roots: StorageScanRoot[]
  rules: StorageRetentionRule[]
  summary: StorageScanSummary
  candidates: StorageCandidate[]
  headline: string
  warnings: string[]
}

export interface StorageCleanupPrepareInput extends StorageScanInput {
  /** 勾选的候选路径，1–200 个 */
  paths: string[]
}

export interface StorageCleanupTarget {
  path: string
  size: number
  modifiedAt: string
}

export interface StorageCleanupRejected {
  path: string
  reason: string
}

export interface StorageCleanupPreview {
  cleanupId: string
  expiresAt: string
  connectionId: string
  connectionName: string
  env: Environment
  script: string
  targets: StorageCleanupTarget[]
  rejected: StorageCleanupRejected[]
  totalBytes: number
  activeMinutes: number
}

export interface StorageCleanupExecuteInput {
  cleanupId: string
  /** 生产连接必须逐字输入连接名 */
  confirmedName?: string
  /** Agent 审批请求 id；界面本地执行为空 */
  approvalId?: string
}

export type StorageCleanupPathStatus = 'removed' | 'skipped' | 'failed'

export interface StorageCleanupPathResult {
  path: string
  status: StorageCleanupPathStatus
  size: number
  message?: string
}

export type StorageCleanupStatus = 'succeeded' | 'partial' | 'failed'

export interface StorageCleanupResult {
  runId: string
  status: StorageCleanupStatus
  exitCode: number | null
  removedCount: number
  removedBytes: number
  skippedCount: number
  failedCount: number
  results: StorageCleanupPathResult[]
  /** 执行后复查；复查失败时为 null */
  recheck: StorageScanReport | null
  recheckError?: string
  note: string
}

/** 告警阈值规则：只基于巡检结果判定，不执行任何语句。 */
export type AlertMetric =
  | 'runFailureCount'
  | 'rowCount'
  | 'memoryPercent'
  | 'diskPercent'
  | 'load1'
  | 'loadPerCpu'

export type AlertOperator = 'gt' | 'gte' | 'lt' | 'lte'
export type AlertSeverity = 'warning' | 'critical'

export interface AlertRuleInput {
  id?: string
  name: string
  /** 绑定的内置巡检模板 */
  templateId: string
  /** 空数组表示该模板下全部连接 */
  connectionIds: string[]
  metric: AlertMetric
  operator: AlertOperator
  threshold: number
  /** 同一规则同一目标的冷却分钟，0 表示不冷却 */
  cooldownMinutes: number
  severity: AlertSeverity
  enabled: boolean
}

export interface AlertRule extends Omit<AlertRuleInput, 'id'> {
  id: string
  templateName: string
  createdAt: string
  updatedAt: string
}

export interface AlertNotification {
  id: string
  ruleId: string
  ruleName: string
  severity: AlertSeverity
  metric: AlertMetric
  operator: AlertOperator
  threshold: number
  /** 触发时的实际值 */
  value: number
  connectionId?: string
  connectionName?: string
  taskId?: string
  taskName?: string
  runId?: string
  templateId: string
  templateName: string
  message: string
  createdAt: string
  read: boolean
}

export interface NotificationList {
  items: AlertNotification[]
  unreadCount: number
}

export interface NotificationQueryInput {
  limit?: number
}

export interface AlertRuleToggleInput {
  id: string
  enabled: boolean
}

export interface AlertsChangeEvent {
  type: 'rules' | 'notifications'
}

/** OPS-02：告警关联分析。只读聚合，不修改或删除原始通知。 */
export type AlertCorrelationPriority = 'P0' | 'P1' | 'P2' | 'P3'

export interface AlertCorrelationQueryInput {
  /** 回看小时数，1–168，默认 24 */
  lookbackHours?: number
  /** 同一规则同一目标的聚合窗口（分钟），5–240，默认 30 */
  windowMinutes?: number
}

/** 事件内保留的原始告警；降噪只做视图聚合，不删改通知本身。 */
export interface AlertCorrelatedNotification {
  id: string
  createdAt: string
  value: number
  message: string
  read: boolean
}

export interface AlertCorrelationFaultLink {
  id: string
  title: string
  status: FaultEventStatus
  severity: FaultSeverity
  connectionId: string
  connectionName: string
  createdAt: string
  updatedAt: string
}

export interface AlertCorrelationReleaseLink {
  id: string
  applicationName: string
  imageTag: string
  env: Environment
  status: ReleaseStatus
  startedAt: string
  finishedAt: string | null
  message: string
  /** 发布失败或发布后观察未通过 */
  failed: boolean
}

export interface AlertCorrelationEvent {
  /** 稳定键，按规则、目标与首条通知生成 */
  id: string
  ruleId: string
  ruleName: string
  severity: AlertSeverity
  priority: AlertCorrelationPriority
  metric: AlertMetric
  operator: AlertOperator
  threshold: number
  connectionId?: string
  connectionName?: string
  taskName?: string
  templateName: string
  /** 代表消息：取最新一条通知 */
  message: string
  /** 聚合的原始通知条数 */
  count: number
  firstAt: string
  lastAt: string
  notifications: AlertCorrelatedNotification[]
  /** 同连接、时间重叠或未结束的故障事件（最多 5 个） */
  faults: AlertCorrelationFaultLink[]
  /** 同连接、告警前 2 小时至最后一条通知之间的发布（最多 5 条） */
  releases: AlertCorrelationReleaseLink[]
  /** 影响范围说明 */
  impact: string
  /** 无重复且无关联：必须单独展示 */
  independent: boolean
  notes: string[]
}

export type AlertCorrelationSourceId = 'notifications' | 'fault' | 'release'

export interface AlertCorrelationSource {
  id: AlertCorrelationSourceId
  label: string
  status: 'ok' | 'empty' | 'failed'
  detail: string
  error?: string
}

export interface AlertCorrelationStats {
  /** 回看窗口内的原始通知数 */
  notifications: number
  /** 聚合后的事件数 */
  events: number
  /** 被合并掉的通知数（notifications - events） */
  deduped: number
  independent: number
  correlated: number
  critical: number
  /** P0 级事件数 */
  p0: number
  /** 关联到的未结束故障数（去重） */
  activeFaults: number
  /** 关联到的失败发布数（去重） */
  failedReleases: number
}

export interface AlertCorrelationReport {
  generatedAt: string
  lookbackHours: number
  windowMinutes: number
  headline: string
  sources: AlertCorrelationSource[]
  events: AlertCorrelationEvent[]
  stats: AlertCorrelationStats
  /** 事件数超过上限时为 true；原始通知不裁剪 */
  truncated: boolean
}

/** 诊断剧本：固定只读步骤，渲染层只能选择剧本与连接。 */
export type DiagnosisRequirement = 'ssh' | 'sql'

export interface DiagnosisPlaybookSummary {
  id: string
  name: string
  description: string
  /** 必选连接类型 */
  requires: DiagnosisRequirement[]
}

export interface DiagnosisRunInput {
  /** 仅供 host-group 剧本使用。 */
  sshConnectionIds?: string[]
  playbookId: string
  sshConnectionId?: string
  sqlConnectionId?: string
}

export type DiagnosisStepKind = 'ssh-metrics' | 'ssh-log' | 'sql'
export type DiagnosisStepStatus = 'ok' | 'warn' | 'error' | 'skipped'
export type DiagnosisLogSource = 'system' | 'auth'

export interface DiagnosisQueryEvidence {
  kind: 'query'
  columns: string[]
  rows: QueryCell[][]
  rowCount: number
  truncated: boolean
}

export interface DiagnosisMetricsEvidence {
  kind: 'metrics'
  metrics: SshMetrics
}

export interface DiagnosisLogEvidence {
  kind: 'log'
  source: DiagnosisLogSource
  lines: string[]
  matched: string[]
  totalLines: number
  truncated: boolean
}

export type DiagnosisEvidence =
  | DiagnosisQueryEvidence
  | DiagnosisMetricsEvidence
  | DiagnosisLogEvidence

export interface DiagnosisStep {
  id: string
  title: string
  kind: DiagnosisStepKind
  connectionId: string | null
  connectionName: string
  status: DiagnosisStepStatus
  durationMs: number
  summary: string
  error?: string
  /** 供结论规则使用的数值信号；缺失表示该步骤未取到 */
  signals?: Record<string, number>
  evidence?: DiagnosisEvidence
}

export type DiagnosisSeverity = 'info' | 'warning' | 'critical'

export interface DiagnosisFinding {
  id: string
  severity: DiagnosisSeverity
  title: string
  detail: string
  evidenceStepIds: string[]
}

export interface DiagnosisTarget {
  connectionId: string
  name: string
  type: ConnectionType
  host: string
  port: number
}

export interface DiagnosisReport {
  id: string
  playbookId: string
  playbookName: string
  startedAt: string
  durationMs: number
  targets: DiagnosisTarget[]
  steps: DiagnosisStep[]
  findings: DiagnosisFinding[]
  conclusion: string
  /** AI 解读与 Agent 工具允许访问的连接 */
  scopeConnectionIds: string[]
}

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

export interface RedisOverviewInput {
  connectionId: string
}

export interface RedisOverview {
  version: string
  totalDatabases: number
  databases: { index: number; keys: number }[]
}

export interface RedisScanInput {
  connectionId: string
  db: number
  cursor: string
  pattern?: string
  count?: number
}

export interface RedisKeyInfo {
  key: string
  type: string
  ttl: number
}

export interface RedisScanResult {
  cursor: string
  done: boolean
  keys: RedisKeyInfo[]
}

export interface RedisDetailInput {
  connectionId: string
  db: number
  key: string
}

export interface RedisEntry {
  name: string
  value: string
}

export interface RedisKeyDetail {
  key: string
  type: string
  ttl: number
  total: number | null
  entries: RedisEntry[]
  truncated: boolean
}

export interface RedisCommandInput {
  connectionId: string
  db: number
  command: string
}

export interface RedisCommandResult {
  rows: string[]
  durationMs: number
}

export type RedisCommandMode = 'read' | 'write'

export interface RedisAnalyzeInput {
  command: string
}

export interface RedisCommandPlan {
  mode: RedisCommandMode
  command: string
  /** 写命令涉及的键，最多 20 个，仅用于确认弹窗 */
  keys: string[]
}

export interface RedisWriteInput {
  connectionId: string
  db: number
  command: string
  /** 必须与连接名称完全一致（trim 后） */
  confirmText: string
}

export interface RedisWriteResult {
  rows: string[]
  durationMs: number
}

export interface SshConnectInput {
  connectionId: string
  cols: number
  rows: number
  /** 渲染进程预生成的订阅标识，用于接收早于 connect 返回的输出 */
  token: string
}

export interface SshConnectResult {
  sessionId: string
  sftpAvailable: boolean
  homePath: string | null
}

export interface SshWriteInput {
  sessionId: string
  data: string
}

export interface SshResizeInput {
  sessionId: string
  cols: number
  rows: number
}

export interface SshSessionInput {
  sessionId: string
}

export interface SshDataEvent {
  token: string
  data: string
}

export interface SshCloseEvent {
  token: string
  reason: string
}

export interface SshListDirInput {
  sessionId: string
  path: string
}

export interface SshDirEntry {
  name: string
  type: 'dir' | 'file' | 'link' | 'other'
  size: number
  modifiedAt: number | null
}

export interface SshListDirResult {
  path: string
  parent: string
  entries: SshDirEntry[]
}

export interface SshMetrics {
  /** free -b 的 available 列，旧系统或未采集时为空。 */
  memoryAvailable?: number | null
  load1: number | null
  load5: number | null
  load15: number | null
  cpuCount: number | null
  memoryUsed: number | null
  memoryTotal: number | null
  diskUsed: number | null
  diskTotal: number | null
  uptimeSeconds: number | null
  /** /proc/net/dev 累计接收字节（排除 lo） */
  netRxBytes: number | null
  /** /proc/net/dev 累计发送字节（排除 lo） */
  netTxBytes: number | null
}

export interface SshUploadInput {
  sessionId: string
  remoteDir: string
}

export interface SshUploadResult {
  saved: boolean
  name?: string
  size?: number
}

export interface SshDownloadInput {
  sessionId: string
  remotePath: string
  name: string
}

export interface SshDownloadResult {
  saved: boolean
  path?: string
}

export interface SshMkdirInput {
  sessionId: string
  remoteDir: string
  name: string
}

export interface SshMkdirResult {
  path: string
}

/** 图形化 SFTP：本地目录条目。 */
export interface SshLocalDirEntry {
  name: string
  type: 'dir' | 'file' | 'link' | 'other'
  size: number
  modifiedAt: number | null
}

export interface SshLocalListDirInput {
  /** 缺省时返回当前用户 home 目录 */
  path?: string
}

export interface SshLocalListDirResult {
  path: string
  parent: string
  home: string
  entries: SshLocalDirEntry[]
  /** 条目超过上限时仅返回前 1000 项 */
  truncated: boolean
}

export interface SshPickLocalFilesInput {
  defaultPath?: string
}

export interface SshPickLocalFilesResult {
  paths: string[]
}

export type SshTransferDirection = 'upload' | 'download'
export type SshTransferStatus = 'done' | 'partial' | 'error'
export type SshTransferProgressStatus = 'running' | SshTransferStatus

export interface SshSftpUploadInput {
  sessionId: string
  remoteDir: string
  localPaths: string[]
  transferId: string
}

export interface SshSftpDownloadInput {
  sessionId: string
  remotePaths: string[]
  localDir: string
  transferId: string
}

export interface SshTransferIssue {
  name: string
  message: string
}

export interface SshSftpTransferResult {
  transferId: string
  direction: SshTransferDirection
  status: SshTransferStatus
  totalFiles: number
  doneFiles: number
  failedFiles: number
  skippedFiles: number
  errors: SshTransferIssue[]
  skipped: SshTransferIssue[]
}

export interface SshSftpTransferEvent {
  transferId: string
  direction: SshTransferDirection
  status: SshTransferProgressStatus
  totalFiles: number
  doneFiles: number
  currentName: string | null
  transferred: number
  total: number
  error?: string
}

export interface SshTunnelInput {
  connectionId: string
  remoteHost: string
  remotePort: number
  /** 0 表示由系统自动分配 */
  localPort: number
}

export interface SshTunnelInfo {
  id: string
  connectionId: string
  connectionName: string
  remoteHost: string
  remotePort: number
  localPort: number
  createdAt: number
}

export interface SshTunnelCloseInput {
  id: string
}

export interface SshMetricsSample {
  at: number
  load1: number | null
  cpuCount: number | null
  memoryUsed: number | null
  memoryTotal: number | null
  diskUsed: number | null
  diskTotal: number | null
  netRxBps: number | null
  netTxBps: number | null
}

export interface SshMetricsHistory {
  samples: SshMetricsSample[]
  stale?: boolean
}

/** INF-01：Linux 服务状态查询与审批后动作。 */
export type ServiceBackend = 'systemd' | 'process'
export type ServiceAction = 'start' | 'stop' | 'restart' | 'reload'
export type ServiceState = 'active' | 'inactive' | 'failed' | 'unknown'

export interface ServiceStatusInput {
  connectionId: string
  unit: string
  backend?: ServiceBackend
  pattern?: string
  port?: number
}

export interface ServiceProcessInfo {
  pid: number
  user: string
  command: string
}

export interface ServiceStatus {
  connectionId: string
  unit: string
  backend: ServiceBackend
  state: ServiceState
  subState: string
  loadState: string
  unitFileState: string
  mainPid: number | null
  ports: number[]
  processes: ServiceProcessInfo[]
  detail: string
  checkedAt: string
}

export interface ServiceLogsInput {
  connectionId: string
  unit: string
  /** 默认 200，范围 1–2000 */
  lines?: number
  /** 仅允许 /var/log/ 下的文件；为空时读 journal */
  file?: string
}

export interface ServiceLogsResult {
  text: string
  truncated: boolean
  source: 'journal' | 'file'
}

export interface ServiceActionPrepareInput {
  connectionId: string
  unit: string
  action: ServiceAction
}

export interface ServiceActionPreview {
  previewId: string
  expiresAt: string
  connectionId: string
  connectionName: string
  env: Environment
  unit: string
  action: ServiceAction
  currentState: ServiceState
}

export interface ServiceActionExecuteInput {
  previewId: string
  /** Agent 审批请求 id；界面本地执行为空 */
  approvalId?: string
  /** 生产连接必须由界面让用户输入连接名，服务端逐字比对 */
  confirmedName?: string
}

export interface ServiceActionResult {
  ok: boolean
  message: string
  status?: ServiceStatus
}

/** BASE-08：版本化处理手册与工具注册表。 */
export type RunbookToolId =
  | 'service.status'
  | 'service.logs'
  | 'service.action'
  | 'ssh.metrics'
  | 'docker.ps'

export type RunbookStepStatus = 'pending' | 'running' | 'succeeded' | 'failed' | 'skipped'

export interface RunbookParameter {
  name: string
  label: string
  type: 'string' | 'number' | 'boolean'
  required: boolean
  default?: string | number | boolean
  description?: string
}

export interface RunbookStep {
  id: string
  title: string
  tool: RunbookToolId
  params: Record<string, unknown>
  timeoutMs?: number
}

export interface RunbookDefinition {
  id: string
  name: string
  version: number
  description: string
  parameters: RunbookParameter[]
  steps: RunbookStep[]
  verification?: RunbookStep[]
  recovery?: RunbookStep[]
  builtin: boolean
  createdAt: string
  updatedAt: string
}

export interface RunbookInput {
  id?: string
  name: string
  description: string
  parameters: RunbookParameter[]
  steps: RunbookStep[]
  verification?: RunbookStep[]
  recovery?: RunbookStep[]
}

export interface RunbookRunInput {
  expectedUpdatedAt?: string
  version?: number
  runbookId: string
  connectionId: string
  values: Record<string, string | number | boolean>
  /** 界面确认包含写步骤后置为 true；Agent 由审批链路另行控制 */
  approvedWrite?: boolean
  /** 生产连接写步骤需逐字输入连接名 */
  confirmedName?: string
}

export interface RunbookStepResult {
  phase?: 'execute' | 'verify'
  action?: string
  uncertain?: boolean
  stepId: string
  title: string
  tool: RunbookToolId
  status: RunbookStepStatus
  summary?: string
  error?: string
  durationMs?: number
}

export interface RunbookRunSummary {
  plannedSteps?: number
  targetRevision?: string
  approvalSource?: 'ui' | 'agent' | 'none'
  review?: { outcome: 'confirmed' | 'not-applied'; at: string }
  id: string
  runbookId: string
  runbookName: string
  runbookVersion: number
  connectionId: string
  connectionName: string
  status: 'running' | 'succeeded' | 'failed' | 'cancelled' | 'needs-review' | 'interrupted'
  steps: RunbookStepResult[]
  startedAt: string
  finishedAt?: string
}

export interface RunbookRunDetail extends RunbookRunSummary {
  values: Record<string, string | number | boolean>
}

/** INF-06：应用/环境发布编排。 */
export interface ReleaseRegistryConfig {
  /** 仓库地址，例如 registry.example.com 或带命名空间的地址 */
  url: string
  username: string
  /** 预检时先登录并拉取缺失镜像 */
  pull: boolean
}

/** 发布前制品检查结果：digest 为远端 image ID（sha256:...）。 */
export interface ReleaseArtifactCheck {
  image: string
  digest: string | null
  status: 'found' | 'pulled' | 'missing' | 'skipped'
  detail: string
}

/** OPS-11：发布后观察配置。 */
export interface ReleaseObservationConfig {
  /** 发布成功后是否启动观察；默认 false */
  enabled: boolean
  /** 观察窗口秒数，60–1800，默认 300 */
  windowSec: number
  /** 采样间隔秒数，5–120，默认 15 */
  intervalSec: number
  /** 观察用 HTTP 探针；留空时使用应用的 HTTP 健康检查 URL */
  httpUrl: string
  /** HTTP 非 2xx/3xx 占比上限，默认 5 */
  maxErrorRatePercent: number
  /** 平均延迟上限（毫秒），默认 2000 */
  maxLatencyMs: number
  /** 错误日志关键字，最多 20 个 */
  errorKeywords: string[]
}

export type ReleaseObservationStatus = 'running' | 'passed' | 'failed' | 'interrupted'

export interface ReleaseObservationSample {
  at: string
  containersTotal: number
  containersRunning: number
  containersUnhealthy: number
  containersOk: boolean
  httpAttempted: boolean
  httpStatus: number | null
  latencyMs: number | null
  detail: string
}

export interface ReleaseObservationResult {
  status: ReleaseObservationStatus
  config: ReleaseObservationConfig
  startedAt: string | null
  finishedAt: string | null
  /** 最多保留 60 条 */
  samples: ReleaseObservationSample[]
  /** 窗口内 HTTP 非 2xx/3xx 占比；未配置探针时为 null */
  errorRatePercent: number | null
  latencyAvgMs: number | null
  latencyMaxMs: number | null
  errorLogHits: number
  errorLogMatches: { container: string; keyword: string; excerpt: string }[]
  warnings: string[]
  /** 不达标建议：none / rollback（回滚）/ manual（转人工） */
  recommendation: 'none' | 'rollback' | 'manual'
  message: string
}

export type ReleasePrecheckStatus = 'pass' | 'warn' | 'blocked' | 'manual'
export type ReleasePrecheckGate = 'allow' | 'stop' | 'manual'

export interface ReleasePrecheckItem {
  /** disk | memory | ports | compose | dependency | migration | recovery */
  id: string
  label: string
  status: ReleasePrecheckStatus
  detail: string
}

/** OPS-11：发布前检查结果与门禁。 */
export interface ReleasePrecheckResult {
  gate: ReleasePrecheckGate
  items: ReleasePrecheckItem[]
  /** HTTP 依赖探针基线（发布前现状） */
  baseline: { httpStatus: number | null; latencyMs: number | null } | null
  checkedAt: string
  durationMs: number
}

export interface ReleaseApplicationInput {
  /** 编辑已有应用时传入；新建留空 */
  id?: string
  name: string
  description: string
  env: Environment
  connectionId: string
  project: string
  composeContent: string
  envVars: DeployEnvVar[]
  health: DeployHealthInput
  /** 发布时写入镜像 tag 的环境变量名，默认 IMAGE_TAG */
  artifactEnvKey: string
  /** 发布失败且存在上一成功版本时自动回滚；默认 false */
  autoRollback: boolean
  /** 允许 CI/CD Webhook 触发生产发布；默认 false */
  webhookProd: boolean
  /** 镜像 tag 白名单 glob（* / ?）；空数组表示不限制 */
  tagPatterns: string[]
  /** 私有仓库拉取配置；null 表示不使用 */
  registry: ReleaseRegistryConfig | null
  /** 仅写入：仓库密码，留空表示保持已有密码 */
  registryPassword?: string
  /** 发布前校验镜像存在与 digest 一致性；默认 false */
  verifyImages: boolean
  /** 迁移/回滚步骤说明；非空时发布前检查标记为需人工确认 */
  migrationNote?: string
  /** 发布后观察配置；缺省关闭 */
  observation?: ReleaseObservationConfig
}

export interface ReleaseApplication extends ReleaseApplicationInput {
  id: string
  /** 是否已保存仓库密码；密码本身不回传渲染层 */
  hasRegistrySecret: boolean
  migrationNote: string
  observation: ReleaseObservationConfig
  createdAt: string
  updatedAt: string
}

export interface ReleasePreviewInput {
  applicationId: string
  imageTag: string
  /** 生产发布必须携带已通过的工单 */
  ticketId?: string
}

export interface ReleasePreview {
  previewId: string
  expiresAt: string
  applicationId: string
  applicationName: string
  connectionId: string
  connectionName: string
  env: Environment
  project: string
  imageTag: string
  images: string[]
  ports: string[]
  envKeys: string[]
  warnings: string[]
  /** 生产发布关联的已通过工单 */
  ticketId: string | null
  /** 开启制品校验时的镜像检查结果 */
  artifactChecks: ReleaseArtifactCheck[]
  /** OPS-11：发布前检查门禁；回滚预览为固定恢复通过项 */
  precheck?: ReleasePrecheckResult
  deployPreview: DeployPreview
}

export interface ReleaseRollbackPreview extends ReleasePreview {
  rollbackOf: string
  targetDeployVersion: number
}

export interface ReleaseExecuteInput {
  previewId: string
  confirmedName?: string
  approvalId?: string
}

export type ReleaseStatus = 'running' | 'succeeded' | 'failed'

/** 发布触发来源：界面、Agent、CI/CD Webhook、失败自动回滚。 */
export type ReleaseTrigger = 'ui' | 'agent' | 'webhook' | 'auto'

export interface ReleaseRecord {
  id: string
  applicationId: string
  applicationName: string
  env: Environment
  connectionId: string
  connectionName: string
  project: string
  imageTag: string
  deployId: string
  deployVersion: number
  status: ReleaseStatus
  healthStatus: DeployHealthStatus
  /** 回滚来源发布 ID；普通发布为 null */
  rollbackOf: string | null
  /** 晋升来源发布 ID；普通发布为 null */
  promotionOf: string | null
  /** 批量发布计划 ID；单应用发布为 null */
  planId: string | null
  /** 批量发布批次序号，从 1 开始；单应用发布为 null */
  planBatchIndex: number | null
  /** 生产发布使用的审批工单 */
  ticketId: string | null
  /** 发布前记录到的镜像 digest */
  imageDigests: { image: string; digest: string }[]
  /** OPS-11：发布前检查结果（旧记录可能为空） */
  precheck?: ReleasePrecheckResult
  /** OPS-11：发布后观察结果；未启用或未成功发布时为 null */
  observation?: ReleaseObservationResult | null
  trigger: ReleaseTrigger
  /** 该记录由失败自动回滚触发 */
  autoRollback: boolean
  message: string
  startedAt: string
  finishedAt: string | null
}

/** 发布冻结窗口：按环境 + 星期 + 本地时段阻止发布。 */
export interface ReleaseFreezeWindowInput {
  id?: string
  env: Environment
  /** 0=周日 … 6=周六 */
  weekdays: number[]
  /** HH:mm；startTime > endTime 表示跨午夜 */
  startTime: string
  endTime: string
  reason: string
  enabled: boolean
}

export interface ReleaseFreezeWindow extends ReleaseFreezeWindowInput {
  id: string
  createdAt: string
  updatedAt: string
}

export interface ReleasePromotionInput {
  sourceReleaseId: string
  targetApplicationId: string
  /** 晋升到生产环境时必须携带已通过的工单 */
  ticketId?: string
}

export interface ReleasePromotionTarget {
  application: ReleaseApplication
  /** 源应用最近一次成功发布；无则 null */
  sourceRelease: ReleaseRecord | null
  /** 目标应用最近一次发布 */
  latest: ReleaseRecord | null
}

export interface ReleasePromotionPreview extends ReleasePreview {
  promotionOf: string
  sourceApplicationName: string
  sourceEnv: Environment
}

/** 发布审批工单：生产发布必须关联已通过且未过期的工单。 */
export type ReleaseTicketStatus =
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'used'
  | 'expired'
  | 'cancelled'

export interface ReleaseTicketInput {
  applicationId: string
  imageTag: string
  reason: string
  /** 默认「本机用户」 */
  requester?: string
  /** 审批通过后的有效小时数，默认 24，范围 1–168 */
  validHours?: number
}

export interface ReleaseTicket {
  id: string
  applicationId: string
  applicationName: string
  env: Environment
  connectionId: string
  imageTag: string
  reason: string
  requester: string
  status: ReleaseTicketStatus
  approver: string
  reviewNote: string
  createdAt: string
  decidedAt: string | null
  expiresAt: string | null
  /** 审批通过后的有效小时数 */
  validHours: number
  /** 核销后的发布记录 ID */
  releaseId: string | null
}

export interface ReleaseTicketDecisionInput {
  ticketId: string
  approver?: string
  note?: string
}

/** 批量/灰度发布：同环境多个应用按批次顺序发布。 */
export type ReleaseBatchMode = 'count' | 'percent'

export interface ReleaseBatchItemInput {
  applicationId: string
  imageTag: string
  /** 生产应用必须携带已通过工单 */
  ticketId?: string
}

export interface ReleaseBatchInput {
  name: string
  items: ReleaseBatchItemInput[]
  batchMode: ReleaseBatchMode
  /** count 模式的批次数，1–10 */
  batchCount: number
  /** percent 模式每批占比，10–100 */
  batchPercent: number
  /** 批次间观察窗口，0–600000 毫秒 */
  intervalMs: number
  /** 失败后停止后续批次，默认 true */
  stopOnFailure: boolean
}

export interface ReleaseBatchGroup {
  /** 从 1 开始的批次序号 */
  index: number
  itemIndexes: number[]
}

export interface ReleaseBatchPreviewItem {
  applicationId: string
  applicationName: string
  env: Environment
  connectionId: string
  connectionName: string
  project: string
  imageTag: string
  batchIndex: number
  ticketId: string | null
}

export interface ReleaseBatchPreview {
  previewId: string
  expiresAt: string
  name: string
  env: Environment
  items: ReleaseBatchPreviewItem[]
  batches: ReleaseBatchGroup[]
  intervalMs: number
  stopOnFailure: boolean
  warnings: string[]
}

export interface ReleaseBatchExecuteInput {
  previewId: string
  /** 生产目标需逐字输入连接名，按 applicationId 索引 */
  confirmedNames?: Record<string, string>
  approvalId?: string
}

export type ReleaseBatchItemStatus = 'pending' | 'running' | 'succeeded' | 'failed' | 'skipped'

export interface ReleaseBatchItemRecord {
  applicationId: string
  applicationName: string
  env: Environment
  connectionId: string
  imageTag: string
  batchIndex: number
  releaseId: string | null
  status: ReleaseBatchItemStatus
  message: string
}

export interface ReleaseBatchRecord {
  id: string
  name: string
  env: Environment
  trigger: ReleaseTrigger
  status: 'running' | 'succeeded' | 'failed'
  stopOnFailure: boolean
  intervalMs: number
  batches: ReleaseBatchGroup[]
  items: ReleaseBatchItemRecord[]
  message: string
  createdAt: string
  startedAt: string
  finishedAt: string | null
}

export interface ReleaseWebhookConfig {
  enabled: boolean
  port: number
  token: string
  /** 监听 0.0.0.0；必须配置 HMAC 密钥 */
  remoteEnabled: boolean
  /** 是否已配置 HMAC 密钥；密钥本身不回传 */
  hasHmacSecret: boolean
  updatedAt: string
}

export interface ReleaseWebhookConfigInput {
  enabled: boolean
  port: number
  remoteEnabled: boolean
  /** 留空表示保持已有密钥；长度至少 16 */
  hmacSecret?: string
  /** 清除 HMAC 密钥；远程模式开启时不允许 */
  clearHmacSecret?: boolean
}

export interface ReleaseWebhookLogEntry {
  at: string
  applicationId: string
  applicationName: string
  env: Environment
  imageTag: string
  /** deploy 或 rollback */
  action: 'deploy' | 'rollback'
  result: 'success' | 'failed' | 'rejected'
  message: string
  releaseId?: string
}

/** AI 双模式：Copilot 只给建议，Agent 可调工具；写操作与脚本执行必须审批。 */
export type AiMode = 'copilot' | 'agent'

export type AiAuditSource = 'agent' | 'user' | 'diagnosis'
export type AiAuditStatus = 'ok' | 'error'
export type AiAuditApproval = 'allowed' | 'denied' | 'not_required'

/** AI 审计条目；参数已脱敏并截断，不包含 prompt 正文。 */
export interface AiAuditRecord {
  at: string
  source: AiAuditSource
  tool: string
  /** 关联的 AI 会话；旧记录或非 AI 来源为空 */
  sessionId?: string
  connectionId?: string
  status: AiAuditStatus
  durationMs: number
  args?: string
  error?: string
  approval?: AiAuditApproval
  confirmedBy?: string
}

export interface AiAuditQueryInput {
  sessionId?: string
  limit?: number
}

/** Agent 专家角色：只影响提示词，不改变工具集、scope 与审批。 */
export type AiExpertRole = 'general' | 'dba' | 'host' | 'inspection'

/** AI 引擎生命周期状态。 */
export type AiEngineState = 'stopped' | 'starting' | 'ready' | 'error'

export interface AiStatus {
  state: AiEngineState
  /** 当前模型是否声明图像输入；false 时图片不会被发送 */
  imageInput: boolean
  /** 当前选中提供商是否已保存 API Key */
  configured: boolean
  /** 随应用安装的 dsh 版本 */
  version: string | null
  /** 当前选中的提供商 ID */
  provider: string | null
  model: string | null
  error: string | null
}

export interface AiSetApiKeyInput {
  apiKey: string
}

/** 模型 API 协议；与 dsh pi-ai 的 api 取值一致。 */
export type AiModelApi =
  | 'openai-completions'
  | 'openai-responses'
  | 'anthropic-messages'
  | 'google-generative-ai'

export type AiModelInput = 'text' | 'image'

/** 单个模型的配置；input 至少一项，缺省为纯文本。 */
export interface AiModelConfig {
  id: string
  label?: string
  contextWindow?: number
  maxTokens?: number
  input: AiModelInput[]
}

/** 提供商配置；内置预设的 api/baseURL 由 dsh 目录决定，自定义必须显式给出。 */
export interface AiProviderConfig {
  providerId: string
  label: string
  source: 'builtin' | 'custom'
  api?: AiModelApi
  baseURL?: string
  models: AiModelConfig[]
  updatedAt: string
}

export interface AiModelSettings {
  version: 1
  providers: AiProviderConfig[]
  active: { providerId: string; modelId: string } | null
}

/** 密钥只写：渲染层只拿到是否已配置与脱敏预览。 */
export interface AiProviderKeyState {
  configured: boolean
  preview: string
}

export interface AiProviderView extends AiProviderConfig {
  key: AiProviderKeyState
  /** 是否已具备启动条件（有密钥且有模型） */
  available: boolean
}

export interface AiModelSettingsView {
  providers: AiProviderView[]
  active: { providerId: string; modelId: string } | null
  presets: Array<{ providerId: string; label: string; added: boolean }>
  /** 当前模型是否声明图片输入（以配置声明为准） */
  imageInput: boolean
  error: string | null
}

export interface AiProviderSaveInput {
  providerId: string
  label?: string
  api?: AiModelApi
  baseURL?: string
  models: AiModelConfig[]
  /** 仅新建或替换密钥时传；留空表示不修改已有密钥 */
  apiKey?: string
}

export interface AiModelKeyInput {
  providerId: string
  apiKey: string
}

export interface AiModelActiveInput {
  providerId: string
  modelId: string
}

export interface AiStartResult {
  sessionId: string
  copilotSessionId: string
}

/** Copilot 发起请求时携带的工作区上下文；不含任何凭据。 */
export interface AiWorkspaceContext {
  connectionId: string
  sql?: string
  selection?: string
  error?: string
}

export interface AiCopilotInput {
  text: string
  context?: AiWorkspaceContext
  /** 已导入的附件 id；主进程解析，未知 id 直接拒绝 */
  attachmentIds?: string[]
}

export interface AgentTaskScope {
  targets: {id:string; updatedAt:string}[]
  incident?: import('./incidents').CheckInput & {topologyId?:string; topologyRevision?:string}
}
export interface AiPromptInput {
  taskScope?: AgentTaskScope
  sessionId: string
  text: string
  /** 已导入的附件 id；主进程解析，未知 id 直接拒绝 */
  attachmentIds?: string[]
  /** 未传或空数组均不授权连接。 */
  scopeConnectionIds?: string[]
  /** 专家角色，仅追加提示词；缺省为通用 */
  role?: AiExpertRole
}

export interface AiSessionInput {
  sessionId: string
}

export type AiApprovalOptionKind = 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always'

/** 审批风险等级：只读 / 普通变更 / 生产变更。 */
export type AiApprovalRisk = 'low' | 'medium' | 'high'

export interface AiApprovalOption {
  optionId: string
  name: string
  kind: AiApprovalOptionKind
}

export interface AiApprovalRequest {
  id: string
  title: string
  kind: string
  options: AiApprovalOption[]
  /** 待执行的 SQL / 命令预览，仅本地写工具审批使用 */
  detail?: string
  /** 审批风险等级；界面据此标色 */
  risk: AiApprovalRisk
  /** 目标连接环境；仅能解析到具体连接时提供 */
  env?: Environment
  /** 生产连接写操作需要界面显式确认 */
  requiresProdConfirm?: boolean
}

export interface AiApprovalInput {
  id: string
  /** null 表示拒绝 */
  optionId: string | null
  /** 生产连接写操作确认；缺失视为未确认 */
  confirmedProd?: boolean
}

/** 连接级 AI 记忆：只存脱敏后的工具与 SQL 摘要，不含结果行与凭据。 */
export interface AiMemoryEntry {
  connectionId: string
  connectionName: string
  useCount: number
  lastUsedAt: string
  lastTool: string
  lastSql: string | null
  lastSummary: string | null
}

export interface AiMemorySummary {
  entries: AiMemoryEntry[]
  total: number
  updatedAt: string | null
}

/** 单模式上下文用量；数据来自 ACP usage_update。 */
export interface AiUsageStats {
  used: number | null
  size: number | null
  percent: number | null
  peakUsed: number | null
  samples: number
  requests: number
  toolCalls: number
  updatedAt: string | null
}

export interface AiUsageSummary {
  agent: AiUsageStats
  copilot: AiUsageStats
}

/* ----------------------------- 044 受控脚本执行 ----------------------------- */

export type ScriptInterpreter = 'bash' | 'sh' | 'python3'
export type ScriptRunStatus = 'running' | 'succeeded' | 'failed' | 'timedout' | 'cancelled'
export type ScriptVerifyStatus = 'skipped' | 'passed' | 'failed'
export type ScriptOrigin = 'ui' | 'agent'

export interface ScriptDefinition {
  id: string
  name: string
  connectionId: string
  interpreter: ScriptInterpreter
  content: string
  /** 逐个参数传递，不拼接 shell 字符串 */
  args: string[]
  /** 相对远程 home 的子目录；空字符串表示 home */
  workdir: string
  timeoutMs: number
  version: number
  /** sha256(解释器 + 内容 + 参数 + 工作目录 + 超时) */
  contentHash: string
  createdAt: string
  updatedAt: string
}

export interface ScriptInput {
  id?: string
  name: string
  connectionId: string
  interpreter: ScriptInterpreter
  content: string
  args: string[]
  workdir: string
  timeoutMs: number
}

export interface ScriptVerifyInput {
  interpreter: ScriptInterpreter
  content: string
  timeoutMs: number
}

export interface ScriptPrepareInput {
  /** 已保存脚本；与 definition 二选一 */
  scriptId?: string
  /** 未保存的临时脚本（Agent 草拟或界面另存前试跑） */
  definition?: ScriptInput
  /** 可选验证脚本；缺省不验证 */
  verify?: ScriptVerifyInput
  origin: ScriptOrigin
}

export interface ScriptRunPreview {
  previewId: string
  expiresAt: string
  connectionId: string
  connectionName: string
  env: Environment
  scriptName: string
  interpreter: ScriptInterpreter
  content: string
  args: string[]
  workdir: string
  timeoutMs: number
  contentHash: string
  verify?: ScriptVerifyInput
}

export interface ScriptExecuteInput {
  previewId: string
  /** Agent 审批请求 id；界面本地执行为空 */
  approvalId?: string
  /** 生产连接必须由界面让用户输入连接名，服务端逐字比对 */
  confirmedName?: string
}

export interface ScriptExecuteResult {
  runId: string
}

export interface ScriptRunSummary {
  id: string
  scriptId: string | null
  scriptName: string
  connectionId: string
  connectionName: string
  env: Environment
  interpreter: ScriptInterpreter
  contentHash: string
  status: ScriptRunStatus
  exitCode: number | null
  startedAt: string | null
  finishedAt: string | null
  durationMs: number | null
  outputTruncated: boolean
  verifyStatus: ScriptVerifyStatus
  approvalId: string | null
  origin: ScriptOrigin
}

export interface ScriptRunDetail extends ScriptRunSummary {
  stdout: string
  stderr: string
  verifyOutput: string
  /** 远端临时目录清理失败时的说明；成功为 null */
  cleanupWarning: string | null
}

export interface ScriptRunQueryInput {
  connectionId?: string
  limit?: number
}

export interface ScriptRunEvent {
  runId: string
  type: 'output' | 'update'
  stream?: 'stdout' | 'stderr' | 'verify'
  chunk?: string
  status?: ScriptRunStatus
  exitCode?: number | null
}

/* ----------------------------- 045 Docker Compose 受控部署 ----------------------------- */

export type DockerContainerAction = 'start' | 'stop' | 'restart'
export type DockerHealthState = 'healthy' | 'unhealthy' | 'starting' | 'none'

export interface DockerContainerInfo {
  id: string
  name: string
  image: string
  state: 'running' | 'exited' | 'paused' | 'restarting' | 'created' | 'dead'
  status: string
  ports: string
  project: string
  service: string
  health: DockerHealthState
  createdAt: string
}

export interface DockerComposeService {
  name: string
  image: string
  state: string
  health: DockerHealthState
}

export interface DockerComposeProject {
  name: string
  status: string
  services: DockerComposeService[]
}

export interface DockerOverview {
  version: string
  containers: DockerContainerInfo[]
  projects: DockerComposeProject[]
  /** 非致命降级提示（例如 Compose 版本不支持 JSON 输出，项目按容器标签推断） */
  warnings?: string[]
}

export interface DockerOverviewInput {
  connectionId: string
}

export interface DockerLogsInput {
  connectionId: string
  containerId: string
  /** 日志行数，默认 500，范围 1–2000 */
  tail?: number
}

export interface DockerLogsResult {
  text: string
  truncated: boolean
}

export interface DockerActionPrepareInput {
  connectionId: string
  containerId: string
  action: DockerContainerAction
}

export interface DockerActionPreview {
  previewId: string
  expiresAt: string
  connectionId: string
  connectionName: string
  env: Environment
  containerId: string
  containerName: string
  action: DockerContainerAction
}

export interface DockerActionExecuteInput {
  previewId: string
  /** Agent 审批请求 id；界面本地执行为空 */
  approvalId?: string
  /** 生产连接必须由界面让用户输入连接名，服务端逐字比对 */
  confirmedName?: string
}

export interface DockerActionExecuteResult {
  ok: boolean
  message: string
}

export type DeployStatus = 'running' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted'
export type DeployStepStatus = 'pending' | 'running' | 'succeeded' | 'failed' | 'skipped'
export type DeployHealthStatus = 'skipped' | 'passed' | 'failed'
export type DeployHealthType = 'compose' | 'http'
export type DeployOrigin = 'ui' | 'agent'

export interface DeployEnvVar {
  key: string
  value: string
}

export interface DeployHealthInput {
  type: DeployHealthType
  /** type=http 时必填，仅允许 http / https */
  url?: string
  /** 观察窗口，默认 60 秒，范围 10 秒–10 分钟 */
  windowMs: number
  /** 轮询间隔，默认 3 秒，范围 1–30 秒 */
  intervalMs: number
}

export interface ComposeDeployInput {
  connectionId: string
  project: string
  composeContent: string
  env: DeployEnvVar[]
  health: DeployHealthInput
  /** 部署超时，默认 5 分钟，范围 30 秒–15 分钟 */
  timeoutMs: number
  /** 按历史版本重新部署时传入，用于记录来源 */
  baseVersion?: number
}

export interface DeployPreview {
  previewId: string
  expiresAt: string
  connectionId: string
  connectionName: string
  env: Environment
  project: string
  version: number
  composeContent: string
  images: string[]
  ports: string[]
  envKeys: string[]
  warnings: string[]
  health: DeployHealthInput
  timeoutMs: number
  contentHash: string
}

export interface DeployStep {
  id: string
  label: string
  status: DeployStepStatus
  startedAt: string | null
  finishedAt: string | null
  detail: string
}

export interface DeploySummary {
  id: string
  connectionId: string
  connectionName: string
  env: Environment
  project: string
  version: number
  contentHash: string
  status: DeployStatus
  healthStatus: DeployHealthStatus
  steps: DeployStep[]
  origin: DeployOrigin
  startedAt: string | null
  finishedAt: string | null
  durationMs: number | null
  approvalId: string | null
}

export interface DeployDetail extends DeploySummary {
  logs: string
}

export interface DeployExecuteInput {
  previewId: string
  /** Agent 审批请求 id；界面本地执行为空 */
  approvalId?: string
  /** 生产连接必须由界面让用户输入连接名，服务端逐字比对 */
  confirmedName?: string
}

export interface DeployExecuteResult {
  deployId: string
}

export interface DeployQueryInput {
  connectionId?: string
  project?: string
  limit?: number
}

/** 读取历史归档的 Compose 版本，用于按版本重新部署。 */
export interface DeployComposeVersionInput {
  connectionId: string
  project: string
  version: number
}

export interface DeployEvent {
  deployId: string
  type: 'output' | 'update'
  chunk?: string
  status?: DeployStatus
  step?: DeployStep
}

/** 故障事件来源：手动发起 / 部署健康失败 / 健康观察任务。 */
export type FaultEventSource = 'manual' | 'deploy' | 'monitor' | 'inspection'

export type FaultEventStatus =
  | 'open'
  | 'diagnosing'
  | 'waiting-confirm'
  | 'recovering'
  | 'verifying'
  | 'recovered'
  | 'failed'
  | 'stopped'
  | 'interrupted'

export type FaultSeverity = 'info' | 'warning' | 'critical'

export type FaultEvidenceStatus = 'ok' | 'failed' | 'denied' | 'skipped'

export interface FaultEvidenceItem {
  hostCheck?: {
    steps: Pick<DiagnosisStep, 'title' | 'status' | 'summary' | 'error'>[]
    findings: Pick<DiagnosisFinding, 'severity' | 'title'>[]
  }
  logAnalysis?: Pick<import('./insights').LogReport,
    'start' | 'middle' | 'end' | 'current' | 'previous' | 'outside' | 'skippedLines' | 'truncated' | 'context'>
  id: string
  title: string
  source: 'docker' | 'ssh-metrics' | 'ssh-log' | 'deploy' | 'diagnosis'
  status: FaultEvidenceStatus
  collectedAt: string | null
  summary: string
  /** 采集失败原因；status=ok 时为空 */
  error?: string
  /** 结构化片段，统一截断；不保存完整日志 */
  detail?: string
}

export interface FaultFinding {
  id: string
  severity: FaultSeverity
  kind: 'confirmed' | 'suspected' | 'pending'
  title: string
  detail: string
  evidenceIds: string[]
}

export interface FaultTimelineStep {
  id: string
  label: string
  status: 'pending' | 'running' | 'succeeded' | 'failed' | 'skipped'
  startedAt: string | null
  finishedAt: string | null
  detail: string
}

export interface FaultRecoveryPlan {
  action: 'restart'
  containerId: string
  containerName: string
  /** 策略自动执行时为 policyId；手动确认为空 */
  policyId: string | null
  attempt: number
  /** 当日剩余可执行次数 */
  remainingToday: number
  cooldownUntil: string | null
  warnings: string[]
}

export interface FaultRecoveryPreview {
  previewId: string
  expiresAt: string
  connectionId: string
  connectionName: string
  env: Environment
  eventId: string
  plan: FaultRecoveryPlan
  evidenceHash: string
}

export type FaultVerificationResult = 'recovered' | 'not-recovered' | 'uncertain' | 'stopped'

export interface FaultVerification {
  windowMs: number
  intervalMs: number
  attempts: number
  lastProbeAt: string | null
  result: FaultVerificationResult | null
  detail: string
}

export interface FaultEventSummary {
  id: string
  connectionId: string
  connectionName: string
  env: Environment
  source: FaultEventSource
  status: FaultEventStatus
  severity: FaultSeverity
  title: string
  targetContainerId: string
  targetContainerName: string
  project: string
  policyId: string | null
  createdAt: string
  updatedAt: string
}

export interface FaultEventDetail extends FaultEventSummary {
  conclusion: string
  evidence: FaultEvidenceItem[]
  findings: FaultFinding[]
  timeline: FaultTimelineStep[]
  plan: FaultRecoveryPlan | null
  verification: FaultVerification
  approvalId: string | null
  /** 转人工原因与建议 */
  handover: string | null
  /** 是否由策略自动执行 */
  autoRecovered: boolean
}

export interface FaultEventQueryInput {
  /** 工作台需要看全活动事件，limit 只裁剪终态历史。 */
  includeAllActive?: boolean
  targetContainerId?: string
  connectionId?: string
  status?: FaultEventStatus
  limit?: number
}

export interface FaultCreateInput {
  connectionId: string
  containerId: string
  source: FaultEventSource
  note?: string
}

export interface FaultDiagnoseInput {
  eventId: string
  /** 可选：叠加运行 022 的 host-resource 剧本 */
  runDiagnosisPlaybook?: boolean
}

export interface FaultRecoverInput {
  eventId: string
  previewId?: string
  approvalId?: string
  confirmedName?: string
  /** 手动执行时为 true；策略自动执行由主进程内部置为 false */
  requireConfirm: boolean
}

export interface FaultPolicyHealth {
  type: 'compose' | 'http'
  url?: string
  intervalSec: number
  failureThreshold: number
  windowSec: number
  pollSec: number
}

export interface FaultPolicyTarget {
  containerId: string
  containerName: string
}

export interface FaultPolicy {
  id: string
  connectionId: string
  connectionName: string
  env: Environment
  enabled: boolean
  targets: FaultPolicyTarget[]
  health: FaultPolicyHealth
  autoRecover: boolean
  cooldownMin: number
  maxPerDay: number
  /** 生产连接启用自动恢复时的确认时间；不保存连接名文本 */
  prodAutoConfirmedAt: string | null
  lastTriggeredAt: string | null
  usedToday: number
  updatedAt: string
}

export interface FaultPolicyInput {
  id?: string
  connectionId: string
  enabled: boolean
  targets: FaultPolicyTarget[]
  health: FaultPolicyHealth
  autoRecover: boolean
  cooldownMin: number
  maxPerDay: number
  /** 生产环境保存策略时必须提供连接名 */
  confirmedName?: string
}

export interface FaultEventPush {
  eventId: string
  type: 'update'
  event?: FaultEventSummary
}

/* ------------------------------ 故障复盘 ------------------------------ */

export type PostmortemDraftStatus = 'draft' | 'approved' | 'rejected'

export type PostmortemSourceId = 'fault' | 'release' | 'notification' | 'script-run' | 'audit'

export type PostmortemSourceStatus = 'ok' | 'empty' | 'failed'

export interface PostmortemSourceState {
  id: PostmortemSourceId
  status: PostmortemSourceStatus
  /** 窗口内读取到的记录数 */
  count: number
  detail: string
  /** status=failed 时的错误摘要 */
  error?: string
}

export type PostmortemEvidenceType =
  | 'fault-event'
  | 'fault-evidence'
  | 'timeline'
  | 'finding'
  | 'release'
  | 'notification'
  | 'script-run'
  | 'audit'

/** 证据引用只保留类型、ID、标签与时间，不复制正文。 */
export interface PostmortemEvidenceRef {
  type: PostmortemEvidenceType
  id: string
  label: string
  at: string | null
}

export type PostmortemStatementKind = 'fact' | 'assumption' | 'gap'

export interface PostmortemStatement {
  id: string
  kind: PostmortemStatementKind
  title: string
  detail: string
  evidence: PostmortemEvidenceRef[]
}

export interface PostmortemTimelineEntry {
  id: string
  at: string | null
  source: PostmortemSourceId
  title: string
  detail: string
  evidence: PostmortemEvidenceRef[]
}

export type PostmortemFollowUpKind =
  | 'monitoring'
  | 'automation'
  | 'runbook'
  | 'process'
  | 'verification'

export interface PostmortemFollowUp {
  id: string
  kind: PostmortemFollowUpKind
  title: string
  detail: string
  /** 仅建议；执行前必须人工确认 */
  requiresApproval: true
  applicableConditions: string[]
  evidence: PostmortemEvidenceRef[]
}

export interface PostmortemReview {
  reviewer: string
  decision: 'approved' | 'rejected'
  comment: string
  reviewedAt: string
  /** 审核通过后生成的知识条目 ID */
  entryId: string | null
}

export interface PostmortemDraft {
  id: string
  eventId: string
  connectionId: string
  connectionName: string
  env: Environment
  status: PostmortemDraftStatus
  title: string
  windowStart: string
  windowEnd: string
  eventStatus: FaultEventStatus
  eventSeverity: FaultSeverity
  createdAt: string
  updatedAt: string
  sources: PostmortemSourceState[]
  timeline: PostmortemTimelineEntry[]
  facts: PostmortemStatement[]
  assumptions: PostmortemStatement[]
  gaps: PostmortemStatement[]
  followUps: PostmortemFollowUp[]
  notes: string[]
  headline: string
  review: PostmortemReview | null
}

export interface PostmortemGenerateInput {
  eventId: string
  /** 事件建立前回看小时数，1–168，默认 24 */
  lookbackHours?: number
}

export interface PostmortemQueryInput {
  eventId?: string
  status?: PostmortemDraftStatus
  limit?: number
}

export interface PostmortemDraftSummary {
  id: string
  eventId: string
  connectionId: string
  connectionName: string
  env: Environment
  status: PostmortemDraftStatus
  title: string
  eventStatus: FaultEventStatus
  factCount: number
  assumptionCount: number
  gapCount: number
  followUpCount: number
  createdAt: string
  updatedAt: string
  reviewedAt: string | null
}

export type PostmortemKnowledgeStatus = 'active' | 'superseded'

export interface PostmortemKnowledgeEntry {
  id: string
  draftId: string
  eventId: string
  connectionId: string
  connectionName: string
  env: Environment
  title: string
  version: number
  status: PostmortemKnowledgeStatus
  /** 适用条件：环境、连接、服务/项目、容器等 */
  applicableConditions: string[]
  facts: string[]
  followUps: string[]
  /** 只保留标签与 ID，不包含日志正文 */
  evidenceRefs: PostmortemEvidenceRef[]
  reviewer: string
  reviewComment: string
  createdAt: string
  updatedAt: string
}

export interface PostmortemReviewInput {
  draftId: string
  decision: 'approved' | 'rejected'
  reviewer: string
  comment?: string
  /** 通过时必填：适用条件，1–10 条 */
  applicableConditions?: string[]
}

export interface PostmortemReviewResult {
  draft: PostmortemDraft
  entry: PostmortemKnowledgeEntry | null
}

export interface PostmortemKnowledgeQueryInput {
  eventId?: string
  status?: PostmortemKnowledgeStatus
  limit?: number
}

/* ------------------------------ 运维知识库检索 ------------------------------ */

export type KnowledgeDocumentKind = 'postmortem' | 'markdown'

export type KnowledgeDocumentStatus = 'active' | 'superseded' | 'expired'

export type KnowledgeSourceId = 'postmortem' | 'markdown'

/** 知识文档摘要：列表与检索结果使用，不包含章节正文。 */
export interface KnowledgeDocumentSummary {
  id: string
  kind: KnowledgeDocumentKind
  title: string
  version: string
  /** null 表示不限定环境 */
  env: Environment | null
  project: string | null
  connectionIds: string[]
  connectionNames: string[]
  applicableConditions: string[]
  maintainer: string
  status: KnowledgeDocumentStatus
  expiresAt: string | null
  /** 复盘为事件 ID，Markdown 为来源文件路径 */
  sourceRef: string
  sectionCount: number
  updatedAt: string
}

/** 章节正文为纯文本，界面不解析 HTML。 */
export interface KnowledgeSection {
  id: string
  level: number
  /** 含父级路径的章节标题，例如「MySQL 排查 / 连接数」 */
  heading: string
  content: string
}

export interface KnowledgeDocument extends Omit<KnowledgeDocumentSummary, 'sectionCount'> {
  sourcePath: string | null
  createdAt: string
  sections: KnowledgeSection[]
}

export interface KnowledgeSourceState {
  id: KnowledgeSourceId
  status: 'ok' | 'empty' | 'failed'
  count: number
  detail: string
  error?: string
}

export interface KnowledgeLibraryTotals {
  documents: number
  active: number
  expired: number
  superseded: number
  sections: number
}

export interface KnowledgeLibrary {
  documents: KnowledgeDocumentSummary[]
  totals: KnowledgeLibraryTotals
  sourceStates: KnowledgeSourceState[]
  generatedAt: string
  scopeLimited: boolean
}

export interface KnowledgeLibraryQueryInput {
  includeHistory?: boolean
}

export interface KnowledgeSearchInput {
  /** 1–200 字符 */
  query: string
  env?: Environment
  connectionId?: string
  project?: string
  version?: string
  /** 适用条件子串匹配 */
  condition?: string
  /** 是否包含被替代的历史版本，默认 false */
  includeHistory?: boolean
  limit?: number
}

export interface KnowledgeApplicability {
  status: 'match' | 'mismatch' | 'unknown'
  reasons: string[]
}

export interface KnowledgeCitation {
  documentId: string
  documentTitle: string
  kind: KnowledgeDocumentKind
  version: string
  status: KnowledgeDocumentStatus
  sectionId: string
  sectionTitle: string
  snippet: string
  score: number
}

export interface KnowledgeSearchHit {
  document: KnowledgeDocumentSummary
  score: number
  citations: KnowledgeCitation[]
  applicability: KnowledgeApplicability
  warnings: string[]
}

export interface KnowledgeConflict {
  key: string
  title: string
  documentIds: string[]
  versions: string[]
  detail: string
}

export type KnowledgeSearchStatus = 'ok' | 'no-match' | 'stale-only'

export interface KnowledgeSearchStats {
  indexedDocuments: number
  indexedSections: number
  matchedDocuments: number
  excludedByScope: number
  excludedByApplicability: number
  excludedByHistory: number
}

export interface KnowledgeSearchResult {
  query: string
  status: KnowledgeSearchStatus
  hits: KnowledgeSearchHit[]
  conflicts: KnowledgeConflict[]
  warnings: string[]
  sourceStates: KnowledgeSourceState[]
  stats: KnowledgeSearchStats
  scopeLimited: boolean
  generatedAt: string
}

/** 仅允许修改 Markdown 文档元数据；正文以重新导入的文件为准。 */
export interface KnowledgeMetadataInput {
  id: string
  title: string
  version: string
  env: Environment | null
  project: string
  connectionNames: string[]
  applicableConditions: string[]
  maintainer: string
  status: 'active' | 'expired'
  expiresAt: string | null
}

export interface KnowledgeImportResult {
  cancelled: boolean
  document?: KnowledgeDocumentSummary
  warnings: string[]
}

/** AI 治理策略：只允许加严，不提供放宽审批的选项。 */
export interface AiGovernancePolicy {
  /** 被禁用的本地写工具名；空数组表示不额外禁用 */
  deniedWriteTools: string[]
  /** 生产连接写操作需要界面二次确认 */
  requireProdConfirm: boolean
  /** 实验：允许 dsh 派生同进程 spawn 子代理；默认关闭，重启应用生效 */
  subagentEnabled: boolean
}

export interface AiPolicyInput {
  deniedWriteTools: string[]
  requireProdConfirm: boolean
  subagentEnabled: boolean
}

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

/** AI 工具执行结果在工作区的落点；由主进程推送到渲染层。 */
export type AiWorkspaceAction =
  | {
      kind: 'sql_result'
      connectionId: string
      sql: string
      result: QueryResult
    }
  | {
      kind: 'sql_error'
      connectionId: string
      sql: string
      error: string
    }
  | {
      kind: 'chart'
      connectionId: string
      sql: string
      result: QueryResult
      chart: ChartSpec
    }
  | {
      kind: 'open'
      connectionId: string
      workspace: 'redis' | 'ssh'
      /** Redis 库索引 */
      db?: number
      /** Redis MATCH 模式 */
      pattern?: string
    }
  | {
      kind: 'diagnosis'
      report: DiagnosisReport
    }
  | {
      kind: 'sql_optimization'
      connectionId: string
      report: SqlOptimizationReport
      compare?: SqlOptimizationCompare
    }
  | {
      kind: 'mongo_result'
      connectionId: string
      database: string
      collection: string
      operation: MongoOperation
      /** 回填到编辑器的原始输入 */
      input: string
      field?: string
      limit?: number
      result: MongoQueryResult
    }

export type AiEvent =
  | { type: 'status'; status: AiStatus }
  | { type: 'delta'; mode: AiMode; sessionId: string; text: string }
  | { type: 'thought'; mode: AiMode; sessionId: string; text: string }
  | {
      type: 'tool'
      mode: AiMode
      sessionId: string
      toolCallId: string
      title: string
      status: string
    }
  | { type: 'done'; mode: AiMode; sessionId: string; stopReason: string }
  | {
      type: 'approval'
      mode: AiMode
      sessionId: string
      request: AiApprovalRequest
    }
  | {
      type: 'workspace'
      mode: AiMode
      sessionId: string
      action: AiWorkspaceAction
    }
  | { type: 'usage'; usage: AiUsageSummary }
  | { type: 'notice'; mode?: AiMode; sessionId: string | null; message: string }
  | { type: 'error'; mode?: AiMode; sessionId: string | null; message: string }


export type NodeEvent = 'started' | 'stopped' | 'desktop' | 'restarted' | 'exhausted' | 'resumed' |
  'gap' | 'success' | 'failed' | 'retry' | 'alertError' | 'drainTimeout' | 'startupError' | 'storageError'

export interface NodeHistory {
  heartbeat: string
  events: { at: string; kind: NodeEvent }[]
}

export interface WorkerStatus {
  independent?: NodeHistory & { enabled: boolean; supported: boolean; error?: string }
  recoveryError?: string
  loginStartup?: boolean
  enabled: boolean
  heartbeat: string
  gap?: { from: string; until: string; pending: string[]; recovered?: string[] }
  error?: string
}

export interface WorkflowInput {
  mode: 'check' | 'release'
  sshId: string
  dbId?: string
  project?: string
}
export interface WorkflowStep {
  receipt?: { version: number; approvalId: string | null; finishedAt: string }
  kind: 'host' | 'database' | 'deployment' | 'containers' | 'report'
  status: 'pending' | 'running' | 'waiting' | 'failed' | 'interrupted' | 'succeeded' | 'cancelled'
  attempts: number
  summary: string
  startedAt?: string
  finishedAt?: string
  deployId?: string
}
export interface WorkflowRun extends WorkflowInput {
  id: string
  source: 'user' | 'agent'
  targets: { id: string; name: string; type: ConnectionType; updatedAt: string }[]
  createdAt: string
  updatedAt: string
  status: Exclude<WorkflowStep['status'], 'pending'>
  steps: WorkflowStep[]
}

export interface DesktopApi {
  incidents: import('./incidents').IncidentsApi
  feishu: import('./feishu').FeishuApi
  workflow: {
    list: () => Promise<WorkflowRun[]>
    start: (input: WorkflowInput) => Promise<WorkflowRun>
    resume: (id: string) => Promise<WorkflowRun>
    cancel: (id: string) => Promise<WorkflowRun>
    reconcile: (id: string, deployId: string) => Promise<WorkflowRun>
  }
  worker: {
    status: () => Promise<WorkerStatus>
    setLoginStartup: (enabled: boolean) => Promise<WorkerStatus>
    setIndependent: (enabled: boolean) => Promise<WorkerStatus>
    configure: (enabled: boolean) => Promise<WorkerStatus>
  }
  maintenance: import('./maintenance').MaintenanceApi
  insights: import('./insights').InsightsApi
  infra: import('./infra').InfraApi
  app: {
    getInfo: () => Promise<AppInfo>
    /** 同步 Windows 标题栏浮层（系统窗口按钮）的配色，随明暗主题切换 */
    setTitleBarTheme: (input: { theme: 'light' | 'dark' }) => Promise<void>
    /** 解析系统拖入文件的本地路径，不透传 Electron 对象 */
    pathForFile: (file: File) => string
  }
  attachments: {
    pick: (input?: AttachmentPickInput) => Promise<AttachmentMeta[]>
    add: (input: { files: AttachmentFileInput[] }) => Promise<AttachmentMeta[]>
    remove: (id: string) => Promise<void>
    /** 用系统默认程序打开附件原文件 */
    open: (id: string) => Promise<void>
    /** 读取图片附件为 data URL，用于界内预览 */
    readImage: (id: string) => Promise<AttachmentPreview>
  }
  connections: {
    list: () => Promise<ConnectionSummary[]>
    save: (input: ConnectionInput) => Promise<ConnectionSummary>
    remove: (id: string) => Promise<void>
    test: (input: ConnectionInput) => Promise<TestConnectionResult>
    pickSqliteFile: () => Promise<string | null>
    exportConfig: () => Promise<ConnectionExportResult>
    importConfig: () => Promise<ConnectionImportResult>
  }
  query: {
    run: (input: QueryInput) => Promise<QueryResult>
    page: (input: QueryPageInput) => Promise<QueryResult>
    impact: (input: QueryImpactInput) => Promise<QueryImpact>
    write: (input: QueryWriteInput) => Promise<QueryWriteResult>
    batch: (input: BatchMysqlInput) => Promise<BatchMysqlResult>
    exportCsv: (input: ExportCsvInput) => Promise<ExportCsvResult>
    exportResult: (input: ExportResultInput) => Promise<ExportCsvResult>
    exportAll: (input: ExportAllInput) => Promise<ExportCsvResult>
  }
  sqlObjects: {
    namespaces: (input: SqlObjectConnectionInput) => Promise<SqlObjectNamespace[]>
    tables: (input: SqlObjectTablesInput) => Promise<SqlObjectTable[]>
    columns: (input: SqlObjectColumnsInput) => Promise<SqlObjectColumn[]>
  }
  mongodb: {
    databases: (input: MongoObjectInput) => Promise<MongoDatabaseInfo[]>
    collections: (input: MongoCollectionInput) => Promise<MongoCollectionInfo[]>
    indexes: (input: MongoIndexInput) => Promise<MongoIndexInfo[]>
    find: (input: MongoFindInput) => Promise<MongoQueryResult>
    aggregate: (input: MongoAggregateInput) => Promise<MongoQueryResult>
    count: (input: MongoCountInput) => Promise<MongoQueryResult>
    distinct: (input: MongoDistinctInput) => Promise<MongoQueryResult>
    exportJson: (input: MongoExportInput) => Promise<ExportCsvResult>
  }
  inspection: {
    templates: () => Promise<InspectionTemplateSummary[]>
    run: (input: InspectionRunInput, onProgress?: import('./task-progress').ProgressListener) => Promise<InspectionReport>
    exportReport: (input: InspectionExportInput) => Promise<InspectionExportResult>
  }
  handover: {
    generate: (input?: HandoverGenerateInput) => Promise<HandoverReport>
    exportReport: (input: HandoverExportInput) => Promise<HandoverExportResult>
  }
  storage: {
    scan: (input: StorageScanInput) => Promise<StorageScanReport>
    prepareCleanup: (input: StorageCleanupPrepareInput) => Promise<StorageCleanupPreview>
    executeCleanup: (input: StorageCleanupExecuteInput) => Promise<StorageCleanupResult>
  }
  scheduled: {
    list: () => Promise<ScheduledTask[]>
    save: (input: ScheduledTaskInput) => Promise<ScheduledTask>
    remove: (id: string) => Promise<void>
    setEnabled: (input: ScheduledTaskToggleInput) => Promise<ScheduledTask>
    run: (id: string) => Promise<ScheduledRunAccepted>
    runs: (input?: ScheduledRunQueryInput) => Promise<ScheduledRunRecord[]>
    previewCron: (cron: string) => Promise<ScheduledCronPreview>
    onChange: (listener: (event: ScheduledChangeEvent) => void) => () => void
  }
  dashboard: {
    list: () => Promise<DashboardState>
    saveWidget: (input: DashboardWidgetInput) => Promise<DashboardSaveResult>
    removeWidget: (id: string) => Promise<DashboardState>
    reorderWidgets: (ids: string[]) => Promise<DashboardState>
    setRefreshInterval: (seconds: number) => Promise<DashboardState>
  }
  alerts: {
    listRules: () => Promise<AlertRule[]>
    saveRule: (input: AlertRuleInput) => Promise<AlertRule>
    removeRule: (id: string) => Promise<void>
    setRuleEnabled: (input: AlertRuleToggleInput) => Promise<AlertRule>
    notifications: (input?: NotificationQueryInput) => Promise<NotificationList>
    correlate: (input?: AlertCorrelationQueryInput) => Promise<AlertCorrelationReport>
    markRead: (ids: string[]) => Promise<NotificationList>
    markAllRead: () => Promise<NotificationList>
    clearNotifications: () => Promise<NotificationList>
    onChange: (listener: (event: AlertsChangeEvent) => void) => () => void
  }
  diagnosis: {
    playbooks: () => Promise<DiagnosisPlaybookSummary[]>
    run: (input: DiagnosisRunInput, onProgress?: import('./task-progress').ProgressListener) => Promise<DiagnosisReport>
  }
  sqlOptimize: {
    explain: (input: SqlExplainInput) => Promise<SqlOptimizationReport>
    compare: (input: SqlExplainCompareInput) => Promise<SqlOptimizationCompare>
  }
  redis: {
    overview: (input: RedisOverviewInput) => Promise<RedisOverview>
    scan: (input: RedisScanInput) => Promise<RedisScanResult>
    inspect: (input: RedisDetailInput) => Promise<RedisKeyDetail>
    command: (input: RedisCommandInput) => Promise<RedisCommandResult>
    analyze: (input: RedisAnalyzeInput) => Promise<RedisCommandPlan>
    write: (input: RedisWriteInput) => Promise<RedisWriteResult>
  }
  ssh: {
    connect: (input: SshConnectInput) => Promise<SshConnectResult>
    write: (input: SshWriteInput) => Promise<void>
    resize: (input: SshResizeInput) => Promise<void>
    disconnect: (input: SshSessionInput) => Promise<void>
    listDir: (input: SshListDirInput) => Promise<SshListDirResult>
    upload: (input: SshUploadInput) => Promise<SshUploadResult>
    download: (input: SshDownloadInput) => Promise<SshDownloadResult>
    mkdir: (input: SshMkdirInput) => Promise<SshMkdirResult>
    listLocalDir: (input?: SshLocalListDirInput) => Promise<SshLocalListDirResult>
    pickLocalFiles: (input?: SshPickLocalFilesInput) => Promise<SshPickLocalFilesResult>
    sftpUpload: (input: SshSftpUploadInput) => Promise<SshSftpTransferResult>
    sftpDownload: (input: SshSftpDownloadInput) => Promise<SshSftpTransferResult>
    onTransfer: (listener: (event: SshSftpTransferEvent) => void) => () => void
    metrics: (input: SshSessionInput) => Promise<SshMetrics>
    metricsHistory: (input: SshSessionInput) => Promise<SshMetricsHistory>
    openTunnel: (input: SshTunnelInput) => Promise<SshTunnelInfo>
    closeTunnel: (input: SshTunnelCloseInput) => Promise<void>
    listTunnels: () => Promise<SshTunnelInfo[]>
    batchMetrics: (input: BatchMetricsInput) => Promise<BatchMetricsResult>
    probeHostKey: (input: { host: string; port: number }) => Promise<SshProbeResult>
    onData: (listener: (event: SshDataEvent) => void) => () => void
    onClose: (listener: (event: SshCloseEvent) => void) => () => void
  }
  scripts: {
    list: () => Promise<ScriptDefinition[]>
    save: (input: ScriptInput) => Promise<ScriptDefinition>
    remove: (id: string) => Promise<void>
    prepare: (input: ScriptPrepareInput) => Promise<ScriptRunPreview>
    execute: (input: ScriptExecuteInput) => Promise<ScriptExecuteResult>
    cancel: (runId: string) => Promise<void>
    runs: (input?: ScriptRunQueryInput) => Promise<ScriptRunSummary[]>
    runDetail: (runId: string) => Promise<ScriptRunDetail>
    onEvent: (listener: (event: ScriptRunEvent) => void) => () => void
  }
  docker: {
    overview: (input: DockerOverviewInput) => Promise<DockerOverview>
    logs: (input: DockerLogsInput) => Promise<DockerLogsResult>
    prepareAction: (input: DockerActionPrepareInput) => Promise<DockerActionPreview>
    executeAction: (input: DockerActionExecuteInput) => Promise<DockerActionExecuteResult>
  }
  service: {
    status: (input: ServiceStatusInput) => Promise<ServiceStatus>
    logs: (input: ServiceLogsInput) => Promise<ServiceLogsResult>
    prepareAction: (input: ServiceActionPrepareInput) => Promise<ServiceActionPreview>
    executeAction: (input: ServiceActionExecuteInput) => Promise<ServiceActionResult>
  }
  runbooks: {
    list: () => Promise<RunbookDefinition[]>
    detail: (id: string, version?: number) => Promise<RunbookDefinition>
    save: (input: RunbookInput) => Promise<RunbookDefinition>
    remove: (id: string) => Promise<void>
    run: (input: RunbookRunInput, onProgress?: import('./task-progress').ProgressListener) => Promise<RunbookRunSummary>
    runs: (limit?: number) => Promise<RunbookRunSummary[]>
    runDetail: (runId: string) => Promise<RunbookRunDetail>
    review: (runId: string, outcome: 'confirmed' | 'not-applied') => Promise<RunbookRunSummary>
  }
  releases: {
    applications: () => Promise<ReleaseApplication[]>
    saveApplication: (input: ReleaseApplicationInput) => Promise<ReleaseApplication>
    removeApplication: (id: string) => Promise<void>
    prepare: (input: ReleasePreviewInput) => Promise<ReleasePreview>
    execute: (input: ReleaseExecuteInput) => Promise<ReleaseRecord>
    prepareRollback: (applicationId: string) => Promise<ReleaseRollbackPreview>
    executeRollback: (input: ReleaseExecuteInput) => Promise<ReleaseRecord>
    list: (applicationId?: string, limit?: number) => Promise<ReleaseRecord[]>
    detail: (releaseId: string) => Promise<ReleaseRecord>
    promotionTargets: (applicationId: string) => Promise<ReleasePromotionTarget[]>
    preparePromotion: (input: ReleasePromotionInput) => Promise<ReleasePromotionPreview>
    prepareBatch: (input: ReleaseBatchInput) => Promise<ReleaseBatchPreview>
    executeBatch: (input: ReleaseBatchExecuteInput) => Promise<ReleaseBatchRecord>
    batchList: (limit?: number) => Promise<ReleaseBatchRecord[]>
    batchDetail: (planId: string) => Promise<ReleaseBatchRecord>
    tickets: (applicationId?: string) => Promise<ReleaseTicket[]>
    createTicket: (input: ReleaseTicketInput) => Promise<ReleaseTicket>
    approveTicket: (input: ReleaseTicketDecisionInput) => Promise<ReleaseTicket>
    rejectTicket: (input: ReleaseTicketDecisionInput) => Promise<ReleaseTicket>
    cancelTicket: (ticketId: string) => Promise<ReleaseTicket>
    freezeWindows: () => Promise<ReleaseFreezeWindow[]>
    saveFreezeWindow: (input: ReleaseFreezeWindowInput) => Promise<ReleaseFreezeWindow>
    removeFreezeWindow: (id: string) => Promise<void>
    webhookConfig: () => Promise<ReleaseWebhookConfig>
    saveWebhookConfig: (input: ReleaseWebhookConfigInput) => Promise<ReleaseWebhookConfig>
    rotateWebhookToken: () => Promise<ReleaseWebhookConfig>
    webhookLogs: (limit?: number) => Promise<ReleaseWebhookLogEntry[]>
  }
  deploy: {
    prepare: (input: ComposeDeployInput) => Promise<DeployPreview>
    execute: (input: DeployExecuteInput) => Promise<DeployExecuteResult>
    cancel: (deployId: string) => Promise<void>
    list: (input?: DeployQueryInput) => Promise<DeploySummary[]>
    detail: (deployId: string) => Promise<DeployDetail>
    composeVersion: (input: DeployComposeVersionInput) => Promise<string | null>
    onEvent: (listener: (event: DeployEvent) => void) => () => void
  }
  fault: {
    listEvents: (input?: FaultEventQueryInput) => Promise<FaultEventSummary[]>
    detail: (eventId: string) => Promise<FaultEventDetail>
    create: (input: FaultCreateInput) => Promise<FaultEventDetail>
    diagnose: (input: FaultDiagnoseInput) => Promise<FaultEventDetail>
    prepareRecover: (input: { eventId: string }) => Promise<FaultRecoveryPreview>
    executeRecover: (input: FaultRecoverInput) => Promise<{ ok: boolean; message: string }>
    stop: (input: { eventId: string; reason: string }) => Promise<void>
    listPolicies: () => Promise<FaultPolicy[]>
    savePolicy: (input: FaultPolicyInput) => Promise<FaultPolicy>
    removePolicy: (policyId: string) => Promise<void>
    onEvent: (listener: (event: FaultEventPush) => void) => () => void
  }
  postmortem: {
    create: (input: PostmortemGenerateInput) => Promise<PostmortemDraft>
    list: (input?: PostmortemQueryInput) => Promise<PostmortemDraftSummary[]>
    detail: (draftId: string) => Promise<PostmortemDraft>
    review: (input: PostmortemReviewInput) => Promise<PostmortemReviewResult>
    knowledge: (input?: PostmortemKnowledgeQueryInput) => Promise<PostmortemKnowledgeEntry[]>
  }
  knowledge: {
    library: (input?: KnowledgeLibraryQueryInput) => Promise<KnowledgeLibrary>
    detail: (documentId: string) => Promise<KnowledgeDocument>
    search: (input: KnowledgeSearchInput) => Promise<KnowledgeSearchResult>
    pickImport: () => Promise<KnowledgeImportResult>
    update: (input: KnowledgeMetadataInput) => Promise<KnowledgeDocumentSummary>
    remove: (documentId: string) => Promise<void>
  }
  ai: {
    status: () => Promise<AiStatus>
    setApiKey: (input: AiSetApiKeyInput) => Promise<AiStatus>
    models: () => Promise<AiModelSettingsView>
    saveProvider: (input: AiProviderSaveInput) => Promise<AiModelSettingsView>
    removeProvider: (input: { providerId: string }) => Promise<AiModelSettingsView>
    setModelKey: (input: AiModelKeyInput) => Promise<AiModelSettingsView>
    setActiveModel: (input: AiModelActiveInput) => Promise<AiStatus>
    start: () => Promise<AiStartResult>
    copilot: (input: AiCopilotInput) => Promise<{ accepted: true }>
    prompt: (input: AiPromptInput) => Promise<{ accepted: true }>
    approval: (input: AiApprovalInput) => Promise<void>
    cancel: (input: AiSessionInput) => Promise<void>
    exportAudit: () => Promise<ExportCsvResult>
    audit: (input?: AiAuditQueryInput) => Promise<AiAuditRecord[]>
    usage: () => Promise<AiUsageSummary>
    memory: () => Promise<AiMemorySummary>
    clearMemory: () => Promise<{ cleared: number }>
    policy: () => Promise<AiGovernancePolicy>
    setPolicy: (input: AiPolicyInput) => Promise<AiGovernancePolicy>
    onEvent: (listener: (event: AiEvent) => void) => () => void
  }
}
