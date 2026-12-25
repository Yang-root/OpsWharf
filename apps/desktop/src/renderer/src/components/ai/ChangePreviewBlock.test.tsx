import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { AiApprovalRequest, ChangePreviewSummary } from '../../../../shared/api'

vi.mock('../../stores/ai.store', () => ({
  useAiStore: vi.fn()
}))

import { ChangePreviewBlock } from './ChangePreviewBlock'
import { ApprovalDialog } from './ApprovalDialog'

function makeSummary(overrides: Partial<ChangePreviewSummary> = {}): ChangePreviewSummary {
  return {
    previewId: 'prev-ui-1',
    planHash: 'a'.repeat(64),
    previewHash: 'b'.repeat(64),
    source: 'dry_run_135',
    tool: 'ops_sftp_write',
    status: 'ready',
    expiresAt: Date.now() + 120_000,
    target: {
      connectionId: 'ssh-prod-1',
      connectionName: 'prod-web-01',
      env: 'prod',
      targetRevision: '1234567890ab',
      resourceType: 'host_file',
      resourceId: '/etc/nginx/conf.d/app.conf'
    },
    intentSummary: '更新生产 Nginx 路由配置',
    changes: ['覆盖前自动备份原配置文件', '写后回读 SHA-256 哈希核验'],
    diffs: [
      {
        kind: 'config',
        target: '/etc/nginx/conf.d/app.conf',
        operation: 'update',
        unifiedDiff: '-proxy_pass http://127.0.0.1:8080;\n+proxy_pass http://127.0.0.1:8081;',
        truncated: true,
        untrusted: true
      }
    ],
    packageChanges: [
      { manager: 'apt', name: 'nginx', action: 'upgrade', currentVersion: '1.24.0', targetVersion: '1.26.2' }
    ],
    affectedServices: [
      { name: 'nginx.service', kind: 'systemd', expectedImpact: 'reload', mayInterruptTraffic: true }
    ],
    conflicts: [
      {
        code: 'file_conflict',
        severity: 'warning',
        message: '目标文件已存在，将覆盖写入',
        suggestion: '已启用写前备份，如需恢复可调用 ops_file_restore'
      }
    ],
    verification: { mode: 'automated', checks: ['nginx -t 语法校验', 'HTTP 200 探活'] },
    rollback: {
      supported: false,
      automatic: false,
      backupWillBeCreated: true,
      summary: '可通过写前备份手动恢复原文件'
    },
    warnings: ['生产环境变更建议避开高峰期'],
    evidenceRef: 'preview:22222222-2222-2222-2222-222222222222',
    ...overrides
  }
}

describe('ChangePreviewBlock 与 ApprovalDialog 渲染单测（M135-7 / 建议 #3）', () => {
  it('ChangePreviewBlock 完整渲染目标修订、变更要点、受影响服务、包变化、不可信 diff、提醒与回滚标签', () => {
    const summary = makeSummary()
    const html = renderToStaticMarkup(<ChangePreviewBlock preview={summary} />)

    expect(html).toContain('data-change-preview="prev-ui-1"')
    expect(html).toContain('prod-web-01')
    expect(html).toContain('生产')
    expect(html).toContain('修订 1234567890ab')
    expect(html).toContain('/etc/nginx/conf.d/app.conf')
    expect(html).toContain('更新生产 Nginx 路由配置')
    expect(html).toContain('覆盖前自动备份原配置文件')
    expect(html).toContain('nginx.service')
    expect(html).toContain('可能影响流量')
    expect(html).toContain('1.24.0')
    expect(html).toContain('1.26.2')
    expect(html).toContain('远端数据仅作展示')
    expect(html).toContain('已截断')
    expect(html).toContain('proxy_pass http://127.0.0.1:8081;')
    expect(html).toContain('[提醒 · file_conflict]')
    expect(html).toContain('生产环境变更建议避开高峰期')
    expect(html).toContain('nginx -t 语法校验')
    expect(html).toContain('不可自动回滚')
    expect(html).toContain('写前备份')

    // compact 模式（供 144 卡片复用）默认折叠 diff 且使用紧凑内边距
    const compactHtml = renderToStaticMarkup(<ChangePreviewBlock preview={summary} compact />)
    expect(compactHtml).toContain('p-2.5')
    expect(compactHtml).not.toContain('<details open=""')
  })

  it('ApprovalDialog 在存在 request.preview 时渲染 ChangePreviewBlock 并同时展示 planHash 与 previewHash；缺省时回退 detail', () => {
    const summary = makeSummary()
    const reqWithPreview: AiApprovalRequest = {
      id: 'appr-ui-1',
      kind: 'edit',
      title: '更新 Nginx 配置',
      detail: 'fallback detail text',
      env: 'prod',
      risk: 'high',
      requiresProdConfirm: true,
      planHash: summary.planHash,
      preview: summary,
      options: [{ optionId: 'allow', name: '允许', kind: 'allow_once' }]
    }
    const htmlPreview = renderToStaticMarkup(<ApprovalDialog request={reqWithPreview} respond={async () => {}} />)
    expect(htmlPreview).toContain('data-change-preview="prev-ui-1"')
    expect(htmlPreview).toContain(`计划 ${summary.planHash}`)
    expect(htmlPreview).toContain(`预演基线 ${summary.previewHash}`)
    expect(htmlPreview).not.toContain('fallback detail text')
    expect(htmlPreview).toContain('我已核对生产环境目标、影响范围与恢复条件')

    const reqFallback: AiApprovalRequest = {
      id: 'appr-ui-2',
      kind: 'execute',
      title: '旧版纯文本审批',
      detail: 'legacy-sql-preview: UPDATE t SET a=1',
      env: 'test',
      risk: 'medium',
      options: [{ optionId: 'allow', name: '允许', kind: 'allow_once' }]
    }
    const htmlFallback = renderToStaticMarkup(<ApprovalDialog request={reqFallback} respond={async () => {}} />)
    expect(htmlFallback).not.toContain('data-change-preview=')
    expect(htmlFallback).toContain('legacy-sql-preview: UPDATE t SET a=1')
  })
})
