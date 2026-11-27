import Redis from 'ioredis'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  executeRedisCommand,
  getRedisOverview,
  inspectRedisKey,
  scanRedisKeys,
  toFriendlyMessage,
  type RedisTarget
} from './redis.connector'

const enabled = process.env.OPS_TEST_REDIS === '1'

const target: RedisTarget = {
  host: process.env.OPS_TEST_REDIS_HOST ?? '127.0.0.1',
  port: Number(process.env.OPS_TEST_REDIS_PORT ?? '6379'),
  username: process.env.OPS_TEST_REDIS_USER ?? '',
  password: process.env.OPS_TEST_REDIS_PASSWORD ?? ''
}

/** 用独立库，避免影响本机 db0 的现有数据 */
const testDb = Number(process.env.OPS_TEST_REDIS_DB ?? '15')
const prefix = `ops:test:${Date.now()}`

let seed: Redis | null = null

describe('toFriendlyMessage', () => {
  it('映射常见连接错误', () => {
    expect(toFriendlyMessage({ code: 'ECONNREFUSED', message: 'connect ECONNREFUSED' })).toBe('目标端口拒绝连接')
    expect(toFriendlyMessage({ message: 'NOAUTH Authentication required.' })).toBe('密码错误或未授权')
    expect(toFriendlyMessage({ message: 'ERR DB index is out of range' })).toBe('库索引超出服务端配置范围')
    expect(toFriendlyMessage(new Error('ERR unknown command'))).toBe('unknown command')
  })
})

describe.skipIf(!enabled)('redis connector 集成（真实 Redis）', () => {
  beforeAll(async () => {
    seed = new Redis({
      host: target.host,
      port: target.port,
      username: target.username || undefined,
      password: target.password || undefined,
      db: testDb,
      lazyConnect: true,
      retryStrategy: () => null
    })
    seed.on('error', () => {})
    await seed.connect()

    await seed.set(`${prefix}:str`, 'x'.repeat(600))
    await seed.set(`${prefix}:ttl`, 'v', 'EX', 120)
    await seed.hset(`${prefix}:hash`, 'f1', 'v1', 'f2', 'v2')
    await seed.rpush(`${prefix}:list`, 'a', 'b', 'c')
    await seed.sadd(`${prefix}:set`, 'm1', 'm2')
    await seed.zadd(`${prefix}:zset`, 1.5, 'm1', 2, 'm2')
  })

  afterAll(async () => {
    if (!seed) return
    const found = await seed.keys(`${prefix}:*`)
    if (found.length > 0) await seed.del(...found)
    seed.disconnect()
  })

  it('overview 返回版本与库数量', async () => {
    const result = await getRedisOverview(target)
    expect(result.version).toMatch(/^\d+\.\d+/)
    expect(result.totalDatabases).toBeGreaterThan(0)
    expect(Array.isArray(result.databases)).toBe(true)
  })

  it('SCAN 分页返回键、类型与 TTL', async () => {
    const found: { key: string; type: string; ttl: number }[] = []
    let cursor = '0'

    do {
      const page = await scanRedisKeys(target, testDb, cursor, `${prefix}:*`)
      found.push(...page.keys)
      cursor = page.done ? '0' : page.cursor
    } while (cursor !== '0')

    expect(found).toHaveLength(6)

    const byName = new Map(found.map((item) => [item.key.replace(`${prefix}:`, ''), item]))
    expect(byName.get('hash')?.type).toBe('hash')
    expect(byName.get('list')?.type).toBe('list')
    expect(byName.get('set')?.type).toBe('set')
    expect(byName.get('zset')?.type).toBe('zset')
    expect(byName.get('str')?.ttl).toBe(-1)
    expect(byName.get('ttl')?.ttl).toBeGreaterThan(0)
  })

  it('大 string 截断并标记', async () => {
    const detail = await inspectRedisKey(target, testDb, `${prefix}:str`)
    expect(detail.type).toBe('string')
    expect(detail.total).toBe(600)
    expect(detail.truncated).toBe(true)
    expect(detail.entries[0].value).toHaveLength(501)
  })

  it('Hash / List / Set / ZSet 预览正确', async () => {
    const hash = await inspectRedisKey(target, testDb, `${prefix}:hash`)
    expect(hash.total).toBe(2)
    expect(Object.fromEntries(hash.entries.map((entry) => [entry.name, entry.value]))).toEqual({
      f1: 'v1',
      f2: 'v2'
    })
    expect(hash.truncated).toBe(false)

    const list = await inspectRedisKey(target, testDb, `${prefix}:list`)
    expect(list.entries.map((entry) => entry.value)).toEqual(['a', 'b', 'c'])

    const set = await inspectRedisKey(target, testDb, `${prefix}:set`)
    expect(set.entries.map((entry) => entry.name).sort()).toEqual(['m1', 'm2'])

    const zset = await inspectRedisKey(target, testDb, `${prefix}:zset`)
    expect(Object.fromEntries(zset.entries.map((entry) => [entry.name, entry.value]))).toEqual({
      m1: '1.5',
      m2: '2'
    })
  })

  it('只读命令可执行，写命令被拒绝', async () => {
    const result = await executeRedisCommand(target, testDb, `GET ${prefix}:ttl`)
    expect(result.rows).toEqual(['v'])

    await expect(executeRedisCommand(target, testDb, `SET ${prefix}:x 1`)).rejects.toThrow('已禁用')
    await expect(executeRedisCommand(target, testDb, 'KEYS *')).rejects.toThrow('SCAN')
    await expect(executeRedisCommand(target, testDb, `GET ${prefix}:ttl; DEL ${prefix}:ttl`)).rejects.toThrow('拼接字符')
  })

  it('不存在的键给出可读错误', async () => {
    await expect(inspectRedisKey(target, testDb, `${prefix}:missing`)).rejects.toThrow('键不存在')
  })
})
