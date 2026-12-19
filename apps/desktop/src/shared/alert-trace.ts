export interface TraceRequest {
  notificationId: string
  action: 'view' | 'check' | 'link' | 'unlink'
  incidentId?: string
  version?: number
}
export interface TraceIncident {
  id: string
  source: 'local' | 'external'
  version: number
  label: string
  manual: boolean
}
export interface AlertTrace {
  id: string
  runId?: string
  canLink: boolean
  incident?: TraceIncident
  candidate?: TraceIncident
  faults: { id: string; label: string }[]
  facts: string[]
  evidence: string[]
  hypotheses: string[]
  receipts: string[]
  gaps: string[]
  next: string[]
  handover: string
}
