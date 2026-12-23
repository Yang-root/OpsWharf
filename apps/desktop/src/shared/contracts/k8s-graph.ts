import type { Environment } from './connections'
import type { InfraRow } from '../infra'

export interface K8sClusterTarget {
  id: string
  name: string
  env: Environment
  source: 'infra' | 'ssh' | 'kubeconfig'
  connectionId?: string
  revision?: string
  namespace: string
  readOnly: boolean
  region?: string
}
export interface GraphEvent {
  name: string
  reason: string
  time: string
  nodeId?: string
}
export interface K8sGraphNode {
  id: string
  clusterId: string
  name: string
  label: string
  kind: 'cp' | 'worker'
  roleKnown: boolean
  status: 'ready' | 'warn' | 'bad'
  ready: 'Ready' | 'NotReady' | 'Unknown'
  conditions: string[]
  load: number | null
  cpu: number | null
  mem: number | null
  capacityCpu: string
  capacityMem: string
  ip: string
  zone: string
  kubelet: string
  os: string
  heartbeat: string
  podCount: number | null
  podCapacity: number | null
  pods: { name: string; state: string; ready: boolean; owner: string }[]
  alert?: { level: 'Warning' | 'Critical'; message: string; meta: string }
}
export interface K8sGraphCluster extends K8sClusterTarget {
  observedAt: number
  status: 'online' | 'degraded' | 'offline'
  issues: string[]
  envLabel: string
  region: string
  version: string
  healthy: boolean
  radius: number
  cpu: number | null
  mem: number | null
  metricsAvailable: boolean
  podsReady: number | null
  podsTotal: number | null
  nodesReady: number
  nodesTotal: number
  controlPlane: number
  workers: number
  servers: K8sGraphNode[]
  events: GraphEvent[]
  deployments: InfraRow[]
  services: string[]
}
export interface K8sGraphSnapshot {
  clusters: K8sGraphCluster[]
  syncedAt: number
  partial: boolean
  errors: string[]
}
export interface GraphImport {
  ticket: string
  context: string
  namespace: string
  env: Environment
  writable: boolean
  region?: string
}
export interface GraphApi {
  snapshot(): Promise<K8sGraphSnapshot>
  refresh(): Promise<K8sGraphSnapshot>
  choose(local: boolean): Promise<{ ticket: string; contexts: string[] } | null>
  add(input: GraphImport): Promise<boolean>
  remove(clusterId: string): Promise<boolean>
}
