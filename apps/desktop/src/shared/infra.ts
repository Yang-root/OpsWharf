import type { Environment } from './api'

export interface InfraProfile {
  id: string
  env: Environment
  type: 'k8s' | 's3'
  endpoint: string
  scope: string
  writable: boolean
  context?: string
}

export const infraKinds = {
  pods: 'Pod',
  deployments: 'Deployment',
  statefulsets: 'StatefulSet',
  daemonsets: 'DaemonSet',
  jobs: 'Job',
  services: 'Service',
  ingresses: 'Ingress',
  persistentvolumeclaims: '存储卷声明',
  events: '事件',
  logs: 'Pod 日志',
  objects: '对象',
  versions: '版本',
  governance: '桶治理',
  metadata: '元数据'
} as const

export type InfraKind = keyof typeof infraKinds
export interface InfraRead {
  profileId: string
  kind: InfraKind
  filter?: string
  version?: string
  previous?: boolean
  cursor?: string
}
export interface InfraRow {
  name: string
  state: string
  detail: string
  time?: string
  warning?: boolean
  containers?: { name: string; image: string }[]
  replicas?: number
  version?: string
  etag?: string
  uid?: string
}
export interface InfraSnapshot {
  rows: InfraRow[]
  note: string
  at: string
  cursor?: string
}

export type InfraAction = { profileId: string; name: string } & (
  | { action: 'scale'; replicas: number; uid: string }
  | { action: 'image'; container: string; image: string; uid: string }
  | { action: 'revert'; jobId: string }
  | { action: 'upload' }
  | { action: 'download'; version?: string; etag: string }
  | { action: 'deleteVersion'; version: string; etag: string }
)
export type InfraChange = { uid: string; container?: string; before: string; after: string }
export interface InfraJob {
  id: string
  profileId: string
  target: string
  name: string
  action: InfraAction['action']
  startedAt: string
  endedAt?: string
  state: 'pending' | 'running' | 'verified' | 'failed' | 'unknown' | 'cancelled'
  detail: string
  progress?: number
  change?: InfraChange
}
export interface InfraApi {
  kube(input: KubeRequest): Promise<KubeResult>
  profiles(): Promise<InfraProfile[]>
  read(input: InfraRead): Promise<InfraSnapshot>
  act(input: InfraAction): Promise<InfraJob>
  jobs(): Promise<InfraJob[]>
}

export type KubeAction = 'import' | 'clusterPlan' | 'create' | 'workloadPlan' | 'apply' | 'rollback' | 'status' | 'events' | 'logs'
export interface KubeRequest {
  action: KubeAction
  connectionId: string
  revision: string
  namespace?: string
  k3s?: boolean
  writable?: boolean
  manifest?: string
  planId?: string
  planHash?: string
  runId?: string
  kind?: string
  pod?: string
}
export interface KubeResult {
  status: 'planned' | 'succeeded' | 'manual_takeover'
  summary: string
  planId?: string
  planHash?: string
  expiresAt?: number
  runId?: string
  rows?: InfraRow[]
}
