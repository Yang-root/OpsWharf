import type { Environment } from './connections'

/** OPS-09：日志与存储治理（只读扫描 + 受控清理）。 */
export type StorageRuleId = 'logs' | 'archives' | 'large-files'

export interface StorageRetentionRule {
  id: StorageRuleId
  label: string
  /** 固定 glob 模式，不接受用户自定义 */
  patterns: string[]
  olderThanDays: number
  minSizeBytes: number
  description: string
}

export interface StorageScanInput {
  connectionId: string
  /** 绝对路径扫描根目录，1–5 个 */
  roots: string[]
  /** find 最大深度，1–5，默认 3 */
  maxDepth?: number
  /** 修改时间小于该分钟数的文件按活跃排除，10–1440，默认 60 */
  activeMinutes?: number
  /** 增长统计窗口天数，1–30，默认 7 */
  growthDays?: number
  /** 日志保留天数，1–365，默认 7 */
  logRetentionDays?: number
  /** 历史制品保留天数，1–365，默认 30 */
  archiveRetentionDays?: number
  /** 大文件阈值（MB），1–102400，默认 512 */
  largeFileMb?: number
  /** 大文件保留天数，1–365，默认 7 */
  largeFileAgeDays?: number
}

export type StorageRootStatus = 'ok' | 'partial' | 'failed'

export interface StorageScanRoot {
  path: string
  status: StorageRootStatus
  /** 目录总量；du 不可用时按文件清单估算 */
  totalBytes: number | null
  fileCount: number
  symlinkCount: number
  /** 活跃窗口内修改、被排除的文件数 */
  activeCount: number
  /** 受保护路径、被排除的文件数 */
  protectedCount: number
  recentFileCount: number
  /** 近 growthDays 天修改文件的总大小（增长近似） */
  recentBytes: number
  truncated: boolean
  error?: string
}

export interface StorageScanSummary {
  totalBytes: number
  fileCount: number
  symlinkCount: number
  activeCount: number
  protectedCount: number
  candidateCount: number
  candidateBytes: number
  displayedCandidates: number
  hiddenCandidates: number
  recentFileCount: number
  recentBytes: number
  failedRoots: number
  truncated: boolean
}

export interface StorageCandidate {
  path: string
  root: string
  size: number
  modifiedAt: string
  ageDays: number
  ruleId: StorageRuleId
  ruleLabel: string
  reason: string
}

export interface StorageScanReport {
  scanId: string
  generatedAt: string
  connectionId: string
  connectionName: string
  env: Environment
  roots: StorageScanRoot[]
  rules: StorageRetentionRule[]
  summary: StorageScanSummary
  candidates: StorageCandidate[]
  headline: string
  warnings: string[]
}

export interface StorageCleanupPrepareInput extends StorageScanInput {
  /** 勾选的候选路径，1–200 个 */
  paths: string[]
}

export interface StorageCleanupTarget {
  path: string
  size: number
  modifiedAt: string
}

export interface StorageCleanupRejected {
  path: string
  reason: string
}

export interface StorageCleanupPreview {
  cleanupId: string
  expiresAt: string
  connectionId: string
  connectionName: string
  env: Environment
  script: string
  targets: StorageCleanupTarget[]
  rejected: StorageCleanupRejected[]
  totalBytes: number
  activeMinutes: number
}

export interface StorageCleanupExecuteInput {
  cleanupId: string
  /** 生产连接必须逐字输入连接名 */
  confirmedName?: string
  /** Agent 审批请求 id；界面本地执行为空 */
  approvalId?: string
}

export type StorageCleanupPathStatus = 'removed' | 'skipped' | 'failed'

export interface StorageCleanupPathResult {
  path: string
  status: StorageCleanupPathStatus
  size: number
  message?: string
}

export type StorageCleanupStatus = 'succeeded' | 'partial' | 'failed'

export interface StorageCleanupResult {
  runId: string
  status: StorageCleanupStatus
  exitCode: number | null
  removedCount: number
  removedBytes: number
  skippedCount: number
  failedCount: number
  results: StorageCleanupPathResult[]
  /** 执行后复查；复查失败时为 null */
  recheck: StorageScanReport | null
  recheckError?: string
  note: string
}
