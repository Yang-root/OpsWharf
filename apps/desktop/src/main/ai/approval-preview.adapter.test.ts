import { describe, expect, it } from 'vitest'
import type { ChangePreviewSummary } from '../../shared/api'
import {
  computeApprovalActionHash,
  ensureChangePreviewSummary,
  validateChangePreviewForApproval
} from './approval-preview.adapter'

const HASH_A = 'a'.repeat(64)
const HASH_B = 'b'.repeat(64)

function makeSummary(overrides: Partial<ChangePreviewSummary> = {}): ChangePreviewSummary {
  return {
    previewId: 'pv-1',
    planHash: HASH_A,
    previewHash: HASH_A,
    source: 'dry_run_135',
    tool: 'ops_file_apply',
    status: 'ready',
    intentSummary: '修改 nginx 站点配置',
    target: {
      connectionId: 'c1',
      connectionName: 'test-host',
      env: 'test',
      resourceType: 'host_file',
      resourceId: '/home/ops/app.conf'
    },
    changes: ['更新 listen 端口'],
    diffs: [
      {
        kind: 'file',
        target: '/home/ops/app.conf',
        operation: 'update',
        unifiedDiff: '-listen 80;\n+listen 8080;',
        truncated: false,
        untrusted: true
      }
    ],
    packageChanges: [],
    affectedServices: [],
    conflicts: [],
    warnings: [],
    verification: { mode: 'automated', checks: ['回读 SHA-256'] },
    rollback: { supported: true, automatic: false, backupWillBeCreated: true, summary: '写前备份可恢复' },
    evidenceRef: 'preview:1',
    expiresAt: Date.now() + 60_000,
    ...overrides
  }
}

describe('144 approval-preview.adapter（R144-1 唯一 ChangePreviewSummary 与 actionHash）', () => {
  it('校验 135 ChangePreviewSummary：过期、blocking 冲突与 planHash 漂移均拦截', () => {
    const valid = makeSummary()
    expect(validateChangePreviewForApproval(valid, { expectedPlanHash: HASH_A }).valid).toBe(true)

    const expired = makeSummary({ expiresAt: Date.now() - 10 })
    expect(validateChangePreviewForApproval(expired).valid).toBe(false)

    const blocking = makeSummary({
      conflicts: [{ code: 'port_conflict', severity: 'blocking', message: '端口冲突', suggestion: '更换端口' }]
    })
    expect(validateChangePreviewForApproval(blocking).valid).toBe(false)

    const warningOnly = makeSummary({
      conflicts: [{ code: 'lock_busy', severity: 'warning', message: '注意负载', suggestion: '观察' }]
    })
    expect(validateChangePreviewForApproval(warningOnly).valid).toBe(true)

    expect(validateChangePreviewForApproval(valid, { expectedPlanHash: HASH_B }).valid).toBe(false)
    expect(validateChangePreviewForApproval(valid, { contextPlanHash: HASH_B }).valid).toBe(false)
  })

  it('R144-1：旧工具回退适配产出符合 135 结构的 ChangePreviewSummary（source: tool_preview + 单条 untrusted: true 的 ChangeDiffItem）并脱敏', () => {
    const adapted = ensureChangePreviewSummary({
      toolName: 'ops_mysql_write',
      title: '更新配置表',
      detail: 'UPDATE cfg SET token="secret_canary_999" WHERE id=1',
      planHash: HASH_A,
      connectionId: 'db-1',
      connectionName: 'test-db',
      env: 'test',
      fullTargetRevision: 'rev-1234567890abcdef'
    })
    expect(adapted.source).toBe('tool_preview')
    expect(adapted.status).toBe('ready')
    expect(adapted.planHash).toBe(HASH_A)
    expect(adapted.diffs).toHaveLength(1)
    expect(adapted.diffs[0].untrusted).toBe(true)
    expect(adapted.diffs[0].kind).toBe('sql')
    expect(adapted.diffs[0].contentPreview).not.toContain('secret_canary_999')
    // ChangePreviewSummary 上不自造 actionHash 字段
    expect('actionHash' in adapted).toBe(false)
  })

  it('computeApprovalActionHash 产出 64 位 hex，且任意目标/修订/参数变化导致指纹变化', () => {
    const base = computeApprovalActionHash({
      toolName: 'ops_file_apply',
      connectionIds: ['c1'],
      fullTargetRevision: 'rev-1',
      params: { path: '/home/ops/a.conf', content: 'v1' },
      previewPlanHash: HASH_A
    })
    expect(base).toMatch(/^[a-f0-9]{64}$/)

    const changedRev = computeApprovalActionHash({
      toolName: 'ops_file_apply',
      connectionIds: ['c1'],
      fullTargetRevision: 'rev-2',
      params: { path: '/home/ops/a.conf', content: 'v1' },
      previewPlanHash: HASH_A
    })
    const changedContent = computeApprovalActionHash({
      toolName: 'ops_file_apply',
      connectionIds: ['c1'],
      fullTargetRevision: 'rev-1',
      params: { path: '/home/ops/a.conf', content: 'v2' },
      previewPlanHash: HASH_A
    })
    expect(changedRev).not.toBe(base)
    expect(changedContent).not.toBe(base)
  })
})
