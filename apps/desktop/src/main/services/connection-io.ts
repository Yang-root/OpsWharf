import type { ConnectionPortable, ConnectionType, Environment, TlsMode } from '../../shared/api'
import { parseMongoUri } from '../connectors/mongodb-uri'
import { isValidFingerprint } from '../connectors/ssh-hostkey'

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
  /** SQLite 数据库文件路径；其他类型为空 */
  filePath?: string
  /** MongoDB 连接串（不含密码）；其他类型为空 */
  mongoUri?: string
  env: Environment
  group?: string
  readonly: boolean
  tlsMode?: string
  tlsCa?: string
  hostKeyFingerprint?: string
}

const TYPES = new Set<string>(['mysql', 'postgres', 'redis', 'ssh', 'sqlite', 'mongodb'])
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
    // 仅 SQLite 需要携带文件路径；导出文件会包含本机路径
    ...(item.type === 'sqlite' && item.filePath ? { filePath: item.filePath } : {}),
    // MongoDB 连接串不含密码，导出时保留；可能包含内网主机名
    ...(item.type === 'mongodb' && item.mongoUri ? { mongoUri: item.mongoUri } : {}),
    env: item.env,
    group: item.group ?? '',
    readonly: item.readonly,
    // TLS 与主机指纹是公共材料，允许随配置迁移
    ...(item.type === 'mysql' || item.type === 'postgres'
      ? {
          ...(asTlsMode(item.tlsMode) !== 'disable' ? { tlsMode: asTlsMode(item.tlsMode) } : {}),
          ...(item.tlsCa ? { tlsCa: item.tlsCa } : {})
        }
      : {}),
    ...(item.type === 'ssh' && item.hostKeyFingerprint
      ? { hostKeyFingerprint: item.hostKeyFingerprint }
      : {})
  }))
}

const TLS_MODES = new Set<string>(['disable', 'require', 'verify-ca', 'verify-full'])

function asTlsMode(value: unknown): TlsMode {
  const text = asText(value)
  return TLS_MODES.has(text) ? (text as TlsMode) : 'disable'
}

function asText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function toPortableEntry(value: unknown): ConnectionPortable | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>

  const name = asText(raw.name)
  const type = asText(raw.type)
  const env = asText(raw.env)

  if (!name) return null
  if (!TYPES.has(type) || !ENVS.has(env)) return null

  const group = asText(raw.group).slice(0, 50)

  // MongoDB 只校验连接串，密码必须由用户重新填写
  if (type === 'mongodb') {
    const mongoUri = asText(raw.mongoUri)
    if (!mongoUri) return null
    try {
      const parsed = parseMongoUri(mongoUri)
      return {
        name,
        type: 'mongodb',
        host: parsed.host,
        port: parsed.port,
        username: parsed.username,
        database: parsed.database,
        mongoUri: parsed.uri,
        env: env as Environment,
        group,
        readonly: true
      }
    } catch {
      return null
    }
  }

  // SQLite 只校验文件路径，主机端口等字段由导入方忽略
  if (type === 'sqlite') {
    const filePath = asText(raw.filePath)
    if (!filePath) return null
    return {
      name,
      type: 'sqlite',
      host: '',
      port: 0,
      username: '',
      database: '',
      filePath,
      env: env as Environment,
      group,
      readonly: true
    }
  }

  const host = asText(raw.host)
  const port = Number(raw.port)
  if (!host) return null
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
    group,
    // Redis / SSH 强制只读；MySQL / PostgreSQL 保留导入值
    readonly: type === 'redis' || type === 'ssh' ? true : raw.readonly !== false,
    ...(type === 'mysql' || type === 'postgres'
      ? {
          ...(asTlsMode(raw.tlsMode) !== 'disable' ? { tlsMode: asTlsMode(raw.tlsMode) } : {}),
          ...(asText(raw.tlsCa) ? { tlsCa: asText(raw.tlsCa) } : {})
        }
      : {}),
    ...(type === 'ssh' && isValidFingerprint(asText(raw.hostKeyFingerprint))
      ? { hostKeyFingerprint: asText(raw.hostKeyFingerprint) }
      : {})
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
