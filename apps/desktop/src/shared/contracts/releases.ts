import type { Environment } from './connections'
import type { DeployHealthStatus, DeployEnvVar, DeployHealthInput, DeployPreview } from './deploy'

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
  projectRunId?: string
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
