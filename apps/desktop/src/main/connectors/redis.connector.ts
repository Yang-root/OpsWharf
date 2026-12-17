import Redis from 'ioredis'
import type {
  RedisCommandResult,
  RedisKeyDetail,
  RedisKeyInfo,
  RedisOverview,
  RedisScanResult,
  RedisWriteResult
} from '../../shared/api'
import { assertReadOnlyRedisCommand } from '../services/redis-guard'
import { assertWriteRedisCommand } from '../services/redis-write-guard'

export interface RedisTarget {
  host: string
  port: number
  username: string
  password: string
}

export type RedisInfoSection = 'memory' | 'keyspace' | 'replication' | 'clients'

const INFO_SECTIONS = new Set<RedisInfoSection>(['memory', 'keyspace', 'replication', 'clients'])

const CONNECT_TIMEOUT = 8_000
const COMMAND_TIMEOUT = 10_000
export const SCAN_PAGE_SIZE = 200
export const MAX_DISPLAY_KEYS = 500
const MAX_ENTRIES = 200
const MAX_VALUE_LENGTH = 500
const MAX_COMMAND_ROWS = 500

function createClient(target: RedisTarget, db: number): Redis {
  return new Redis({
    host: target.host,
    port: target.port,
    username: target.username || undefined,
    password: target.password || undefined,
    db,
    lazyConnect: true,
    connectTimeout: CONNECT_TIMEOUT,
    commandTimeout: COMMAND_TIMEOUT,
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    retryStrategy: () => null
  })
}

/** 每次请求独立连接，避免主进程持有跨库长连接。 */
async function withClient<T>(target: RedisTarget, db: number, run: (client: Redis) => Promise<T>): Promise<T> {
  let client: Redis | null = null

  try {
    client = createClient(target, db)
    // 连接失败由 connect() 抛出，这里只吞掉事件，避免未处理 error 事件导致进程退出
    client.on('error', () => {})
    await client.connect()
    return await run(client)
  } catch (error) {
    throw new Error(toFriendlyMessage(error))
  } finally {
    client?.disconnect()
  }
}

export async function testRedisConnection(target: RedisTarget): Promise<void> {
  await withClient(target, 0, async (client) => {
    await client.ping()
  })
}

function parseKeyspace(info: string): { index: number; keys: number }[] {
  const result: { index: number; keys: number }[] = []
  const pattern = /^db(\d+):keys=(\d+)/gm
  let match: RegExpExecArray | null
  while ((match = pattern.exec(info)) !== null) {
    result.push({ index: Number(match[1]), keys: Number(match[2]) })
  }
  return result
}

export async function getRedisOverview(target: RedisTarget): Promise<RedisOverview> {  return withClient(target, 0, async (client) => {
    const serverInfo = await client.info('server')
    const version = /redis_version:([^\r\n]+)/.exec(serverInfo)?.[1]?.trim() ?? 'unknown'

    let totalDatabases = 16
    try {
      const config = (await client.config('GET', 'databases')) as unknown[]
      const value = Number(Array.isArray(config) ? config[1] : NaN)
      // CONFIG 常被 ACL 禁用，失败时按 Redis 默认 16 个库展示
      if (Number.isInteger(value) && value > 0 && value <= 1024) totalDatabases = value
    } catch {
      totalDatabases = 16
    }

    let databases: { index: number; keys: number }[] = []
    try {
      databases = parseKeyspace(await client.info('keyspace'))
    } catch {
      databases = []
    }

    return { version, totalDatabases, databases }
  })
}

/** 巡检和诊断只允许固定 INFO 分区，不开放给命令控制台。 */
export async function readRedisInfoSection(
  target: RedisTarget,
  section: RedisInfoSection
): Promise<string> {
  if (!INFO_SECTIONS.has(section)) throw new Error('不支持的 Redis INFO 分区')

  return withClient(target, 0, async (client) => {
    const info = await client.info(section)
    return typeof info === 'string' ? info : ''
  })
}

function toScanCount(count?: number): number {
  if (!Number.isInteger(count) || !count || count < 1) return SCAN_PAGE_SIZE
  return Math.min(count, MAX_DISPLAY_KEYS)
}

export async function scanRedisKeys(
  target: RedisTarget,
  db: number,
  cursor: string,
  pattern?: string,
  count?: number
): Promise<RedisScanResult> {
  return withClient(target, db, async (client) => {
    const args: string[] = []
    if (pattern) args.push('MATCH', pattern)
    args.push('COUNT', String(toScanCount(count)))

    const [nextCursor, keys] = (await client.call('SCAN', [cursor, ...args])) as [string, string[]]

    const pipeline = client.pipeline()
    for (const key of keys) {
      pipeline.type(key)
      pipeline.ttl(key)
    }
    const replies = keys.length > 0 ? await pipeline.exec() : []

    const items: RedisKeyInfo[] = keys.map((key, index) => {
      const typeReply = replies?.[index * 2]
      const ttlReply = replies?.[index * 2 + 1]
      const type = typeReply && !typeReply[0] ? String(typeReply[1]) : 'unknown'
      const ttl = ttlReply && !ttlReply[0] ? Number(ttlReply[1]) : -2
      return { key, type, ttl }
    })

    return { cursor: nextCursor, done: nextCursor === '0', keys: items }
  })
}

function preview(value: string, limit = MAX_VALUE_LENGTH): string {
  return value.length > limit ? `${value.slice(0, limit)}…` : value
}

