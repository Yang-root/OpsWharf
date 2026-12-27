import type { Environment } from './connections'
import type { AgentTaskStatus } from './agent-task'

export type LearningKind = 'knowledge' | 'runbook' | 'skill' | 'risk_rule'
export type LearningStatus = 'draft' | 'pending_review' | 'approved' | 'rejected' | 'withdrawn'
export type LearningFeedback = 'like' | 'verified' | 'incorrect' | 'invalid'
export type LearningAction = 'edit' | 'submit' | 'publish' | 'reject' | 'withdraw' | 'delete' | 'feedback' | 'evaluate'
export interface LearningChange {
  taskId:string
  revision:string
  action:LearningAction
  feedback?:LearningFeedback
  rating?:number
  kind?:LearningKind
  title?:string
  content?:string
  correction?:string
}
export interface TaskReflection {
  taskId:string
  createdAt:number
  status:AgentTaskStatus
  outcome:'succeeded'|'failed'|'partial'|'manual_takeover'
  targets:{id:string;updatedAt:string;env?:Environment}[]
  goalCategory:string
  summary:string
  steps:{seq:number;tool:string;label:string;ok:boolean;write:boolean}[]
  evidenceRefs:string[]
  failureReasons:string[]
  risks:string[]
  reusableSteps:string[]
  retries:number
  replans:number
  denied:number
  approvals:number
  rollback:boolean
  reused:string[]
  lookup:boolean
  firstPass:number
  totalSteps:number
}
export interface LearningEvaluation {
  id:string
  at:number
  passed:boolean
  checks:{name:string;passed:boolean;detail:string}[]
}
export interface LearningCandidate {
  id:string
  kind:LearningKind
  status:LearningStatus
  title:string
  content:string
  version:number
  confidence:number
  reviewedBy?:string
  reviewedAt?:number
  expiresAt?:number
  evaluation?:LearningEvaluation
  feedback?:LearningFeedback
  rating?:number
  correction?:string
  successes:number
  failures:number
}
export interface LearningEntry {
  reflection:TaskReflection
  candidate:LearningCandidate
  revision:string
  updatedAt:number
  audit:{at:number;action:string;version:number}[]
}
export interface LearningView extends LearningEntry {
  blockers:string[]
  active:boolean
  canRunbook:boolean
}
export interface LearningOverview {
  entries:LearningView[]
  /** 是否开启自动学习（任务结束后自动复盘、校验并按规则生效） */
  autoEnabled:boolean
  metrics:{
    total:number;success:number;steps:number;firstPass:number;retries:number;replans:number
    denied:number;approvals:number;takeovers:number;rollbacks:number;lookups:number;hits:number
    corrections:number;feedback:number;stepDelta:number|null
  }
}
