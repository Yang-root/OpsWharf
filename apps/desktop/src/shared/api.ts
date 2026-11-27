/** 跨进程共享的契约类型：preload 实现、渲染进程消费。 */

export interface AppInfo {
  name: string
  version: string
  platform: string
}

export type ConnectionType = 'mysql' | 'redis' | 'ssh'
export type Environment = 'prod' | 'test' | 'local'

export interface ConnectionSummary {
  id: string
  name: string
  type: ConnectionType
  host: string
  port: number
  username: string
  database: string
  env: Environment
  /** 自定义分组；为空时按 env 归组 */
  group: string
  readonly: boolean
  hasSecret: boolean
  hasPrivateKey: boolean
  createdAt: string
  updatedAt: string
}

export interface ConnectionInput {
  id?: string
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
  env: Environment
  group?: string
  readonly: boolean
}

export interface TestConnectionResult {
  ok: boolean
  message: string
  latencyMs?: number
}

/** 连接配置导入导出：不包含 id、密码、私钥与时间戳。 */
export interface ConnectionPortable {
  name: string
  type: ConnectionType
  host: string
  port: number
  username: string
  database: string
  env: Environment
  group: string
  readonly: boolean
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

export type QueryCell = string | number | boolean | null

export interface QueryInput {
  connectionId: string
  sql: string
}

export interface QueryResult {
  columns: string[]
  rows: QueryCell[][]
  rowCount: number
  durationMs: number
  truncated: boolean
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
}

/** AI 双模式：Copilot 只给建议，Agent 可调只读工具。 */
export type AiMode = 'copilot' | 'agent'

/** AI 引擎生命周期状态。 */
export type AiEngineState = 'stopped' | 'starting' | 'ready' | 'error'

export interface AiStatus {
  state: AiEngineState
  /** 是否已保存 DeepSeek API Key */
  configured: boolean
  /** 随应用安装的 dsh 版本 */
  version: string | null
  model: string | null
  error: string | null
}

export interface AiSetApiKeyInput {
  apiKey: string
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
}

export interface AiPromptInput {
  sessionId: string
  text: string
  /** 本次任务允许访问的连接；不传表示不限制，空数组表示全部禁止 */
  scopeConnectionIds?: string[]
}

export interface AiSessionInput {
  sessionId: string
}

export type AiApprovalOptionKind = 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always'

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
}

export interface AiApprovalInput {
  id: string
  /** null 表示拒绝 */
  optionId: string | null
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
  | { type: 'error'; mode?: AiMode; sessionId: string | null; message: string }


export interface DesktopApi {
  app: {
    getInfo: () => Promise<AppInfo>
  }
  connections: {
    list: () => Promise<ConnectionSummary[]>
    save: (input: ConnectionInput) => Promise<ConnectionSummary>
    remove: (id: string) => Promise<void>
    test: (input: ConnectionInput) => Promise<TestConnectionResult>
    exportConfig: () => Promise<ConnectionExportResult>
    importConfig: () => Promise<ConnectionImportResult>
  }
  query: {
    run: (input: QueryInput) => Promise<QueryResult>
    impact: (input: QueryImpactInput) => Promise<QueryImpact>
    write: (input: QueryWriteInput) => Promise<QueryWriteResult>
    batch: (input: BatchMysqlInput) => Promise<BatchMysqlResult>
    exportCsv: (input: ExportCsvInput) => Promise<ExportCsvResult>
    exportResult: (input: ExportResultInput) => Promise<ExportCsvResult>
    exportAll: (input: ExportAllInput) => Promise<ExportCsvResult>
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
    metrics: (input: SshSessionInput) => Promise<SshMetrics>
    metricsHistory: (input: SshSessionInput) => Promise<SshMetricsHistory>
    openTunnel: (input: SshTunnelInput) => Promise<SshTunnelInfo>
    closeTunnel: (input: SshTunnelCloseInput) => Promise<void>
    listTunnels: () => Promise<SshTunnelInfo[]>
    batchMetrics: (input: BatchMetricsInput) => Promise<BatchMetricsResult>
    onData: (listener: (event: SshDataEvent) => void) => () => void
    onClose: (listener: (event: SshCloseEvent) => void) => () => void
  }
  ai: {
    status: () => Promise<AiStatus>
    setApiKey: (input: AiSetApiKeyInput) => Promise<AiStatus>
    start: () => Promise<AiStartResult>
    copilot: (input: AiCopilotInput) => Promise<{ accepted: true }>
    prompt: (input: AiPromptInput) => Promise<{ accepted: true }>
    approval: (input: AiApprovalInput) => Promise<void>
    cancel: (input: AiSessionInput) => Promise<void>
    exportAudit: () => Promise<ExportCsvResult>
    onEvent: (listener: (event: AiEvent) => void) => () => void
  }
}
