export type MaintenanceKind =
  | 'restore' | 'failover' | 'provision' | 'verify'
  | 'certificates' | 'ca' | 'drift' | 'connectivity'
  | 'capacity' | 'database' | 'accounts' | 'patches'

export type MaintenanceRequest =
  | { kind: 'restore' | 'failover' | 'certificates' | 'ca' | 'capacity' | 'accounts' | 'patches' }
  | { kind: 'database' | 'connectivity'; connectionId: string; updatedAt: string }
  | { kind: 'drift'; exceptions: string[] }
  | { kind: 'provision'; days: number }

export interface MaintenanceLease {
  id: string
  name: string
  revision: number
  createdAt: string
  expiresAt: string
  protected: boolean
  sha256: string
}

export interface MaintenanceLeaseRequest {
  id: string
  revision: number
  action: 'verify' | 'reveal' | 'protect' | 'unprotect' | 'renew' | 'reclaim'
}

export type FindingState = 'pass' | 'review' | 'failed' | 'unknown' | 'info'

export interface Finding {
  state: FindingState
  label: string
  detail: string
}

export interface MaintenanceReport {
  id: string
  kind: MaintenanceKind
  target: string
  startedAt: string
  durationMs: number
  findings: Finding[]
  series?: string
  metrics?: Record<string, number>
}

export interface MaintenanceState {
  reports: MaintenanceReport[]
  leases: MaintenanceLease[]
}

export type MaintenanceResult<T> = { ok: true; data: T } | { ok: false; error: string }

export interface MaintenanceApi {
  state(): Promise<MaintenanceResult<MaintenanceState>>
  run(request: MaintenanceRequest): Promise<MaintenanceResult<MaintenanceReport | null>>
  lease(request: MaintenanceLeaseRequest): Promise<MaintenanceResult<MaintenanceState>>
  export(id: string): Promise<MaintenanceResult<boolean>>
}
