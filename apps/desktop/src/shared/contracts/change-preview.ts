import type { Environment } from './connections'

export type ChangePreviewStatus = 'ready' | 'noop' | 'conflict'

/** 135 与 144 统一冲突严重级别枚举。 */
export type ChangeConflictSeverity = 'blocking' | 'warning'

/** 预演摘要来源标识：135 统一预演引擎 vs 既有工具原生预览包装。 */
export type ChangePreviewSource = 'dry_run_135' | 'tool_preview'

export type ChangeResourceType =
  | 'host_file'
  | 'host_script'
  | 'host_service'
  | 'host_package'
  | 'host_cron'
  | 'host_storage'
  | 'docker_container'
  | 'docker_compose'
  | 'docker_env'
  | 'k8s_cluster'
  | 'k8s_workload'
  | 'database_sql'
  | 'redis_key'
  | 'inspection_plan'
  | 'llm_service'
  | 'load_balancer'
  | 'release_app'
  | 'module_config'
  | 'runbook'

export interface ChangeTargetRef {
  connectionId?: string
  connectionName?: string
  env?: Environment
  /** 对外展示用修订前 12 位十六进制摘要（服务端内部保留完整 fullTargetRevision 做严格比对）。 */
  targetRevision?: string
  resourceType: ChangeResourceType
  /** 已脱敏的资源标识（路径 / 服务单元 / 容器 / 项目名 / 计划名等）。 */
  resourceId?: string
  /** 涉及路径清单（最多 20 项）。 */
  paths?: string[]
  workdir?: string
  executeUser?: string
}

export type ChangeDiffKind =
  | 'file'
  | 'config'
  | 'crontab'
  | 'systemd_unit'
  | 'compose'
  | 'manifest'
  | 'script'
  | 'sql'
  | 'redis'
  | 'schedule'
  | 'module'

export interface ChangeDiffItem {
  kind: ChangeDiffKind
  target: string
  operation: 'create' | 'update' | 'delete' | 'replace' | 'execute' | 'unchanged'
  beforeHash?: string
  afterHash?: string
  /** 拟执行脚本/SQL/文件内容预览（已脱敏，完整预演 ≤ 8 KiB / 摘要 ≤ 4 KiB）。 */
  contentPreview?: string
  /** 统一差异文本（已脱敏，完整预演 ≤ 8 KiB / 摘要 ≤ 4 KiB）。 */
  unifiedDiff?: string
  truncated: boolean
  /** 含远端采集内容时恒为 true，防提示注入。 */
  untrusted: true
}

export interface ChangePackageDelta {
  manager: 'apt' | 'dnf' | 'yum' | 'pip' | 'npm' | 'docker_image' | 'model' | 'binary' | 'other'
  name: string
  action: 'install' | 'upgrade' | 'downgrade' | 'remove' | 'keep'
  currentVersion?: string | null
  targetVersion?: string | null
}

export interface ChangeAffectedService {
  name: string
  kind: 'systemd' | 'container' | 'k8s_deployment' | 'database' | 'proxy' | 'llm' | 'scheduler'
  currentState?: string
  expectedImpact: 'none' | 'reload' | 'restart' | 'recreate' | 'stop' | 'scale' | 'config_change'
  mayInterruptTraffic: boolean
}

export interface ChangeIdempotencyCheck {
  checked: boolean
  alreadySatisfied: boolean
  /** 仅 exact 且有真实只读 evidenceRef 才允许 alreadySatisfied=true。 */
  confidence: 'exact' | 'estimated' | 'not_applicable'
  reason: string
  /** 现状基线指纹（用于审批后锁内 TOCTOU 复核）。 */
  observedDigest?: string
  /** 期望状态指纹。 */
  expectedDigest?: string
  evidenceRef?: string
}

