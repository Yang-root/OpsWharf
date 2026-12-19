import type { ConnectionType } from './connections'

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
