import type { Environment } from './connections'
import type { FaultEventStatus, FaultSeverity } from './faults'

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
