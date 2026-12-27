import { describe, expect, it } from 'vitest'
import { normalizePolicy } from './governance.model'
import {
  SESSION_GRANT_MAX_HITS,
  SessionApprovalStore,
  type CreateSessionGrantInput
} from './session-approval.store'

function baseInput(overrides: Partial<CreateSessionGrantInput> = {}): CreateSessionGrantInput {
  return {
    sessionId: 'sess-1',
    taskId: 'task-1',
    connectionId: 'conn-1',
    connectionName: 'test-web',
    env: 'test',
    fullTargetRevision: '["conn-1","ssh","10.0.0.1",22,"ops","","2026-01-01T00:00:00Z"]',
    category: 'file_write',
    finalRisk: 'medium',
    reversibility: 'auto',
    requiresProdConfirm: false,
    scopeFingerprint: 'scope-fp-1',
    taskPlanHash: 'a'.repeat(64),
    now: 1_000,
    ...overrides
  }
}

describe('144 SessionApprovalStore（M144-2 7 元组、maxHits=10、非不可逆与 8 类即刻失效）', () => {
  it('禁止对 prod、unknown 环境、high/critical、不可逆操作创建临时授权', () => {
    const store = new SessionApprovalStore()
    expect(store.canCreate(baseInput({ env: 'prod' }))).toBe(false)
    expect(store.canCreate(baseInput({ env: undefined }))).toBe(false)
    expect(store.canCreate(baseInput({ finalRisk: 'high' }))).toBe(false)
    expect(store.canCreate(baseInput({ finalRisk: 'critical' }))).toBe(false)
    expect(store.canCreate(baseInput({ reversibility: 'irreversible' }))).toBe(false)
    expect(store.canCreate(baseInput({ requiresProdConfirm: true }))).toBe(false)
    expect(store.canCreate(baseInput({ taskPlanHash: '' }))).toBe(false)
    expect(() => store.create(baseInput({ env: 'prod' }))).toThrow(/安全红线/)
  })

  it('7 元组任一维失配即不命中；低风险授权不能借用于中风险；命中满 maxHits=10 自动失效', () => {
    const store = new SessionApprovalStore()
    const lowGrant = store.create(baseInput({ finalRisk: 'low' }))
    expect(lowGrant.maxHits).toBe(SESSION_GRANT_MAX_HITS)

    // 低风险授权不能命中中风险操作（继承 maxRisk）
    const medAttempt = store.matchAndConsume({
      sessionId: 'sess-1',
      taskId: 'task-1',
      connectionId: 'conn-1',
      env: 'test',
      fullTargetRevision: lowGrant.fullTargetRevision,
      category: 'file_write',
      toolName: 'ops_file_apply',
      finalRisk: 'medium',
      reversibility: 'auto',
      requiresProdConfirm: false,
      scopeFingerprint: 'scope-fp-1',
      taskPlanHash: 'a'.repeat(64),
      now: 2_000
    })
    expect(medAttempt.matched).toBe(false)

    // 7 元组逐维失配
    const mismatches = [
      { sessionId: 'sess-2' },
      { taskId: 'task-2' },
      { connectionId: 'conn-2' },
      { fullTargetRevision: 'rev-changed' },
      { category: 'service_action' as const },
      { scopeFingerprint: 'scope-fp-2' },
      { taskPlanHash: 'b'.repeat(64) }
    ]
    for (const patch of mismatches) {
      const miss = store.matchAndConsume({
        sessionId: 'sess-1',
        taskId: 'task-1',
        connectionId: 'conn-1',
        env: 'test',
        fullTargetRevision: lowGrant.fullTargetRevision,
        category: 'file_write',
        toolName: 'ops_file_apply',
        finalRisk: 'low',
        reversibility: 'auto',
        requiresProdConfirm: false,
        scopeFingerprint: 'scope-fp-1',
        taskPlanHash: 'a'.repeat(64),
        now: 2_000,
        ...patch
      })
      expect(miss.matched).toBe(false)
    }

    // 连续命中 10 次后自动失效，第 11 次不再命中
    for (let i = 1; i <= SESSION_GRANT_MAX_HITS; i++) {
      const hit = store.matchAndConsume({
        sessionId: 'sess-1',
        taskId: 'task-1',
        connectionId: 'conn-1',
        env: 'test',
        fullTargetRevision: lowGrant.fullTargetRevision,
        category: 'file_write',
        toolName: 'ops_file_apply',
        finalRisk: 'low',
        reversibility: 'auto',
        requiresProdConfirm: false,
        scopeFingerprint: 'scope-fp-1',
        taskPlanHash: 'a'.repeat(64),
        now: 2_000 + i
      })
      expect(hit.matched).toBe(true)
      expect(hit.grant?.hitCount).toBe(i)
      expect(hit.exhausted).toBe(i === SESSION_GRANT_MAX_HITS)
    }
    expect(store.listForSession('sess-1', 5_000)).toHaveLength(0)
  })

  it('覆盖全部 8 类失效触发器（含 resolveEffectiveDeniedTools 联动策略收紧撤销）', () => {
    const store = new SessionApprovalStore()

    // 1. 任务结束
    store.create(baseInput({ taskId: 't1' }))
    expect(store.revokeByTask('t1')).toHaveLength(1)

    // 2. 作用域变化
    store.create(baseInput({ scopeFingerprint: 'fp-1' }))
    expect(store.revokeByScopeMismatch('sess-1', 'fp-2')).toHaveLength(1)

    // 3. 完整目标修订变化
    store.create(baseInput({ fullTargetRevision: 'rev-1' }))
    expect(store.revokeByRevisionMismatch('conn-1', 'rev-2')).toHaveLength(1)

    // 4. 任务级 taskPlanHash 变化（重规划）
    store.create(baseInput({ taskPlanHash: 'a'.repeat(64) }))
    expect(store.revokeByPlanHashMismatch('task-1', 'b'.repeat(64))).toHaveLength(1)

    // 5. TTL 过期
    store.create(baseInput({ now: 1_000, remainingTaskMs: 5_000 }))
    expect(store.pruneExpired(7_000)).toHaveLength(1)

    // 6. 治理策略收紧（R144-3：禁用 ops_sftp_write 通过 resolveEffectiveDeniedTools 联动失效 file_write）
    store.create(baseInput({ category: 'file_write' }))
    const tightened = normalizePolicy({ deniedWriteTools: ['ops_sftp_write'] })
    expect(store.revokeByDeniedTools(tightened)).toHaveLength(1)

    // 7. 用户手动撤销
    const g = store.create(baseInput())
    expect(store.revokeById('sess-1', g.grantId)).toHaveLength(1)

    // 8. 引擎停止/重启清空
    store.create(baseInput())
    expect(store.clearAll('engine_stopped')).toHaveLength(1)
    expect(store.listForSession('sess-1')).toHaveLength(0)
  })
})
