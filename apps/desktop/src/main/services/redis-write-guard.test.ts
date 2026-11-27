import { describe, expect, it } from 'vitest'
import { assertWriteRedisCommand, planRedisCommand } from './redis-write-guard'

describe('assertWriteRedisCommand', () => {
  it('允许白名单写命令', () => {
    expect(assertWriteRedisCommand('SET user:1 alice')).toEqual({
      command: 'SET',
      args: ['user:1', 'alice']
    })
    expect(assertWriteRedisCommand('hset user:1 name alice age 18')).toEqual({
      command: 'HSET',
      args: ['user:1', 'name', 'alice', 'age', '18']
    })
    expect(assertWriteRedisCommand('DEL a b c')).toEqual({
      command: 'DEL',
      args: ['a', 'b', 'c']
    })
    expect(assertWriteRedisCommand('expire user:1 60')).toEqual({
      command: 'EXPIRE',
      args: ['user:1', '60']
    })
  })

  it('永久禁用危险命令', () => {
    expect(() => assertWriteRedisCommand('FLUSHALL')).toThrow('永久禁用')
    expect(() => assertWriteRedisCommand('FLUSHDB')).toThrow('永久禁用')
    expect(() => assertWriteRedisCommand('CONFIG GET *')).toThrow('永久禁用')
    expect(() => assertWriteRedisCommand('EVAL "return 1" 0')).toThrow('永久禁用')
    expect(() => assertWriteRedisCommand('SCRIPT FLUSH')).toThrow('永久禁用')
    expect(() => assertWriteRedisCommand('KEYS *')).toThrow('禁止使用 KEYS')
  })

  it('拒绝阻塞命令与只读命令', () => {
    expect(() => assertWriteRedisCommand('BLPOP a 1')).toThrow('阻塞命令')
    expect(() => assertWriteRedisCommand('GET a')).toThrow('不在写命令白名单内')
  })

  it('拒绝拼接字符与参数数量错误', () => {
    expect(() => assertWriteRedisCommand('SET a b\r\nDEL c')).toThrow('控制字符')
    expect(() => assertWriteRedisCommand('SET a b; DEL c')).toThrow('拼接字符')
    expect(() => assertWriteRedisCommand('SET a')).toThrow('至少需要 2 个参数')
    expect(() => assertWriteRedisCommand('MSET a 1 b')).toThrow('成对的键和值')
    expect(() => assertWriteRedisCommand('HSET h f')).toThrow('至少需要 3 个参数')
  })
})

describe('planRedisCommand', () => {
  it('区分读写命令', () => {
    expect(planRedisCommand('GET a')).toEqual({ command: 'GET', args: ['a'], mode: 'read', keys: [] })
    expect(planRedisCommand('SET a 1')).toEqual({
      command: 'SET',
      args: ['a', '1'],
      mode: 'write',
      keys: ['a']
    })
  })

  it('提取涉及键', () => {
    expect(planRedisCommand('DEL a b c').keys).toEqual(['a', 'b', 'c'])
    expect(planRedisCommand('RENAME a b').keys).toEqual(['a', 'b'])
    expect(planRedisCommand('MSET a 1 b 2').keys).toEqual(['a', 'b'])
    expect(planRedisCommand('HSET h f v').keys).toEqual(['h'])
  })

  it('危险命令在分类阶段即拒绝', () => {
    expect(() => planRedisCommand('FLUSHALL')).toThrow('永久禁用')
    expect(() => planRedisCommand('KEYS *')).toThrow('禁止使用 KEYS')
  })
})
