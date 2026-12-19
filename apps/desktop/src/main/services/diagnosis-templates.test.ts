import { describe, expect, it } from 'vitest'
import {
  groupTargets,
  findDiagnosisPlaybook,
  listDiagnosisPlaybooks,
  playbookRequires,
  resolveDiagnosisSteps
} from './diagnosis-templates'
import { assertReadOnlySql } from './sql-guard'

describe('诊断剧本定义', () => {
  it('剧本 ID 唯一且覆盖五种排查场景', () => {
    const playbooks = listDiagnosisPlaybooks()
    const ids = playbooks.map((item) => item.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids).toEqual(['adaptive-triage', 'host-db-slow', 'host-resource', 'db-lock', 'host-group'])
  })

  it('未知剧本返回 null', () => {
    expect(findDiagnosisPlaybook('not-exists')).toBeNull()
  })

  it('每个剧本都有步骤且与必需连接一致', () => {
    for (const summary of listDiagnosisPlaybooks()) {
      const playbook = findDiagnosisPlaybook(summary.id)
      expect(playbook).not.toBeNull()
      expect(playbook?.steps.length ?? 0).toBeGreaterThan(0)
      expect(playbook?.requires.length ?? 0).toBeGreaterThan(0)
      for (const step of playbook?.steps ?? []) {
        if (step.kind === 'sql') {
          expect(playbookRequires(playbook!, 'sql')).toBe(true)
        } else {
          expect(playbookRequires(playbook!, 'ssh')).toBe(true)
        }
      }
    }
  })

  it('所有固定 SQL 均通过只读守卫', () => {
    for (const summary of listDiagnosisPlaybooks()) {
      const playbook = findDiagnosisPlaybook(summary.id)
      for (const step of playbook?.steps ?? []) {
        if (step.kind !== 'sql' || !step.sql) continue
        for (const sql of Object.values(step.sql)) {
          expect(() => assertReadOnlySql(sql)).not.toThrow()
        }
      }
    }
  })

  it('日志步骤只使用固定来源', () => {
    const playbook = findDiagnosisPlaybook('host-resource')
    const logs = (playbook?.steps ?? []).filter((step) => step.kind === 'ssh-log')
    expect(logs.map((step) => step.logSource)).toEqual(['system', 'auth'])
  })

  it('按方言解析步骤：MySQL 保留连接容量，PostgreSQL 合并', () => {
    const playbook = findDiagnosisPlaybook('host-db-slow')!
    expect(resolveDiagnosisSteps(playbook, 'mysql').map((step) => step.id)).toEqual([
      'ssh-metrics',
      'ssh-log-system',
      'ssh-log-auth',
      'sql-db-status',
      'sql-db-capacity',
      'sql-db-activity',
      'sql-db-locks'
    ])
    expect(resolveDiagnosisSteps(playbook, 'postgres').map((step) => step.id)).toEqual([
      'ssh-metrics',
      'ssh-log-system',
      'ssh-log-auth',
      'sql-db-status',
      'sql-db-activity',
      'sql-db-locks'
    ])
    expect(resolveDiagnosisSteps(playbook, null).every((step) => step.kind !== 'sql')).toBe(true)
  })

  it('仅主机剧本不产生 SQL 步骤', () => {
    const playbook = findDiagnosisPlaybook('host-resource')!
    expect(resolveDiagnosisSteps(playbook, null)).toHaveLength(3)
    expect(resolveDiagnosisSteps(playbook, 'mysql').every((step) => step.kind === 'ssh-log' || step.kind === 'ssh-metrics')).toBe(true)
  })
})

it('多主机入口拒绝无效目标和含糊的连接参数', () => {
  for (const ids of [undefined, [], ['a'], 'ab', ['a', 'a'], ['a', ''], ['a', ' b'],
    ['a', null], ['a', 1], Array.from({ length: 9 }, (_, i) => String(i))]) {
    expect(() => groupTargets('host-group', { sshConnectionIds: ids })).toThrow()
  }
  const list = { sshConnectionIds: ['a', 'b'] }
  expect(() => groupTargets('host-resource', list)).toThrow()
  expect(() => groupTargets('host-group', { ...list, sshConnectionId: '' })).toThrow()
  expect(() => groupTargets('host-group', { ...list, sqlConnectionId: 'x' })).toThrow()
  expect(groupTargets('host-group', list)).toEqual(['a', 'b'])
})
