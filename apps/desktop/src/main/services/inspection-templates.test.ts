import { describe, expect, it } from 'vitest'
import {
  findInspectionTemplate,
  listInspectionTemplates,
  parseRedisInfoLines,
  toRedisReport
} from './inspection-templates'
import { assertReadOnlySql } from './sql-guard'

describe('inspection templates', () => {
  it('模板 id 唯一并覆盖四种连接类型', () => {
    const templates = listInspectionTemplates()
    const ids = templates.map((item) => item.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(new Set(templates.map((item) => item.type))).toEqual(
      new Set(['mysql', 'postgres', 'redis', 'ssh'])
    )
  })

  it('SQL 模板全部通过只读守卫', () => {
    const sqlTemplates = listInspectionTemplates()
      .map((item) => findInspectionTemplate(item.id))
      .filter((item) => item?.sql)

    expect(sqlTemplates.length).toBeGreaterThan(0)
    for (const template of sqlTemplates) {
      expect(() => assertReadOnlySql(template?.sql ?? '')).not.toThrow()
    }
  })

  it('Redis 模板只使用固定 INFO 分区', () => {
    const redisTemplates = listInspectionTemplates()
      .map((item) => findInspectionTemplate(item.id))
      .filter((item) => item?.type === 'redis')

    expect(redisTemplates.length).toBeGreaterThan(0)
    for (const template of redisTemplates) {
      expect(['memory', 'keyspace', 'replication']).toContain(template?.redisSection)
    }
    expect(findInspectionTemplate('not-exists')).toBeNull()
  })

  it('每个模板都有可执行定义', () => {
    for (const summary of listInspectionTemplates()) {
      const template = findInspectionTemplate(summary.id)
      expect(template).not.toBeNull()
      expect(
        Boolean(template?.sql || template?.redisSection || template?.type === 'ssh')
      ).toBe(true)
    }
  })

  it('解析 INFO 键值并跳过注释和空行', () => {
    const rows = parseRedisInfoLines('# Memory\r\nused_memory:1024\r\n\r\nmaxmemory:0')
    expect(rows).toEqual([
      ['used_memory', '1024'],
      ['maxmemory', '0']
    ])
  })

  it('keyspace 输出数据库维度列', () => {
    const report = toRedisReport(
      'keyspace',
      '# Keyspace\r\ndb0:keys=12,expires=3,avg_ttl=0\r\ndb1:keys=5,expires=0'
    )
    expect(report.columns).toEqual(['数据库', '键数量', '过期键'])
    expect(report.rows).toEqual([
      ['db0', '12', '3'],
      ['db1', '5', '0']
    ])
  })
})
