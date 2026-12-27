import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { AiApprovalRequest, ChangePreviewSummary, SessionApprovalGrantView } from '../../../../shared/api'

vi.mock('../../stores/workspace.store', () => ({
  useWorkspaceStore: { getState: () => ({ tabs: [], activeId: null }) }
}))
vi.mock('../../stores/connection.store', () => ({
  useConnectionStore: { getState: () => ({ items: [], loaded: true }) }
}))

import { AgentApprovalCard, type ApprovalCardItem } from './AgentApprovalCard'
import { SessionApprovalGrantsBar, formatGrantRemainingMinutes } from './SessionApprovalGrantsBar'
import { sanitizeApprovalsForPersist } from '../../stores/ai.store'

function makePreview(): ChangePreviewSummary {
  return {
    previewId: 'pv-card-1',
    planHash: 'a'.repeat(64),
    previewHash: 'b'.repeat(64),
    source: 'dry_run_135',
    tool: 'ops_file_apply',
    status: 'ready',
    expiresAt: Date.now() + 60_000,
    target: {
      connectionId: 'c-1',
      connectionName: 'test-web-01',
      env: 'test',
      targetRevision: '1234567890ab',
      resourceType: 'host_file',
      resourceId: '/home/ops/app.conf'
    },
    intentSummary: '更新测试机 app.conf 监听端口',
    changes: ['端口由 8080 调整为 8081'],
    diffs: [
      {
        kind: 'file',
        target: '/home/ops/app.conf',
        operation: 'update',
        unifiedDiff: '-listen 8080\n+listen 8081',
        truncated: false,
        untrusted: true
      }
    ],
    packageChanges: [],
    affectedServices: [],
    conflicts: [],
    warnings: [],
    verification: { mode: 'automated', checks: ['回读 SHA-256 哈希'] },
    rollback: { supported: true, automatic: false, backupWillBeCreated: true, summary: '写前备份可恢复' },
    evidenceRef: 'preview:card-1'
  }
}

function makeRequest(overrides: Partial<AiApprovalRequest> = {}): AiApprovalRequest {
  const preview = makePreview()
  return {
    id: 'appr-card-1',
    title: '修改 app.conf 配置',
    kind: 'edit',
    risk: 'medium',
    env: 'test',
    expiresAt: Date.now() + 45_000,
    planHash: preview.planHash,
    actionHash: 'c'.repeat(64),
    toolName: 'ops_file_apply',
    category: 'file_write',
    preview,
    target: {
      connectionId: 'c-1',
      connectionName: 'test-web-01',
      env: 'test',
      hostSummary: '10.0.0.12:22',
      workdir: '/home/ops'
    },
    assessment: {
      staticRisk: 'medium',
      aiRisk: 'medium',
      finalRisk: 'medium',
      elevatedByStaticRule: false,
      aiSource: 'heuristic_fallback',
      intentSummary: '更新测试机 app.conf 监听端口',
      reasons: ['按 ops_file_apply 确定性基线定级为 medium'],
      impactScope: '目标：test-web-01（测试环境）',
      precheckSummary: '预演与前置检查已通过',
      rollbackStrategy: '写前备份可恢复',
      verifyStrategy: '回读 SHA-256 哈希',
      saferAlternatives: ['可先使用 ops_file_diff 仅查看差异'],
      reversibility: 'auto',
      matchedRules: []
    },
    sessionGrantEligible: true,
    sessionGrantScopeLabel: '仅限当前任务 · test-web-01 · 文件 / 配置变更 · 最多 10 次',
    options: [
      { optionId: 'allow_once', name: '允许一次', kind: 'allow_once' },
      { optionId: 'allow_session', name: '本次对话允许', kind: 'allow_session' },
      { optionId: 'reject_once', name: '拒绝', kind: 'reject_once' }
    ],
    ...overrides
  }
}

