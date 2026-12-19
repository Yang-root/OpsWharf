export interface RedisOverviewInput {
  connectionId: string
}

export interface RedisOverview {
  version: string
  totalDatabases: number
  databases: { index: number; keys: number }[]
}

export interface RedisScanInput {
  connectionId: string
  db: number
  cursor: string
  pattern?: string
  count?: number
}

export interface RedisKeyInfo {
  key: string
  type: string
  ttl: number
}

export interface RedisScanResult {
  cursor: string
  done: boolean
  keys: RedisKeyInfo[]
}

export interface RedisDetailInput {
  connectionId: string
  db: number
  key: string
}

export interface RedisEntry {
  name: string
  value: string
}

export interface RedisKeyDetail {
  key: string
  type: string
  ttl: number
  total: number | null
  entries: RedisEntry[]
  truncated: boolean
}

export interface RedisCommandInput {
  connectionId: string
  db: number
  command: string
}

export interface RedisCommandResult {
  rows: string[]
  durationMs: number
}

export type RedisCommandMode = 'read' | 'write'

export interface RedisAnalyzeInput {
  command: string
}

export interface RedisCommandPlan {
  mode: RedisCommandMode
  command: string
  /** 写命令涉及的键，最多 20 个，仅用于确认弹窗 */
  keys: string[]
}

export interface RedisWriteInput {
  connectionId: string
  db: number
  command: string
  /** 必须与连接名称完全一致（trim 后） */
  confirmText: string
}

export interface RedisWriteResult {
  rows: string[]
  durationMs: number
}
