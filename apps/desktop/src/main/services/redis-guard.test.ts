import { describe, expect, it } from 'vitest'
import { assertReadOnlyRedisCommand } from './redis-guard'

describe('assertReadOnlyRedisCommand', () => {
  it('允许只读命令并归一化大小写', () => {
    expect(assertReadOnlyRedisCommand('get user:1')).toEqual({ command: 'GET', args: ['user:1'] })
    expect(assertReadOnlyRedisCommand('  HGETALL  user:1  ').command).toBe('HGETALL')
    expect(assertReadOnlyRedisCommand('SCAN 0 MATCH user:* COUNT 100').command).toBe('SCAN')
    expect(assertReadOnlyRedisCommand('LRANGE queue 0 99').command).toBe('LRANGE')
    expect(assertReadOnlyRedisCommand('INFO').args).toEqual([])
  })

  it('拒绝写命令', () => {
    for (const command of [
      'SET a 1',
      'DEL a',
      'FLUSHALL',
      'FLUSHDB',
      'HSET h f v',
      'LPUSH l v',
      'ZADD z 1 m',
      'EXPIRE k 10',
      'RENAME a b',
      'MSET a 1 b 2'
    ]) {
      expect(() => assertReadOnlyRedisCommand(command)).toThrow()
    }
  })

  it('拒绝 KEYS 与阻塞、管理、脚本命令', () => {
    expect(() => assertReadOnlyRedisCommand('KEYS *')).toThrow('SCAN')
    expect(() => assertReadOnlyRedisCommand('BLPOP k 0')).toThrow('阻塞')
    expect(() => assertReadOnlyRedisCommand('MONITOR')).toThrow()
    expect(() => assertReadOnlyRedisCommand('CONFIG GET databases')).toThrow()
    expect(() => assertReadOnlyRedisCommand('EVAL "return 1" 0')).toThrow()
    expect(() => assertReadOnlyRedisCommand('SUBSCRIBE ch')).toThrow()
    expect(() => assertReadOnlyRedisCommand('DEBUG sleep 1')).toThrow()
    expect(() => assertReadOnlyRedisCommand('SHUTDOWN')).toThrow()
  })

  it('拒绝多命令拼接字符', () => {
    expect(() => assertReadOnlyRedisCommand('GET a; DEL b')).toThrow('拼接字符')
    expect(() => assertReadOnlyRedisCommand('GET a | DEL b')).toThrow('拼接字符')
    expect(() => assertReadOnlyRedisCommand('GET `whoami`')).toThrow('拼接字符')
    expect(() => assertReadOnlyRedisCommand('GET $(id)')).toThrow('拼接字符')
    expect(() => assertReadOnlyRedisCommand('GET a\nDEL b')).toThrow('单条命令')
  })

  it('拒绝参数数量不符', () => {
    expect(() => assertReadOnlyRedisCommand('GET')).toThrow('至少')
    expect(() => assertReadOnlyRedisCommand('GET a b')).toThrow('最多')
    expect(() => assertReadOnlyRedisCommand('DBSIZE 1')).toThrow('最多')
    expect(() => assertReadOnlyRedisCommand(`MGET ${Array.from({ length: 101 }, (_, i) => `k${i}`).join(' ')}`)).toThrow(
      '最多'
    )
  })

  it('限制扫描数量与区间', () => {
    expect(() => assertReadOnlyRedisCommand('SCAN abc')).toThrow('游标')
    expect(() => assertReadOnlyRedisCommand('SCAN 0 COUNT 1000')).toThrow('COUNT')
    expect(() => assertReadOnlyRedisCommand('HSCAN h 0 COUNT 0')).toThrow('COUNT')
    expect(() => assertReadOnlyRedisCommand('LRANGE k 0 -1')).toThrow('负数')
    expect(() => assertReadOnlyRedisCommand('LRANGE k 0 500')).toThrow('200')
    expect(() => assertReadOnlyRedisCommand('ZRANGE k 5 4')).toThrow('结束值')
  })

  it('拒绝空命令与超长命令', () => {
    expect(() => assertReadOnlyRedisCommand('   ')).toThrow('不能为空')
    expect(() => assertReadOnlyRedisCommand(`GET ${'k'.repeat(600)}`)).toThrow('512')
  })
})
