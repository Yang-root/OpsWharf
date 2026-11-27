import type { ConnectionPortable, ConnectionType, Environment } from '../../shared/api'

export interface PortableFile {
  version: 1
  exportedAt: string
  connections: ConnectionPortable[]
}

interface PortableSource {
  name: string
  type: ConnectionType
  host: string
  port: number
  username: string
  database: string
  env: Environment
  group?: string
  readonly: boolean
}

const TYPES = new Set<string>(['mysql', 'redis', 'ssh'])
const ENVS = new Set<string>(['prod', 'test', 'local'])

/** 导出时只保留可移植字段，id、密码、私钥与时间戳一律不落文件。 */
export function toPortable(records: readonly PortableSource[]): ConnectionPortable[] {
  return records.map((item) => ({
    name: item.name,
    type: item.type,
    host: item.host,
    port: item.port,
    username: item.username,
    database: item.database,
    env: item.env,
    group: item.group ?? '',
    readonly: item.readonly
  }))
}

function asText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function toPortableEntry(value: unknown): ConnectionPortable | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>

  const name = asText(raw.name)
  const host = asText(raw.host)
  const type = asText(raw.type)
  const env = asText(raw.env)
  const port = Number(raw.port)

  if (!name || !host) return null
  if (!TYPES.has(type) || !ENVS.has(env)) return null
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null

  const username = asText(raw.username)
  if (!username && type !== 'redis') return null

  return {
    name,
    type: type as ConnectionType,
    host,
    port,
    username,
    database: asText(raw.database),
    env: env as Environment,
    group: asText(raw.group).slice(0, 50),
    readonly: raw.readonly !== false
  }
}

/**
 * 解析导入文件。接受 `{ version, connections }` 或裸数组；
 * 任何额外字段（id、password、privateKey）都会被丢弃，非法条目跳过并计数。
 */
export function parsePortableFile(raw: unknown): {
  items: ConnectionPortable[]
  skipped: number
} {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { connections?: unknown }).connections)
      ? ((raw as { connections: unknown[] }).connections)
      : null

  if (!list) throw new Error('文件格式不正确，缺少 connections 数组')

  const items: ConnectionPortable[] = []
  let skipped = 0
  for (const value of list) {
    const entry = toPortableEntry(value)
    if (entry) items.push(entry)
    else skipped += 1
  }
  return { items, skipped }
}
