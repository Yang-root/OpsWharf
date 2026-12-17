import type { Environment, InspectionType } from './api'

export const METRICS = {
  disk: { type: 'ssh', template: 'ssh-host-metrics', label: '磁盘使用率 %', threshold: 85 },
  memory: { type: 'ssh', template: 'ssh-host-metrics', label: '内存使用率 %', threshold: 90 },
  load: { type: 'ssh', template: 'ssh-host-metrics', label: '每核 1 分钟负载', threshold: 1 },
  containers: { type: 'ssh', template: 'ssh-docker-health', label: '异常容器数', threshold: 1 },
  connections: { type: 'mysql', template: 'mysql-status', label: 'MySQL 已连接线程', threshold: 100 },
  threads: { type: 'mysql', template: 'mysql-status', label: 'MySQL 运行线程', threshold: 30 },
  longest: { type: 'mysql', template: 'mysql-activity', label: '最长活动会话 秒', threshold: 60 },
  sessions: { type: 'postgres', template: 'postgres-activity', label: 'PG 非空闲会话（前 50）', threshold: 40 },
  tables: { type: 'postgres', template: 'postgres-database-size', label: 'PG 用户表数', threshold: 1000 },
  redis: { type: 'redis', template: 'redis-memory', label: 'Redis 内存 MiB', threshold: 1024 },
  fragmentation: { type: 'redis', template: 'redis-memory', label: 'Redis 内存碎片率', threshold: 1.5 },
  replicas: { type: 'redis', template: 'redis-replication', label: 'Redis 已连接副本数', threshold: 1 }
} as const satisfies Record<string, { type: InspectionType; template: string; label: string; threshold: number }>
export type Metric = keyof typeof METRICS

export interface InsightRule {
  metric: Metric
  operator: 'gte' | 'lt'
  threshold: number
  basis: string
  exceptions: string[]
}
export interface ChecklistInput {
  previousId?: string
  name: string
  env: Environment
  rules: InsightRule[]
}
export interface ReviewInput {
  id: string
  reviewer: string
  approve: boolean
  comment: string
}
export interface Checklist extends ChecklistInput {
  id: string
  series: string
  version: number
  createdAt: string
  review?: ReviewInput & { at: string }
}
export interface Resource {
  connectionId: string
  kind: 'host' | 'service' | 'database' | 'container'
  name: string
}
export interface DependencyInput {
  previousId?: string
  source: Resource
  target: Resource
  basis: string
}
export interface Dependency extends DependencyInput {
  revisions?: [string, string]
  id: string
  env: Environment
  at: string
  removedAt?: string
}
export interface InsightContext {
  facts: string[]
  candidates: { cause: string; support: string; counter: string; next: string }[]
  gaps: string[]
  references: string[]
}
export type CheckStatus = 'normal' | 'abnormal' | 'failed' | 'unknown' | 'skipped'
export interface CheckObservation {
  status: CheckStatus
  at: string
  value: number | null
}
export interface CheckResult extends CheckObservation {
  metric: Metric
  detail: string
  previous?: CheckObservation
}
export interface CheckReport {
  checklistId: string
  at: string
  targets: {
    connectionId: string
    name: string
    env: Environment
    results: CheckResult[]
    context: InsightContext
  }[]
}
export interface LogInput {
  source: 'paste' | 'journal'
  connectionId?: string
  unit: string
  text?: string
  end?: string
  minutes: number
}
export interface LogPattern {
  pattern: string
  error: boolean
  current: number
  previous: number
  first: string
  last: string
  instances: string[]
  sample: string
  line: number
}
export interface LogReport {
  source: string
  unit: string
  at: string
  start: string
  middle: string
  end: string
  current: number
  previous: number
  skippedLines: number
  outside: number
  truncated: boolean
  patterns: LogPattern[]
  context: InsightContext
}
export interface InsightState {
  checklists: Checklist[]
  links: Dependency[]
  reports: CheckReport[]
}
export interface RelationGroup {
  key: string
  env: string
  from: string
  to: string
  entries: {
    id: string
    source: 'reference' | 'topology'
    description: string
    reviewedAt?: string
    revision?: string
    issue: string
    agentEligible: boolean
  }[]
}
export interface InsightsApi {
  relations(connectionId?: string): Promise<RelationGroup[]>
  state(): Promise<InsightState>
  draft(input: ChecklistInput): Promise<Checklist>
  review(input: ReviewInput): Promise<Checklist>
  run(input: { id: string; connectionIds: string[] }): Promise<CheckReport>
  logs(input: LogInput): Promise<LogReport>
  link(input: DependencyInput): Promise<Dependency>
  unlink(id: string): Promise<void>
}
export type InsightReply<T> = { ok: true; data: T } | { ok: false; error: string }
