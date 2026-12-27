import type { Environment } from './connections'
import type { AgentTaskScope, AiApprovalOption, AiApprovalRisk, AiExpertRole } from './ai'
import type {
  AiApprovalGrantLevel,
  ApprovalOperationCategory,
  ApprovalRiskAssessment,
  ApprovalTargetContext
} from './approval'
import type { ChangePreviewSummary } from './change-preview'

/** 任务生命周期状态；succeeded/cancelled/manual_takeover 为终态，failed 可经重试恢复。 */
export type AgentTaskStatus =
  | 'queued'
  | 'planning'
  | 'running'
  | 'awaiting_approval'
  | 'paused'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'manual_takeover'

/** 步骤状态；done/skipped/cancelled 为终态。 */
export type AgentStepStatus =
  | 'pending'
  | 'in_progress'
  | 'awaiting_approval'
  | 'blocked'
  | 'done'
  | 'failed'
  | 'skipped'
  | 'cancelled'

export type AgentStepRisk = 'read' | 'write' | 'high'

/** 任务驱动来源：internal 为本地 ReAct 运行时，acp 为现有 Agent 会话适配器。 */
export type AgentTaskDriver = 'internal' | 'acp'

export type AgentTaskMode = 'agent'

export interface AgentTaskBudget {
  maxSteps: number
  maxModelCalls: number
  maxToolCalls: number
  maxReplans: number
  stepTimeoutMs: number
  taskTimeoutMs: number
  usedModelCalls: number
  usedToolCalls: number
  usedReplans: number
}

export interface AgentPlanStep {
  id: string
  index: number
  title: string
  description: string
  status: AgentStepStatus
  dependsOn: string[]
  toolHints: string[]
  expectedOutcome: string
  risk: AgentStepRisk
  approvalRequired: boolean
  attempts: number
  maxAttempts: number
  startedAt?: number
  finishedAt?: number
  summary?: string
  error?: string
  evidenceRefs: string[]
  artifactRefs: string[]
}

export interface AgentPlanDiff {
  added: string[]
  removed: string[]
  changed: string[]
}

export interface AgentTaskPlan {
  id: string
  taskId: string
  version: number
  title: string
  goal: string
  mode: AgentTaskMode
  assumptions: string[]
  constraints: string[]
  steps: AgentPlanStep[]
  planHash: string
  reason?: string
  createdAt: number
  updatedAt: number
}

export interface AgentTaskResult {
  summary: string
  unresolved: string[]
  evidenceRefs: string[]
  artifactRefs: string[]
}

export interface AgentTask {
  backgroundAt?: number
  resumedFrom?: string
  verifyOnly?: boolean
  id: string
  title: string
  goal: string
  mode: AgentTaskMode
  driver: AgentTaskDriver
  status: AgentTaskStatus
  scope?: AgentTaskScope
  learningRefs?:string[]
  planVersion: number
  budget: AgentTaskBudget
  modelRef: { providerId: string; modelId: string } | null
  role: AiExpertRole
  createdAt: number
  startedAt?: number
  finishedAt?: number
  result?: AgentTaskResult
}

export interface AgentTaskSummary {
  backgroundAt?: number
  resumedFrom?: string
  id: string
  title: string
  goal: string
  mode: AgentTaskMode
  driver: AgentTaskDriver
  status: AgentTaskStatus
  planVersion: number
  createdAt: number
  startedAt?: number
  finishedAt?: number
  stepCount: number
  doneCount: number
  currentStepTitle?: string
}

