import {
  assertReadOnlyRedisCommand,
  parseRedisCommandText,
  type ParsedRedisCommand
} from './redis-guard'

export interface RedisCommandPlanInternal extends ParsedRedisCommand {
  mode: 'read' | 'write'
  /** 写命令涉及的键，最多 20 个，仅用于确认弹窗 */
  keys: string[]
}

/** 写命令白名单 → [最少参数, 最多参数] */
const WRITE_WHITELIST: Record<string, [number, number]> = {
  SET: [2, 8],
  SETNX: [2, 2],
  SETEX: [3, 3],
  PSETEX: [3, 3],
  MSET: [2, 200],
  MSETNX: [2, 200],
  APPEND: [2, 2],
  INCR: [1, 1],
  DECR: [1, 1],
  INCRBY: [2, 2],
  DECRBY: [2, 2],
  INCRBYFLOAT: [2, 2],
  GETSET: [2, 2],
  GETDEL: [1, 1],
  GETEX: [1, 3],

  DEL: [1, 100],
  UNLINK: [1, 100],
  EXPIRE: [2, 3],
  PEXPIRE: [2, 3],
  EXPIREAT: [2, 3],
  PEXPIREAT: [2, 3],
  PERSIST: [1, 1],
  RENAME: [2, 2],
  RENAMENX: [2, 2],
  MOVE: [2, 2],
  COPY: [2, 3],

  HSET: [3, 200],
  HSETNX: [3, 3],
  HDEL: [2, 100],
  HINCRBY: [3, 3],
  HINCRBYFLOAT: [3, 3],

  LPUSH: [2, 100],
  RPUSH: [2, 100],
  LPUSHX: [2, 100],
  RPUSHX: [2, 100],
  LPOP: [1, 2],
  RPOP: [1, 2],
  LSET: [3, 3],
  LTRIM: [3, 3],
  LINSERT: [4, 4],

  SADD: [2, 100],
  SREM: [2, 100],
  SPOP: [1, 2],
  SMOVE: [3, 3],

  ZADD: [3, 200],
  ZREM: [2, 100],
  ZINCRBY: [3, 3],
  ZPOPMIN: [1, 2],
  ZPOPMAX: [1, 2],

  PFADD: [1, 100],
  GEOADD: [4, 200],
  XADD: [3, 200],
  XDEL: [2, 100],
  XTRIM: [3, 4]
}

/** 即使带确认也永久禁用的命令。 */
const ALWAYS_DENIED = new Set([
  'FLUSHALL', 'FLUSHDB', 'SWAPDB',
  'CONFIG', 'EVAL', 'EVALSHA', 'SCRIPT', 'FUNCTION', 'FCALL',
  'SUBSCRIBE', 'PSUBSCRIBE', 'UNSUBSCRIBE', 'PUNSUBSCRIBE', 'PUBLISH', 'MONITOR',
  'DEBUG', 'SHUTDOWN', 'CLUSTER', 'MIGRATE', 'REPLICAOF', 'SLAVEOF',
  'MODULE', 'ACL', 'CLIENT', 'COMMAND', 'LATENCY', 'MEMORY', 'OBJECT',
  'SAVE', 'BGSAVE', 'BGREWRITEAOF', 'WAIT', 'SYNC', 'PSYNC', 'FAILOVER', 'RESET',
  'RANDOMKEY', 'SORT', 'KEYS'
])

const BLOCKING = new Set(['BLPOP', 'BRPOP', 'BLMOVE', 'BRPOPLPUSH', 'BZPOPMIN', 'BZPOPMAX', 'BLMPOP', 'BZMPOP'])

const MULTI_KEY_ALL = new Set(['DEL', 'UNLINK'])
const MULTI_KEY_PAIR = new Set(['RENAME', 'RENAMENX', 'COPY', 'SMOVE'])

/** 从命令参数中提取键，用于确认弹窗提示；只做展示，不作为安全边界。 */
function extractKeys(command: string, args: string[]): string[] {
  if (MULTI_KEY_ALL.has(command)) return args.slice(0, 20)
  if (MULTI_KEY_PAIR.has(command)) return args.slice(0, 2)
  if (command === 'MSET' || command === 'MSETNX') {
    return args.filter((_, index) => index % 2 === 0).slice(0, 20)
  }
  return args.length > 0 ? [args[0]] : []
}

/**
 * 写命令校验：格式校验与只读命令共用，再查白名单与参数数量。
 * 白名单优先，未知命令默认拒绝，避免 Redis 升级后意外放开。
 */
export function assertWriteRedisCommand(raw: string): ParsedRedisCommand {
  const { command, args } = parseRedisCommandText(raw)

  if (BLOCKING.has(command)) throw new Error(`禁止使用阻塞命令 ${command}`)
  if (command === 'KEYS') throw new Error('禁止使用 KEYS，请改用 SCAN 或界面键列表')
  if (ALWAYS_DENIED.has(command)) {
    throw new Error(`命令 ${command} 永久禁用，不允许执行`)
  }

  const limits = WRITE_WHITELIST[command]
  if (!limits) throw new Error(`命令 ${command} 不在写命令白名单内，已拒绝`)

  const [min, max] = limits
  if (args.length < min) throw new Error(`${command} 至少需要 ${min} 个参数`)
  if (args.length > max) throw new Error(`${command} 最多接受 ${max} 个参数`)

  if (command === 'HSET' && args.length % 2 !== 1) {
    throw new Error('HSET 必须提供成对的字段和值')
  }
  if ((command === 'MSET' || command === 'MSETNX') && args.length % 2 !== 0) {
    throw new Error(`${command} 必须提供成对的键和值`)
  }

  return { command, args }
}

/** 命令分类：写命令返回 mode=write 与涉及键；只读命令走原只读守卫。 */
export function planRedisCommand(raw: string): RedisCommandPlanInternal {
  try {
    const write = assertWriteRedisCommand(raw)
    return { ...write, mode: 'write', keys: extractKeys(write.command, write.args) }
  } catch (writeError) {
    try {
      const read = assertReadOnlyRedisCommand(raw)
      return { ...read, mode: 'read', keys: [] }
    } catch {
      // 两条路径都失败时，写守卫的错误更具体（永久禁用、拼接字符等）
      throw writeError
    }
  }
}
