export type NodeEvent = 'started' | 'stopped' | 'desktop' | 'restarted' | 'exhausted' | 'resumed' |
  'gap' | 'success' | 'failed' | 'retry' | 'alertError' | 'drainTimeout' | 'startupError' | 'storageError'

export interface NodeHistory {
  heartbeat: string
  events: { at: string; kind: NodeEvent }[]
}

export interface WorkerStatus {
  independent?: NodeHistory & { enabled: boolean; supported: boolean; error?: string }
  recoveryError?: string
  loginStartup?: boolean
  enabled: boolean
  heartbeat: string
  gap?: { from: string; until: string; pending: string[]; recovered?: string[] }
  error?: string
}
