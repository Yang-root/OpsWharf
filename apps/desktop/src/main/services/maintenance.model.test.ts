import { rootCertificates } from 'node:tls'
import { describe, expect, it } from 'vitest'
import {
  capacityAnalysis, compareConfigs, DAY, inspectCertificates, parseDocument, reviewAccounts, reviewPatches,
  validateLease, validateRequest
} from './maintenance.model'
import { connectivity, readDatabase, readRedis } from './maintenance.database'
import { assertReadOnlySql } from './sql-guard'

const now = Date.parse('2026-12-01')
const account = {
  account: 'svc', privileged: false, departed: true, service: true, lastUsed: '2025-12-01',
  dependencies: ['app'], expires: '2026-10-01'
}
const patch = {
  instance: 'runner', product: 'app', current: '1.0.0', fixed: '1.1.0', affected: ['1.0.0'],
  published: '2026-05-01', stage: 'prod', source: 'https://example.org/a'
}

describe('专项运维输入与证据', () => {
  it('拒绝未知动作、路径型 ID 与范围外参数，删除外加路径或 SQL', () => {
    expect(() => validateRequest({ kind: 'shell' })).toThrow()
    expect(() => validateRequest({ kind: 'provision', days: 0.5 })).toThrow()
    expect(() => validateRequest({ kind: 'drift', exceptions: ['x'] })).toThrow()
    expect(() => validateLease({ id: '../', revision: 1, action: 'reclaim' })).toThrow()
    expect(validateRequest({ kind: 'restore', path: '/tmp' })).toEqual({ kind: 'restore' })
    expect(validateRequest({ kind: 'database', connectionId: 'a', updatedAt: '2026-05-10', sql: 'X' })).not.toHaveProperty('sql')
  })
  it('JSON 偏移只展示字段路径，例外精确匹配，区分容器类型', () => {
    const findings = compareConfigs(
      { server: { port: 1234, password: 'sensitive-a' }, name: 'sensitive-b', items: ['a'], 'a/b': 5 },
      [{ name: 'a', value: { server: { port: 12, password: 'sensitive-c' }, items: { '0': 'a' }, 'a/b': 6 } }],
      ['/server/port']
    )
    expect(findings[0].state).toBe('review')
    expect(findings[0].detail).toContain('变化 /items')
    expect(findings[0].detail).toContain('变化 /a~1b')
    expect(findings[0].detail).toContain('缺失 /name')
    expect(findings[1].detail).toContain('/server/port')
    expect(JSON.stringify(findings)).not.toContain('sensitive')
    expect(() => parseDocument('broken')).toThrow()
    expect(() => compareConfigs({ x: Number.MAX_VALUE }, [{ name: 'a', value: {} }], [])).toThrow()
  })
  it('证书过期、无效与含私钥的文件均不能通过', () => {
    expect(inspectCertificates('a', rootCertificates[0], Date.parse('2200-01-01'))[0].state).toBe('failed')
    expect(inspectCertificates('a', rootCertificates[0], Date.parse('2200-01-01'))[0].detail).toContain('已过期')
    expect(inspectCertificates('a', 'broken', now)[0].state).toBe('failed')
    expect(inspectCertificates('a', rootCertificates[0] + 'PRIVATE KEY', now)[0].detail).toContain('拒绝')
  })
  it('报告服务账号依赖，拒绝日期和来源格式错误', () => {
    const [review] = reviewAccounts([account], now)
    expect(review.state).toBe('review')
    expect(review.detail).toContain('已离职、已到期、闲置')
    expect(review.detail).toContain('app')
    expect(() => reviewAccounts([{ ...account, lastUsed: '2026-02-30' }], now)).toThrow()
    expect(() => reviewPatches([{ ...patch, source: 'https://example.org/?secret' }], now)).toThrow()
  })
  it('升级评审按批次排序，未命中和公告矛盾不记成功', () => {
    const list = reviewPatches([patch, { ...patch, stage: 'test', current: '1.0.1' }], now)
    expect(list.map(r => r.state)).toEqual(['info', 'review'])
    expect(list[0].label).toContain('test')
    expect(() => reviewPatches([{ ...patch, fixed: '1.0.0' }], now)).toThrow()
  })
  it('容量分析要求同一总容量和充足采样时间，明确假设', () => {
    const sample = { time: now, total: 100, free: 10 }
    expect(capacityAnalysis(sample)[1].state).toBe('unknown')
    expect(capacityAnalysis(sample, { time: now - 100, free: 20, total: 100 })[1].state).toBe('unknown')
    expect(capacityAnalysis(sample, { time: now - DAY, free: 20, total: 120 })[1].state).toBe('unknown')
    const result = capacityAnalysis(sample, { time: now - DAY, free: 20, total: 100 })
    expect(result[0].state).toBe('review')
    expect(result[1].detail).toContain('1.0 天耗尽')
  })
  it('连接未通过只展示错误分类，不回显原始响应', () => {
    const [result] = connectivity({ ok: false, message: 'ENOTFOUND secret' })
    expect(result.state).toBe('failed')
    expect(result.detail).toContain('DNS')
    expect(result.detail).not.toContain('secret')
  })
  it.each(['mysql', 'postgres'] as const)('固定 %s 语句通过 SQL 守卫，权限不足和空值均显式记录', async type => {
    let calls = 0
    const result = await readDatabase(type, async sql => {
      assertReadOnlySql(sql, type)
      calls++
      if (calls === 2) throw new Error('permission denied secret')
      return { columns: ['a'], rowCount: 1, rows: [[calls === 3 ? null : '90']], durationMs: 1, truncated: false }
    }, { metrics: { connected: 63 }, startedAt: '2026-02-05' })
    expect(calls).toBe(6)
    expect(result.findings[1].detail).toContain('+27')
    expect(result.findings[2].state).toBe('failed')
    expect(result.findings[3].state).toBe('unknown')
    expect(JSON.stringify(result)).not.toContain('secret')
  })
  it('Redis 仅提取数值和角色，不回显地址，内存无限制时不报健康', async () => {
    const result = await readRedis(async section => section === 'memory'
      ? 'used_memory:1024\r\nmaxmemory:0\r\nmem_fragmentation_ratio:1.02'
      : 'role:master\r\nconnected_slaves:1\r\nslave0:ip=private-host,port=6000,lag=36')
    expect(result.metrics.replication).toBe(36)
    expect(result.findings[2].state).toBe('unknown')
    expect(JSON.stringify(result)).not.toContain('private-host')
  })
})
