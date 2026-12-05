import { describe, expect, it } from 'vitest'
import {
  defaultGovernancePolicy,
  isWriteToolDenied,
  normalizePolicy,
  parsePersistedGovernance
} from './governance.model'

describe('normalizePolicy', () => {
  it('非法输入回退默认保守策略', () => {
    expect(normalizePolicy(null)).toEqual(defaultGovernancePolicy())
    expect(normalizePolicy({})).toEqual({
      deniedWriteTools: [],
      requireProdConfirm: true,
      subagentEnabled: false
    })
    expect(normalizePolicy({ requireProdConfirm: 'no' }).requireProdConfirm).toBe(true)
  })

  it('子代理实验默认关闭，仅接受布尔值', () => {
    expect(defaultGovernancePolicy().subagentEnabled).toBe(false)
    expect(normalizePolicy({ subagentEnabled: true }).subagentEnabled).toBe(true)
    expect(normalizePolicy({ subagentEnabled: 'yes' }).subagentEnabled).toBe(false)
  })

  it('只保留白名单内的写工具并去重', () => {
    const policy = normalizePolicy({
      deniedWriteTools: [
        'ops_mysql_write',
        'ops_mysql_write',
        'ops_bash',
        42,
        'ops_postgres_write',
        'ops_sftp_write'
      ],
      requireProdConfirm: false
    })
    expect(policy.deniedWriteTools).toEqual([
      'ops_mysql_write',
      'ops_postgres_write',
      'ops_sftp_write'
    ])
    expect(policy.requireProdConfirm).toBe(false)
  })

  it('非数组按空处理', () => {
    expect(normalizePolicy({ deniedWriteTools: 'ops_mysql_write' }).deniedWriteTools).toEqual([])
  })
})

describe('parsePersistedGovernance', () => {
  it('版本不符返回默认策略', () => {
    expect(parsePersistedGovernance({ version: 2, policy: {} }).policy).toEqual(
      defaultGovernancePolicy()
    )
    expect(parsePersistedGovernance(null).policy).toEqual(defaultGovernancePolicy())
  })

  it('读取合法策略', () => {
    const parsed = parsePersistedGovernance({
      version: 1,
      policy: {
        deniedWriteTools: ['ops_redis_write'],
        requireProdConfirm: false,
        subagentEnabled: true
      },
      updatedAt: '2026-11-28T00:00:00.000Z'
    })
    expect(parsed.policy.deniedWriteTools).toEqual(['ops_redis_write'])
    expect(parsed.policy.requireProdConfirm).toBe(false)
    expect(parsed.policy.subagentEnabled).toBe(true)
  })

  it('旧版本文件缺少子代理字段时按关闭处理', () => {
    const parsed = parsePersistedGovernance({
      version: 1,
      policy: { deniedWriteTools: [], requireProdConfirm: true },
      updatedAt: '2026-11-28T00:00:00.000Z'
    })
    expect(parsed.policy.subagentEnabled).toBe(false)
  })
})

describe('isWriteToolDenied', () => {
  it('按工具名精确匹配', () => {
    const policy = normalizePolicy({
      deniedWriteTools: ['ops_mysql_write', 'ops_postgres_write']
    })
    expect(isWriteToolDenied(policy, 'ops_mysql_write')).toBe(true)
    expect(isWriteToolDenied(policy, 'ops_postgres_write')).toBe(true)
    expect(isWriteToolDenied(policy, 'ops_redis_write')).toBe(false)
  })
})
