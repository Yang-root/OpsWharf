import type { Environment } from './connections'

export interface ProjectSpec {
  method: 'compose' | 'k8s'
  targetId: string
  env: Environment
  revision: string
  connectionId?: string
  name: string
  targetName: string
  namespace?: string
}
export interface ProjectRequest {
  targetId: string
  env: Environment
  revision: string
  version: string
  ticketId?: string
  deployment?: string
  container?: string
  uid?: string
}
export type Phase = 'precheck' | 'approval' | 'deploy' | 'health' | 'observe' | 'recovery'
export type ProjectStep = {
  id: Phase
  label: string
  dependsOn: Phase[]
  status: 'pending' | 'running' | 'passed' | 'failed' | 'skipped'
  evidence: string
  at?: number
}
export interface ProjectPlan {
  planId: string
  planHash: string
  expiresAt: number
  spec: ProjectSpec
  request: ProjectRequest
  artifacts: string[]
  steps: ProjectStep[]
  windowSec: number
  previous?: { version:string; releaseId?:string; contentHash?:string }
  autoRollback: boolean
  rollbackOf?: string
}
export interface ProjectReceipt {
  releaseId?: string
  deployId?: string
  generation?: number
  samples?: number
  errorRate?: number | null
  logHits?: number
}
export interface ProjectReport extends ProjectPlan, ProjectReceipt {
  origin: 'agent' | 'ui'
  recheck?: { ok:boolean; summary:string; at:number }
  runId: string
  approvalId: string
  startedAt: number
  finishedAt?: number
  status: 'running' | 'rejected' | 'succeeded' | 'rolled_back' | 'manual_takeover' | 'blocked'
  summary: string
  recovery?: ProjectReceipt
}
export interface ProjectApi {
  containers(spec:ProjectSpec): Promise<{deployment:string;uid:string;container:string;image:string}[]>
  targets(): Promise<ProjectSpec[]>
  plan(input: ProjectRequest): Promise<ProjectPlan>
  execute(input:{planId:string;planHash:string;confirmedName?:string}): Promise<ProjectReport>
  rollback(runId:string): Promise<ProjectPlan>
  history(): Promise<ProjectReport[]>
  verify(runId:string): Promise<ProjectReport>
  ticket(input: ProjectRequest,reason:string): Promise<string>
}