function toText(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return preview(value)
  if (value instanceof Buffer) return preview(value.toString('utf8'))
  return preview(String(value))
}

/** 取 SCAN 系列命令的一页结果，返回扁平数组。 */
function toFlatArray(reply: unknown): string[] {
  return Array.isArray(reply) ? reply.map(toText) : []
}

export async function inspectRedisKey(target: RedisTarget, db: number, key: string): Promise<RedisKeyDetail> {
  return withClient(target, db, async (client) => {
    const type = await client.type(key)
    if (type === 'none') throw new Error('键不存在或已过期')

    const ttl = await client.ttl(key)
    const base = { key, type, ttl }

    if (type === 'string') {
      const [length, value] = await Promise.all([client.strlen(key), client.get(key)])
      const text = value ?? ''
      return {
        ...base,
        total: length,
        entries: [{ name: 'value', value: preview(text) }],
        truncated: text.length > MAX_VALUE_LENGTH
      }
    }

    if (type === 'hash') {
      const total = await client.hlen(key)
      const reply = await client.hscan(key, '0', 'COUNT', MAX_ENTRIES)
      const flat = toFlatArray(reply[1])
      const entries: { name: string; value: string }[] = []
      for (let i = 0; i + 1 < flat.length && entries.length < MAX_ENTRIES; i += 2) {
        entries.push({ name: flat[i], value: flat[i + 1] })
      }
      return { ...base, total, entries, truncated: total > entries.length }
    }

    if (type === 'list') {
      const total = await client.llen(key)
      const values = await client.lrange(key, 0, MAX_ENTRIES - 1)
      const entries = values.map((value, index) => ({ name: String(index), value: preview(value) }))
      return { ...base, total, entries, truncated: total > entries.length }
    }

    if (type === 'set') {
      const total = await client.scard(key)
      const reply = await client.sscan(key, '0', 'COUNT', MAX_ENTRIES)
      const entries = toFlatArray(reply[1])
        .slice(0, MAX_ENTRIES)
        .map((member) => ({ name: member, value: '' }))
      return { ...base, total, entries, truncated: total > entries.length }
    }

    if (type === 'zset') {
      const total = await client.zcard(key)
      const flat = await client.zrange(key, 0, MAX_ENTRIES - 1, 'WITHSCORES')
      const entries: { name: string; value: string }[] = []
      for (let i = 0; i + 1 < flat.length && entries.length < MAX_ENTRIES; i += 2) {
        entries.push({ name: flat[i], value: flat[i + 1] })
      }
      return { ...base, total, entries, truncated: total > entries.length }
    }

    if (type === 'stream') {
      const total = await client.xlen(key)
      return { ...base, total, entries: [], truncated: false }
    }

    return { ...base, total: null, entries: [], truncated: false }
  })
}

function flattenReply(value: unknown, out: string[]): void {
  if (out.length >= MAX_COMMAND_ROWS) return
  if (value === null || value === undefined) {
    out.push('(nil)')
    return
  }
  if (Array.isArray(value)) {
    if (value.length === 0) {
      out.push('(empty array)')
      return
    }
    for (const item of value) {
      if (out.length >= MAX_COMMAND_ROWS) return
      flattenReply(item, out)
    }
    return
  }
  out.push(toText(value))
}

export async function executeRedisCommand(
  target: RedisTarget,
  db: number,
  raw: string
): Promise<RedisCommandResult> {
  const { command, args } = assertReadOnlyRedisCommand(raw)
  const started = Date.now()

  const rows = await withClient(target, db, async (client) => {
    const reply = await client.call(command, args)
    const output: string[] = []
    flattenReply(reply, output)
    return output
  })

  return { rows, durationMs: Date.now() - started }
}

/** 写命令执行：守卫与只读连接校验由调用方在此之前完成。 */
export async function executeRedisWrite(
  target: RedisTarget,
  db: number,
  raw: string
): Promise<RedisWriteResult> {
  const { command, args } = assertWriteRedisCommand(raw)
  const started = Date.now()

  const rows = await withClient(target, db, async (client) => {
    const reply = await client.call(command, args)
    const output: string[] = []
    flattenReply(reply, output)
    return output
  })

  return { rows, durationMs: Date.now() - started }
}

/** 把 ioredis 错误转成可读中文，避免堆栈与地址直接暴露。 */
export function toFriendlyMessage(error: unknown): string {
  const code = (error as { code?: string }).code
  const message =
    error instanceof Error
      ? error.message
      : typeof error === 'object' && error !== null && typeof (error as { message?: unknown }).message === 'string'
        ? (error as { message: string }).message
        : String(error)

  switch (code) {
    case 'ECONNREFUSED':
      return '目标端口拒绝连接'
    case 'ETIMEDOUT':
      return '连接超时'
    case 'ENOTFOUND':
      return '主机名无法解析'
    case 'EHOSTUNREACH':
      return '主机不可达'
    default:
      break
  }

  if (/NOAUTH|WRONGPASS|invalid password|WRONGPASS/i.test(message)) return '密码错误或未授权'
  if (/DB index is out of range/i.test(message)) return '库索引超出服务端配置范围'
  if (/LOADING/i.test(message)) return 'Redis 正在加载数据，请稍后重试'
  if (/NOPERM|no permissions/i.test(message)) return '当前账号没有执行该操作的权限'
  if (/max number of clients/i.test(message)) return 'Redis 连接数已满'

  return message.replace(/^ERR\s+/i, '')
}
