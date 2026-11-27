/** Redis 只读命令白名单与参数校验。控制台不经过 shell，禁止字符用于阻断误粘贴多命令。 */

export interface ParsedRedisCommand {
  command: string
  args: string[]
}

/** 命令 → [最少参数, 最多参数] */
const WHITELIST: Record<string, [number, number]> = {
  GET: [1, 1],
  MGET: [1, 100],
  STRLEN: [1, 1],
  TYPE: [1, 1],
  TTL: [1, 1],
  PTTL: [1, 1],
  EXISTS: [1, 100],
  SCAN: [1, 7],
  DBSIZE: [0, 0],
  INFO: [0, 0],

  HGET: [2, 2],
  HMGET: [2, 100],
  HGETALL: [1, 1],
  HKEYS: [1, 1],
  HVALS: [1, 1],
  HLEN: [1, 1],
  HSCAN: [2, 6],

  LLEN: [1, 1],
  LRANGE: [3, 3],
  LINDEX: [2, 2],

  SCARD: [1, 1],
  SMEMBERS: [1, 1],
  SSCAN: [2, 6],
  SISMEMBER: [2, 2],

  ZCARD: [1, 1],
  ZRANGE: [2, 4],
  ZSCORE: [2, 2],
  ZSCAN: [2, 6]
}

const DENIED = new Set([
  'SET', 'SETNX', 'SETEX', 'PSETEX', 'GETSET', 'GETDEL', 'GETEX', 'MSET', 'MSETNX',
  'APPEND', 'INCR', 'DECR', 'INCRBY', 'DECRBY', 'INCRBYFLOAT',
  'DEL', 'UNLINK', 'EXPIRE', 'PEXPIRE', 'EXPIREAT', 'PEXPIREAT', 'PERSIST',
  'RENAME', 'RENAMENX', 'MOVE', 'COPY', 'RESTORE', 'DUMP',
  'FLUSHALL', 'FLUSHDB', 'SWAPDB', 'KEYS', 'RANDOMKEY', 'SORT',
  'HSET', 'HSETNX', 'HDEL', 'HINCRBY', 'HINCRBYFLOAT',
  'LPUSH', 'RPUSH', 'LPUSHX', 'RPUSHX', 'LPOP', 'RPOP', 'LSET', 'LTRIM', 'LINSERT', 'RPOPLPUSH', 'LMOVE',
  'SADD', 'SREM', 'SPOP', 'SMOVE', 'SUNIONSTORE', 'SINTERSTORE', 'SDIFFSTORE',
  'ZADD', 'ZREM', 'ZINCRBY', 'ZPOPMIN', 'ZPOPMAX', 'ZUNIONSTORE', 'ZINTERSTORE', 'ZDIFFSTORE', 'ZRANGESTORE',
  'PFADD', 'PFMERGE', 'GEOADD', 'XADD', 'XDEL', 'XTRIM',
  'CONFIG', 'EVAL', 'EVALSHA', 'SCRIPT', 'FUNCTION', 'FCALL',
  'SUBSCRIBE', 'PSUBSCRIBE', 'UNSUBSCRIBE', 'PUNSUBSCRIBE', 'PUBLISH', 'MONITOR',
  'DEBUG', 'SHUTDOWN', 'CLUSTER', 'MIGRATE', 'REPLICAOF', 'SLAVEOF',
  'MODULE', 'ACL', 'CLIENT', 'COMMAND', 'LATENCY', 'MEMORY', 'OBJECT',
  'SAVE', 'BGSAVE', 'BGREWRITEAOF', 'WAIT', 'SYNC', 'PSYNC', 'FAILOVER', 'RESET'
])

const BLOCKING = new Set(['BLPOP', 'BRPOP', 'BLMOVE', 'BRPOPLPUSH', 'BZPOPMIN', 'BZPOPMAX', 'BLMPOP', 'BZMPOP'])
const CONTROL_CHARS = /[\u0000-\u001f]/

function parseNumber(value: string): number | null {
  return /^-?\d+$/.test(value) ? Number(value) : null
}

/** 文本格式校验与拆分；读、写守卫共用，保证拼接字符拦截一致。 */
export function parseRedisCommandText(raw: string): ParsedRedisCommand {
  const text = raw.trim()
  if (!text) throw new Error('命令不能为空')
  if (text.length > 512) throw new Error('命令最多 512 个字符')
  if (CONTROL_CHARS.test(text)) throw new Error('只允许输入单条命令，不能包含换行或控制字符')
  if (/[;|`]|\$\(/.test(text)) throw new Error('命令中不允许包含 ; | ` $( 等拼接字符')

  const parts = text.split(/\s+/)
  return { command: parts[0].toUpperCase(), args: parts.slice(1) }
}

/** 校验 SCAN 系列命令的 COUNT 与游标，避免一次拉取过多键。 */
function assertScanArgs(command: string, args: string[]): void {
  const cursorIndex = command === 'SCAN' ? 0 : 1
  if (!/^\d+$/.test(args[cursorIndex] ?? '')) {
    throw new Error('SCAN 游标必须是非负整数')
  }

  for (let i = cursorIndex + 1; i < args.length; i += 1) {
    if (args[i].toUpperCase() === 'COUNT') {
      const count = parseNumber(args[i + 1] ?? '')
      if (count === null || count < 1) throw new Error('COUNT 必须是正整数')
      if (count > 500) throw new Error('COUNT 最大 500，请缩小单次扫描范围')
    }
  }
}

/** 校验 LRANGE / ZRANGE 的区间，限制单次返回元素数量。 */
function assertRangeArgs(command: string, args: string[], startIndex: number): void {
  const start = parseNumber(args[startIndex] ?? '')
  const stop = parseNumber(args[startIndex + 1] ?? '')
  if (start === null || stop === null) throw new Error(`${command} 的区间必须是整数`)
  if (start < 0 || stop < 0) throw new Error('区间不支持负数，单次最多取 200 个元素')
  if (stop < start) throw new Error('区间结束值不能小于起始值')
  if (stop - start + 1 > 200) throw new Error('单次最多取 200 个元素，请缩小区间')
}

/**
 * 只读校验：先阻断多命令拼接字符，再查白名单与参数数量。
 * 返回可直接交给驱动的命令与参数。
 */
export function assertReadOnlyRedisCommand(raw: string): ParsedRedisCommand {
  const { command, args } = parseRedisCommandText(raw)

  if (command === 'KEYS') throw new Error('禁止使用 KEYS，请改用 SCAN 或界面键列表')
  if (BLOCKING.has(command)) throw new Error(`禁止使用阻塞命令 ${command}`)
  if (DENIED.has(command)) throw new Error(`命令 ${command} 已禁用，当前仅支持只读浏览`)

  const limits = WHITELIST[command]
  if (!limits) throw new Error(`命令 ${command} 不在只读白名单内`)

  const [min, max] = limits
  if (args.length < min) throw new Error(`${command} 至少需要 ${min} 个参数`)
  if (args.length > max) throw new Error(`${command} 最多接受 ${max} 个参数`)

  if (command === 'SCAN' || command === 'HSCAN' || command === 'SSCAN' || command === 'ZSCAN') {
    assertScanArgs(command, args)
  }
  if (command === 'LRANGE') assertRangeArgs(command, args, 1)
  if (command === 'ZRANGE') assertRangeArgs(command, args, 1)

  return { command, args }
}