describe('144 AgentApprovalCard、SessionApprovalGrantsBar 与持久化清洗单测', () => {
  it('复用 ChangePreviewBlock，诚实显示 heuristic_fallback 标题，并正确渲染低/中风险四按钮', () => {
    const req = makeRequest()
    const html = renderToStaticMarkup(
      <AgentApprovalCard item={{ kind: 'pending', approvalId: req.id, request: req }} canRevise />
    )
    expect(html).toContain('data-approval-card="pending"')
    expect(html).toContain('data-change-preview="pv-card-1"')
    expect(html).toContain('确定性规则与预演风险评估')
    expect(html).not.toContain('AI 风险评估（确定性规则复核）')
    expect(html).toContain('允许一次')
    expect(html).toContain('本次对话允许')
    expect(html).toContain('退回修改')
    expect(html).toContain('拒绝 (Esc)')
  })

  it('critical 与生产环境强制展示二次确认、隐藏本次对话允许、显示静态抬升提示，且 aiSource=model 显示 AI 标题', () => {
    const req = makeRequest({
      risk: 'critical',
      env: 'prod',
      requiresProdConfirm: true,
      sessionGrantEligible: false,
      assessment: {
        ...makeRequest().assessment!,
        staticRisk: 'critical',
        aiRisk: 'low',
        finalRisk: 'critical',
        elevatedByStaticRule: true,
        aiSource: 'model',
        reversibility: 'irreversible'
      },
      options: [
        { optionId: 'allow_once', name: '允许一次', kind: 'allow_once' },
        { optionId: 'reject_once', name: '拒绝', kind: 'reject_once' }
      ]
    })
    const html = renderToStaticMarkup(
      <AgentApprovalCard item={{ kind: 'pending', approvalId: req.id, request: req }} canRevise />
    )
    expect(html).toContain('极高风险')
    expect(html).toContain('AI 风险评估（确定性规则复核）')
    expect(html).toContain('确定性安全策略已将风险定级为【极高风险】（高于 AI 评估【低风险】）')
    expect(html).toContain('不可自动回滚 · 禁止记住授权')
    expect(html).toContain('我已核对生产环境目标主机、完整操作内容、影响范围与回滚/验证条件')
    expect(html).not.toContain('本次对话允许')
  })

  it('倒计时 ≤ 1s 时前端禁用允许按钮并展示即将超时提示', () => {
    const req = makeRequest({ expiresAt: Date.now() + 400 })
    const html = renderToStaticMarkup(
      <AgentApprovalCard item={{ kind: 'pending', approvalId: req.id, request: req }} />
    )
    expect(html).toContain('即将超时…')
    expect(html).toContain('disabled=""')
  })

  it('hard_blocked 卡片无任何允许按钮；auto_allowed_session 显示命中次数与撤销按钮', () => {
    const blockedHtml = renderToStaticMarkup(
      <AgentApprovalCard
        item={{
          kind: 'blocked',
          approvalId: 'blk-1',
          title: '全盘删除拦截',
          category: 'terminal_script',
          ruleId: 'hb.destructive.find_delete',
          reason: '检测到 find / -delete，已硬拒绝',
          saferAlternatives: ['使用 ops_storage_scan'],
          blockedAt: Date.now()
        }}
      />
    )
    expect(blockedHtml).toContain('data-approval-card="blocked"')
    expect(blockedHtml).toContain('已硬拦截 · 零执行')
    expect(blockedHtml).toContain('hb.destructive.find_delete')
    expect(blockedHtml).not.toContain('允许一次')
    expect(blockedHtml).not.toContain('本次对话允许')

    const autoHtml = renderToStaticMarkup(
      <AgentApprovalCard
        item={{
          kind: 'resolved',
          approvalId: 'auto-1',
          title: '更新 app.conf',
          category: 'file_write',
          finalRisk: 'medium',
          level: 'session',
          autoMatched: true,
          grantId: 'g-1',
          hitCount: 3,
          maxHits: 10,
          resolvedAt: Date.now()
        }}
        grantActive
        onRevokeGrant={() => {}}
      />
    )
    expect(autoHtml).toContain('data-approval-card="auto_allowed_session"')
    expect(autoHtml).toContain('命中本次对话允许（3/10）')
    expect(autoHtml).toContain('撤销授权')
  })

  it('SessionApprovalGrantsBar 展示数量与全部撤销，formatGrantRemainingMinutes 正确格式化剩余分钟', () => {
    const now = 100_000
    expect(formatGrantRemainingMinutes(now + 30_000, now)).toBe('剩余 <1 分钟')
    expect(formatGrantRemainingMinutes(now + 5 * 60_000, now)).toBe('剩余 5 分钟')
    expect(formatGrantRemainingMinutes(now - 1, now)).toBe('已到期')

    const grant: SessionApprovalGrantView = {
      grantId: 'g-1',
      sessionId: 's-1',
      taskId: 't-1',
      connectionId: 'c-1',
      connectionName: 'test-web-01',
      env: 'test',
      fullTargetRevision: 'rev-1',
      category: 'file_write',
      categoryLabel: '文件 / 配置变更',
      maxRisk: 'medium',
      taskPlanHash: 'a'.repeat(64),
      createdAt: now,
      expiresAt: now + 10 * 60_000,
      hitCount: 2,
      maxHits: 10
    }
    const html = renderToStaticMarkup(
      <SessionApprovalGrantsBar grants={[grant]} onRevoke={() => {}} onRevokeAll={() => {}} />
    )
    expect(html).toContain('当前任务已临时授权 1 项')
    expect(html).toContain('全部撤销')
  })

  it('M144-7：sanitizeApprovalsForPersist 丢弃 pending、大段脚本/diff 与反馈原文，仅留脱敏最小终态回执', () => {
    const req = makeRequest()
    const items: ApprovalCardItem[] = [
      { kind: 'pending', approvalId: 'p-1', request: req },
      {
        kind: 'resolved',
        approvalId: 'r-1',
        title: '更新配置',
        toolName: 'ops_file_apply',
        category: 'file_write',
        finalRisk: 'medium',
        level: 'revise',
        reviseFeedback: '私密反馈原文不应入 localStorage',
        resolvedAt: 123456
      },
      {
        kind: 'blocked',
        approvalId: 'b-1',
        title: '硬拦截',
        toolName: 'ops_ssh_run_script',
        category: 'terminal_script',
        ruleId: 'hb.destructive.rm_root',
        reason: '详细原因不应落盘',
        blockedAt: 123457
      }
    ]
    const persisted = sanitizeApprovalsForPersist(items)
    expect(persisted).toHaveLength(2)
    const serialized = JSON.stringify(persisted)
    expect(serialized).not.toContain('p-1')
    expect(serialized).not.toContain('私密反馈原文')
    expect(serialized).not.toContain('listen 8081')
    expect(serialized).not.toContain('详细原因不应落盘')
    expect(persisted?.[0]).toEqual({
      approvalId: 'r-1',
      title: '更新配置',
      toolName: 'ops_file_apply',
      category: 'file_write',
      finalRisk: 'medium',
      level: 'revise',
      resolvedAt: 123456
    })
    expect(persisted?.[1]).toEqual({
      approvalId: 'b-1',
      title: '硬拦截',
      toolName: 'ops_ssh_run_script',
      category: 'terminal_script',
      finalRisk: 'critical',
      level: 'hard_blocked',
      ruleId: 'hb.destructive.rm_root',
      resolvedAt: 123457
    })
  })
})