export type ChangeConflictCode =
  | 'name_conflict'
  | 'port_conflict'
  | 'file_conflict'
  | 'revision_mismatch'
  | 'lock_busy'
  | 'precondition_failed'
  | 'resource_drift'
  | 'policy_denied'

export interface ChangeConflict {
  code: ChangeConflictCode
  severity: ChangeConflictSeverity
  target?: string
  message: string
  suggestion: string
}

export interface ChangeVerificationPlan {
  mode: 'automated' | 'manual' | 'none'
  checks: string[]
  timeoutSec?: number
}

export interface ChangeRollbackPlan {
  supported: boolean
  automatic: boolean
  backupWillBeCreated: boolean
  summary: string
  manualSteps?: string[]
}

/** 统一只读预演完整响应（总序列化字节 ≤ 32 KiB）。 */
export interface ChangePreview {
  version: 1
  previewId: string
  /** 两阶段工具恒等于 domainPlanHash；单阶段工具恒等于 previewHash（64 位小写 hex）。 */
  planHash: string
  /** 135 规范化双绑定哈希（含目标完整修订、规范参数、现状基线与期望态摘要，64 位小写 hex）。 */
  previewHash: string
  /** 若复用了既有两阶段计划（如 ops_deploy_plan/ops_llm_plan/ops_file_diff），记录其 planId。 */
  domainPlanId?: string
  source: ChangePreviewSource
  tool: string
  operationKind: 'edit' | 'execute' | 'delete'
  dryRun: true
  sideEffectFree: true
  status: ChangePreviewStatus
  createdAt: number
  expiresAt: number
  target: ChangeTargetRef
  /** 自然语言意图摘要（≤ 200 字，供 144 权限卡片直接消费）。 */
  intentSummary: string
  changes: string[]
  diffs: ChangeDiffItem[]
  packageChanges: ChangePackageDelta[]
  affectedServices: ChangeAffectedService[]
  idempotency: ChangeIdempotencyCheck
  conflicts: ChangeConflict[]
  verification: ChangeVerificationPlan
  rollback: ChangeRollbackPlan
  warnings: string[]
  /** 独立只读预演恒为 preview:<uuid>。 */
  evidenceRef: string
  truncated: boolean
  untrusted: true
}

/**
 * 135 与 144 唯一冻结共享审批预演摘要（总序列化字节 ≤ 16 KiB）。
 * 由 AiApprovalRequest、AgentTaskApprovalRequest、AgentApprovalInput 统一引用，
 * 并由独立纯组件 ChangePreviewBlock.tsx 渲染。
 */
export interface ChangePreviewSummary {
  previewId: string
  /** 审批主绑定哈希：两阶段工具 === domainPlanHash；单阶段工具 === previewHash。 */
  planHash: string
  /** 含基线摘要的完整双绑定哈希（两阶段工具用于双绑定校核；单阶段工具等于 planHash）。 */
  previewHash?: string
  source?: ChangePreviewSource
  tool: string
  status: 'ready'
  intentSummary: string
  target: ChangeTargetRef
  changes: string[]
  diffs: ChangeDiffItem[]
  packageChanges: ChangePackageDelta[]
  affectedServices: ChangeAffectedService[]
  /** 冲突提示列表（统一类型 ChangeConflict[]，覆盖 'blocking' | 'warning'；进入审批时 status==='ready' 仅含非阻断 warning）。 */
  conflicts?: ChangeConflict[]
  warnings: string[]
  verification: ChangeVerificationPlan
  rollback: ChangeRollbackPlan
  evidenceRef: string
  expiresAt: number
}

/** 写工具命中现状已满足时的统一免变更回执。 */
export interface ChangeNoopReceipt {
  status: 'unchanged'
  alreadySatisfied: true
  noop: true
  ok: true
  verified: true
  tool: string
  connectionId?: string
  target?: string
  evidenceRef: string
  planHash: string
  previewHash: string
  message: string
  idempotency: ChangeIdempotencyCheck
}