export interface AgentTaskApprovalRequest {
  id: string
  taskId: string
  stepId: string
  planId: string
  planHash: string
  previewPlanHash?: string
  actionHash?: string
  title: string
  kind: string
  detail?: string
  risk: AiApprovalRisk
  env?: Environment
  requiresProdConfirm?: boolean
  /** 135 / 144 冻结共享结构化变更预演摘要（可选，向后兼容） */
  preview?: ChangePreviewSummary
  toolName?: string
  category?: ApprovalOperationCategory
  target?: ApprovalTargetContext
  assessment?: ApprovalRiskAssessment
  /** 内部 ReAct 运行时一期恒为 false */
  sessionGrantEligible?: boolean
  sessionGrantScopeLabel?: string
  options: AiApprovalOption[]
  createdAt: number
  expiresAt: number
}

export interface AgentTaskDetail {
  task: AgentTask
  plan: AgentTaskPlan | null
  approval?: AgentTaskApprovalRequest | null
}

export interface AgentTaskEventPayloads {
  background: { at: number }
  plan_updated: {
    version: number
    planHash: string
    stepCount: number
    reason?: string
    diff?: AgentPlanDiff
  }
  step_updated: {
    stepId: string
    status: AgentStepStatus
    title?: string
    summary?: string
    error?: string
    attempts?: number
  }
  thought_summary: { text: string }
  tool_call: { toolCallId?: string; tool: string; title?: string; argsSummary?: string }
  tool_result: {
    draftHash?: string
    targetIndex?: number
    attemptId?: string
    attempt?: number
    checkKey?: string
    approvalId?: string
    planVersion?: number
    toolCallId?: string
    tool: string
    moduleAction?: string
    write?: boolean
    ok: boolean
    durationMs: number
    summary?: string
    error?: string
    evidenceRef?: string
    /** 写工具在进入审批前被确定性阻断的类别；仅 !ok 时允许豁免缺审批号报错 */
    preApprovalBlocked?: 'conflict' | 'policy_denied' | 'hard_blocked'
  }
  approval: {
    approvalId: string
    actionHash?: string
    revise?: boolean
    reviseFeedback?: string
    stepId: string
    title: string
    risk: AiApprovalRisk
    staticRisk?: AiApprovalRisk
    aiRisk?: AiApprovalRisk
    finalRisk?: AiApprovalRisk
    grantLevel?: AiApprovalGrantLevel
    grantId?: string
    hardBlockRuleId?: string
    env?: Environment
    requiresProdConfirm?: boolean
    detail?: string
    planHash?: string
    previewHash?: string
    status: 'requested' | 'allowed' | 'denied' | 'expired' | 'revised' | 'hard_blocked'
  }
  artifact: { artifactRef: string }
  finished: { status: AgentTaskStatus; summary?: string; error?: string }
  error: { message: string }
}

export type AgentTaskEventType = keyof AgentTaskEventPayloads

export type AgentTaskEvent = {
  [K in AgentTaskEventType]: {
    id: string
    taskId: string
    stepId?: string
    seq: number
    type: K
    payload: AgentTaskEventPayloads[K]
    createdAt: number
  }
}[AgentTaskEventType]

/** 追加事件草稿：id/seq/createdAt 由仓储生成。 */
export type AgentTaskEventDraft = {
  [K in AgentTaskEventType]: {
    type: K
    stepId?: string
    payload: AgentTaskEventPayloads[K]
  }
}[AgentTaskEventType]

export interface AgentTaskListInput {
  limit?: number
}

export interface AgentTaskQueryInput {
  taskId: string
}

export interface AgentTaskEventsInput {
  taskId: string
  afterSeq?: number
  limit?: number
}

export interface AgentTaskCancelInput {
  taskId: string
}

export interface AgentTaskApproveInput {
  taskId: string
  approvalId: string
  /** null 表示拒绝；内部运行时一期不支持 allow_session */
  optionId: string | null
  confirmedProd?: boolean
  revise?: boolean
  reviseFeedback?: string
}

export interface AgentTaskRetryInput {
  taskId: string
  stepId: string
}

export interface AgentTaskTakeoverInput {
  taskId: string
  reason?: string
}

export interface AgentTaskEventPush {
  background?: boolean
  taskId: string
  event: AgentTaskEvent
}
