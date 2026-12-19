export interface MonitorAlert {
  fingerprint: string
  startsAt: number
  instance: string
  env: string
  title: string
  severity: 'warning' | 'critical' | 'info'
  observation: 'active' | 'suppressed' | 'unprocessed'
}
export interface Incident extends Omit<MonitorAlert, 'observation'> {
  id: string
  version: number
  source: 'local' | 'external'
  observation: MonitorAlert['observation'] | 'missing' | 'threshold'
  lastAt: number
  status: 'open' | 'claimed' | 'closed'
  owner: string
  connectionId: string
  resource: string
  evidence: string[]
  timeline: string[]
}
export interface CheckInput {
  incidentId: string
  connectionId: string
  version: number
}
export interface TopologyFields {
  name: string
  connectionId: string
  project: string
  service?: string
  applicationId?: string
  databaseId?: string
  redisId?: string
  allowAgent: boolean
}
export interface TopologyRoute extends TopologyFields {
  reviewedAt?: string
  id: string
  revision: string
  valid: boolean
  issue: string
}
export interface TopologyState {
  token: string
  connections: { id: string; name: string; env: string; type: string }[]
  applications: { id: string; name: string; env: string; connectionId: string; project: string }[]
  routes: TopologyRoute[]
}
export type TopologyEdit = { action:'remove'; token:string; id:string }
  | ({ action:'upsert'; token:string; id?:string } & TopologyFields)
export type TopologyReference = Pick<TopologyRoute,'id'|'revision'|'name'|'databaseId'|'redisId'>
export interface InvestigationInput extends CheckInput {
  topologyId?: string
  topologyRevision?: string
  symptom?: 'auto' | 'slow' | 'unavailable'
  databaseId?: string
  redisId?: string
}
export type ProbeKind = 'host' | 'systemLog' | 'docker' | 'containerLog' | 'capacity' |
  'activity' | 'locks' | 'redisMemory' | 'redisClients'
export interface InvestigationHostCheck {
  steps: Pick<import('./api').DiagnosisStep, 'title' | 'status' | 'summary' | 'error'>[]
  findings: Pick<import('./api').DiagnosisFinding, 'severity' | 'title'>[]
}
export type InvestigationLogAnalysis = Pick<import('./insights').LogReport,
  'start' | 'middle' | 'end' | 'current' | 'previous' | 'outside' | 'skippedLines' | 'truncated' | 'context'>
export interface InvestigationStep {
  kind: ProbeKind
  connectionId: string
  at: number
  reason: string
  status: 'ok' | 'signal' | 'missing'
  summary: string
  /** 仅容器日志步骤：压缩后的两窗口统计与固定规则解释 */
  logAnalysis?: InvestigationLogAnalysis
}
export interface InvestigationReport {
  topology?: TopologyReference
  startedAt: number
  finishedAt: number
  stop: 'complete' | 'budget' | 'timeout'
  steps: InvestigationStep[]
  hypotheses: string[]
  gaps: string[]
  next: string[]
  /** 需要读取系统日志时执行的固定主机排查，仅保存压缩步骤与发现 */
  hostCheck?: InvestigationHostCheck
}
export type IncidentMetric = 'memoryPercent' | 'diskPercent' | 'loadPerCpu' | 'connectionPercent'
export interface IncidentAnalysis {
  incidentId: string
  generatedAt: number
  facts: string[]
  hypotheses: { cause: string; basis: string; verify: string }[]
  gaps: string[]
  references: string[]
}
export interface CheckResult {
  metrics?: Partial<Record<IncidentMetric,number>>
  at: number
  status: 'ok' | 'warning' | 'critical' | 'partial' | 'failed'
  summary: string
  advice: string
}
export interface IncidentDetail extends Incident {
  plan: { label: string; blocked: string; retryAt: number }
  lastCheck?: CheckResult
  sourceCurrent: boolean
  connections: { id: string; name: string; env: string; type: string }[]
  lastInvestigation?: InvestigationReport
  related: string[]
}
export interface MonitorState {
  version: number
  address: string
  enabled: boolean
  hasToken: boolean
  lastSuccess: number
  error: string
  since: number
  gap: boolean
  localError: string
}
export type MonitorConfig = { version: number; clear: true } | {
  version: number; address: string; enabled: boolean; tokenAction: 'keep' | 'replace' | 'delete'; token?: string
}
export interface IncidentQuery {
  source?: Incident['source']
  status?: Incident['status']
  unmapped?: boolean
  page?: number
}
export interface IncidentUpdate {
  id: string
  version: number
  action: 'claim' | 'note' | 'close' | 'bind' | 'unbind'
  value: string
}
export type IncidentResult<T> = Promise<{ ok: true; data: T } | { ok: false; error: string }>
export interface PolicyOptions {
  connectionId: string
  local: boolean
  external: boolean
  minimum: 'warning' | 'critical'
  hourly: number
  notify: boolean
}
export type PolicyInput = (PolicyOptions & { version: number; binding: string })
  | { version: number; connectionId: string; remove: true }
export interface PolicyState {
  version: number
  externalAvailable: boolean
  targets: { id: string; name: string; type: string; env: string; binding: string }[]
  policies: (PolicyOptions & { valid: boolean; used: number; last: string })[]
}
export interface IncidentCaseInput extends CheckInput {
  action: 'view' | 'link' | 'unlink' | 'retry'
  faultId?: string
}
export interface CaseFault {
  id: string
  container: string
  createdAt: string
  status: import('./api').FaultEventStatus
}
export interface IncidentCase {
  version: number
  candidates: CaseFault[]
  linked: CaseFault | null
  unavailable: boolean
  verified: boolean
  attempts: number
  verification: import('./api').FaultVerificationResult | null
  terminal: boolean
  draft: { id: string; status: import('./api').PostmortemDraftStatus } | null
}
export interface ServiceHealthInput extends CheckInput {
  topologyId:string
  topologyRevision:string
}
export interface ImpactReport {
  generatedAt:number
  source:'ssh'|'mysql'|'postgres'|'redis'
  items:{
    id:string
    revision:string
    name:string
    priority:1|2|3
    reason:string
    next:string
    retryAt:number
    health?:{at:number; status:'abnormal'|'clear'|'missing'|'timeout'|'empty'|'stale'; total?:number; unhealthy?:number}
  }[]
}
export interface IncidentsApi {
  trace(input: import('./alert-trace').TraceRequest): IncidentResult<import('./alert-trace').AlertTrace>
  impact(input:CheckInput): IncidentResult<ImpactReport>
  health(input:ServiceHealthInput): IncidentResult<ImpactReport>
  topology(): IncidentResult<TopologyState>
  saveTopology(input: TopologyEdit): IncidentResult<TopologyState>
  investigate(input: InvestigationInput): IncidentResult<InvestigationReport>
  case(input: IncidentCaseInput): IncidentResult<IncidentCase>
  analyze(input: CheckInput): IncidentResult<IncidentAnalysis>
  policies(): IncidentResult<PolicyState>
  policy(input: PolicyInput): IncidentResult<PolicyState>
  diagnose(input: CheckInput): IncidentResult<CheckResult>
  state(): IncidentResult<MonitorState>
  configure(input: MonitorConfig): IncidentResult<MonitorState>
  sync(version: number): IncidentResult<{ at: number; added: number; updated: number; unmapped: number }>
  list(query: IncidentQuery): IncidentResult<{ items: Incident[]; total: number }>
  detail(id: string): IncidentResult<IncidentDetail>
  update(input: IncidentUpdate): IncidentResult<IncidentDetail>
}
