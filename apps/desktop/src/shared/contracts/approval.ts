import type { Environment } from './connections'

/** 144 四级风险；向后兼容既有 low / medium / high。 */
export type AiApprovalRisk = 'low' | 'medium' | 'high' | 'critical'

/** 风险排序权重（仅用于单调取高裁决）。 */
export const APPROVAL_RISK_RANK: Readonly<Record<AiApprovalRisk, number>> = {
  low: 1,
  medium: 2,
  high: 3,
  critical: 4
}

/** 全仓唯一高/极高风险判定函数（M144-6），禁止散落 risk === 'high'。 */
export function isHighOrCriticalRisk(risk: AiApprovalRisk): boolean {
  return risk === 'high' || risk === 'critical'
}

/** 取更高风险等级（确定性单调取高）。 */
export function maxApprovalRisk(a: AiApprovalRisk, b: AiApprovalRisk): AiApprovalRisk {
  return APPROVAL_RISK_RANK[a] >= APPROVAL_RISK_RANK[b] ? a : b
}

export const APPROVAL_RISK_LABELS: Readonly<Record<AiApprovalRisk, string>> = {
  low: '低风险',
  medium: '中风险',
  high: '高风险',
  critical: '极高风险'
}

/** 操作类别：决定卡片图标、语义色调与「本次对话允许」的类别绑定。 */
export type ApprovalOperationCategory =
  | 'terminal_script'
  | 'file_write'
  | 'package_install'
  | 'service_action'
  | 'database_write'
  | 'k8s_deploy'
  | 'storage_cleanup'
  | 'system_config'
  | 'generic_write'

export const APPROVAL_CATEGORY_LABELS: Readonly<Record<ApprovalOperationCategory, string>> = {
  terminal_script: 'SSH 脚本 / 手册',
  file_write: '文件 / 配置变更',
  package_install: '安装 / 维护',
  service_action: '服务操作',
  database_write: '数据库写入',
  k8s_deploy: '容器 / K8s / 发布',
  storage_cleanup: '存储清理',
  system_config: '系统 / 模块配置',
  generic_write: '受控变更'
}

/** 审计 6 级授权/拦截结果。 */
export type AiApprovalGrantLevel =
  | 'once'
  | 'session'
  | 'denied'
  | 'timeout'
  | 'revise'
  | 'hard_blocked'

export const APPROVAL_GRANT_LEVEL_LABELS: Readonly<Record<AiApprovalGrantLevel, string>> = {
  once: '允许(一次)',
  session: '允许(本次对话)',
  denied: '拒绝',
  timeout: '超时拒绝',
  revise: '退回修改',
  hard_blocked: '硬拦截'
}

/** 可逆性分级；irreversible 严禁创建或命中「本次对话允许」。 */
export type ChangeReversibility = 'auto' | 'manual' | 'irreversible'

/** 静态规则命中项（确定性策略引擎产出）。 */
export interface RiskRuleMatch {
  ruleId: string
  label: string
  risk: AiApprovalRisk
  reason: string
  hardBlock?: boolean
}

/** 双轨风险评估载荷（已脱敏，供卡片展示与审计落盘）。 */
export interface ApprovalRiskAssessment {
  staticRisk: AiApprovalRisk
  aiRisk: AiApprovalRisk
  /** 严格等于 max(staticRisk, aiRisk) */
  finalRisk: AiApprovalRisk
  /** 静态规则是否高于 AI 评估并触发强制抬升 */
  elevatedByStaticRule: boolean
  /** heuristic_fallback 必须诚实展示「确定性规则与预演风险评估」 */
  aiSource: 'model' | 'heuristic_fallback'
  intentSummary: string
  reasons: string[]
  impactScope: string
  precheckSummary?: string
  rollbackStrategy: string
  verifyStrategy: string
  saferAlternatives?: string[]
  reversibility: ChangeReversibility
  matchedRules: RiskRuleMatch[]
}

/** 目标上下文（脱敏展示，不含凭据）。 */
export interface ApprovalTargetContext {
  connectionId?: string
  connectionIds?: string[]
  connectionName?: string
  env?: Environment
  /** 完整目标修订（复用 fullConnectionRevision / deployTargetRevision） */
  fullTargetRevision?: string
  hostSummary?: string
  workdir?: string
  targetPath?: string
  execUser?: string
  timeoutSec?: number
}

/** 活跃「本次对话允许」授权只读视图（仅主进程内存态，绝不落盘）。 */
export interface SessionApprovalGrantView {
  grantId: string
  sessionId: string
  taskId: string
  connectionId: string
  connectionName: string
  env: Exclude<Environment, 'prod'>
  fullTargetRevision: string
  category: ApprovalOperationCategory
  categoryLabel: string
  maxRisk: 'low' | 'medium'
  taskPlanHash: string
  createdAt: number
  expiresAt: number
  hitCount: number
  maxHits: number
}

export interface RevokeApprovalGrantInput {
  grantId?: string
  all?: boolean
  reason?: string
}

export interface RevokeApprovalGrantResult {
  revoked: number
  grants: SessionApprovalGrantView[]
}

/** 卡片终态 / 自动放行 / 硬拦截 / 活跃授权推送事件（并入 AiEvent）。 */
export type AiApprovalCardEvent =
  | {
      type: 'approval_resolved'
      mode: 'agent'
      sessionId: string
      taskId?: string
      approvalId: string
      level: Exclude<AiApprovalGrantLevel, 'hard_blocked'>
      autoMatched?: boolean
      grantId?: string
      hitCount?: number
      maxHits?: number
      title: string
      toolName: string
      category: ApprovalOperationCategory
      finalRisk: AiApprovalRisk
      reviseFeedback?: string
      resolvedAt: number
    }
  | {
      type: 'approval_blocked'
      mode: 'agent'
      sessionId: string
      taskId?: string
      toolName: string
      category: ApprovalOperationCategory
      title: string
      ruleId: string
      reason: string
      saferAlternatives?: string[]
      blockedAt: number
    }
  | {
      type: 'approval_grants'
      mode: 'agent'
      sessionId: string
      grants: SessionApprovalGrantView[]
    }

/** 持久化至前端聊天历史的最小脱敏终态审批回执（不含 pending、脚本、diff 或反馈原文）。 */
export interface PersistedApprovalReceipt {
  approvalId: string
  title: string
  toolName?: string
  category?: ApprovalOperationCategory
  finalRisk: AiApprovalRisk
  level: AiApprovalGrantLevel
  autoMatched?: boolean
  ruleId?: string
  resolvedAt: number
}
