import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StoredConnection } from '../../models/connection.repository'
import { WRITE_TOOLS } from '../../../shared/contracts/write-tools'
import type { AgentApprovalInput } from './tools/context'

const mocks = vi.hoisted(() => ({
  connections: [] as StoredConnection[],
  prepareServiceAction: vi.fn(),
  releaseServiceActionPreview: vi.fn(),
  executeServiceAction: vi.fn(),
  getServiceStatus: vi.fn(),
  maintainHost: vi.fn(),
  peekDeploymentPlan: vi.fn(),
  getLlmDeployRecord: vi.fn(),
  loadCluster: vi.fn(),
  resolveSshTarget: vi.fn()
}))

vi.mock('electron', () => ({
  app: { getPath: () => process.env.TEMP ?? '.' },
  BrowserWindow: { getAllWindows: () => [] }
}))

vi.mock('../../models/connection.repository', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../models/connection.repository')>()),
  readConnections: vi.fn(async () => mocks.connections)
}))

vi.mock('../../services/service.service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/service.service')>()),
  prepareServiceAction: (...args: unknown[]) => mocks.prepareServiceAction(...args),
  releaseServiceActionPreview: (...args: unknown[]) => mocks.releaseServiceActionPreview(...args),
  executeServiceAction: (...args: unknown[]) => mocks.executeServiceAction(...args),
  getServiceStatus: (...args: unknown[]) => mocks.getServiceStatus(...args)
}))

vi.mock('../../services/ssh-maintenance', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/ssh-maintenance')>()),
  maintainHost: (...args: unknown[]) => mocks.maintainHost(...args)
}))

vi.mock('../../services/deployment-plan.service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/deployment-plan.service')>()),
  peekDeploymentPlan: (...args: unknown[]) => mocks.peekDeploymentPlan(...args)
}))

vi.mock('../../models/llm-deploy.repository', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../models/llm-deploy.repository')>()),
  getLlmDeployRecord: (...args: unknown[]) => mocks.getLlmDeployRecord(...args)
}))

vi.mock('../../models/kube.repository', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../models/kube.repository')>()),
  loadCluster: (...args: unknown[]) => mocks.loadCluster(...args)
}))

vi.mock('../../services/ssh.service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/ssh.service')>()),
  resolveSshTarget: (...args: unknown[]) => mocks.resolveSshTarget(...args)
}))

import { createOpsTools } from './tools'
import { createToolContext } from './tools/context'
import {
  clearChangePreviewCache,
  PREVIEWABLE_WRITE_TOOLS,
  setChangePreviewHardBlockHook
} from '../../services/change-preview.service'
import { isApprovalPreviewValid } from '../engine'
import { buildConflict, PreApprovalBlockedError } from '../../services/change-preview.model'

function makeConn(overrides: Partial<StoredConnection> = {}): StoredConnection {
  return {
    id: 'ssh-1',
    name: 'prod-web',
    type: 'ssh',
    host: '10.0.0.10',
    port: 22,
    username: 'ops',
    database: '',
    env: 'prod',
    readonly: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides
  }
}

describe('135 端到端链路、40/40 覆盖与 P1–P4 评审回归', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    clearChangePreviewCache()
    mocks.connections = [makeConn()]
    mocks.resolveSshTarget.mockResolvedValue({ connection: mocks.connections[0], target: {} })
  })

  afterEach(() => {
    clearChangePreviewCache()
    setChangePreviewHardBlockHook(null)
  })

  it('P1 E2E：ops_change_preview planHash === 写工具 requestApproval.planHash === preview.planHash，审批等待期篡改连接或基线时锁内 verifyBeforeCommit 100% 阻断', async () => {
    const controller = new AbortController()
    const approvalRequests: AgentApprovalInput[] = []
    let tamperMode: 'none' | 'connection' | 'baseline' = 'none'

    mocks.prepareServiceAction.mockImplementation(async () => ({
      previewId: 'svc-e2e-1',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      connectionId: 'ssh-1',
      connectionName: 'prod-web',
      env: 'prod',
      unit: 'nginx.service',
      action: 'restart',
      currentState: 'active'
    }))
    mocks.getServiceStatus.mockImplementation(async () => ({
      state: tamperMode === 'baseline' ? 'inactive' : 'active'
    }))
    mocks.executeServiceAction.mockResolvedValue({
      ok: true,
      message: '已重启 nginx.service',
      status: { state: 'active' }
    })

    const tools = createOpsTools({
      scope: () => new Set(['ssh-1']),
      scopeRevision: () => '2026-01-01T00:00:00.000Z',
      taskId: () => 'task-p1-e2e',
      taskSignal: () => controller.signal,
      audit: vi.fn(),
      requestApproval: async (req) => {
        approvalRequests.push(req)
        if (tamperMode === 'connection') {
          mocks.connections = [makeConn({ host: '10.0.0.250' })]
        }
        return true
      }
    })
    const previewTool = tools.find((t) => t.name === 'ops_change_preview')!
    const svcTool = tools.find((t) => t.name === 'ops_service_action')!

    // 1. 正常预演 → 写工具审批 → 三哈希完全一致且顺利执行
    const p1 = (await previewTool.handler({
      tool: 'ops_service_action',
      params: { connectionId: 'ssh-1', unit: 'nginx.service', action: 'restart' }
    })) as { planHash: string; previewHash: string; status: string }
    expect(p1.status).toBe('ready')

    const execRes = await svcTool.handler({ connectionId: 'ssh-1', unit: 'nginx.service', action: 'restart' })
    expect(execRes).toMatchObject({ ok: true })
    expect(approvalRequests).toHaveLength(1)
    expect(approvalRequests[0].planHash).toBe(p1.planHash)
    expect(approvalRequests[0].preview?.planHash).toBe(p1.planHash)
    expect(approvalRequests[0].preview?.previewHash).toBe(p1.previewHash)
    expect(mocks.executeServiceAction).toHaveBeenCalledTimes(1)

    // 2. 审批等待期间篡改目标连接 host -> 锁内 verifyBeforeCommit 100% 阻断写入
    mocks.executeServiceAction.mockClear()
    tamperMode = 'connection'
    await previewTool.handler({
      tool: 'ops_service_action',
      params: { connectionId: 'ssh-1', unit: 'nginx.service', action: 'restart' }
    })
    await expect(
      svcTool.handler({ connectionId: 'ssh-1', unit: 'nginx.service', action: 'restart' })
    ).rejects.toThrow(/revision_mismatch/)
    expect(mocks.executeServiceAction).not.toHaveBeenCalled()

    // 3. 审批等待期间远端基线状态漂移（active -> inactive）-> 锁内 verifyBeforeCommit 100% 阻断写入
    mocks.connections = [makeConn()]
    tamperMode = 'baseline'
    await previewTool.handler({
      tool: 'ops_service_action',
      params: { connectionId: 'ssh-1', unit: 'nginx.service', action: 'restart' }
    })
    await expect(
      svcTool.handler({ connectionId: 'ssh-1', unit: 'nginx.service', action: 'restart' })
    ).rejects.toThrow(/resource_drift/)
    expect(mocks.executeServiceAction).not.toHaveBeenCalled()

    // 4. 预演判定 exact noop -> 写工具经 guardedWrite 直接短路，不触发审批也不执行写入
    tamperMode = 'none'
    approvalRequests.length = 0
    mocks.prepareServiceAction.mockResolvedValueOnce({
      previewId: 'svc-e2e-noop',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      connectionId: 'ssh-1',
      connectionName: 'prod-web',
      env: 'prod',
      unit: 'nginx.service',
      action: 'start',
      currentState: 'active'
    })
    const noopPreview = (await previewTool.handler({
      tool: 'ops_service_action',
      params: { connectionId: 'ssh-1', unit: 'nginx.service', action: 'start' }
    })) as { status: string }
    expect(noopPreview.status).toBe('noop')
    const noopReceipt = await svcTool.handler({ connectionId: 'ssh-1', unit: 'nginx.service', action: 'start' })
    expect(noopReceipt).toMatchObject({ status: 'unchanged', alreadySatisfied: true, noop: true, ok: true, verified: true })
    expect(approvalRequests).toHaveLength(0)
    expect(mocks.executeServiceAction).not.toHaveBeenCalled()
  })

  it('P2 40/40 覆盖强断言：全部 40 个 WRITE_TOOLS 均纳入预演清单并通过统一写通道注入冻结 ChangePreviewSummary 与 64 位权威 planHash', async () => {
    expect(WRITE_TOOLS).toHaveLength(40)
    expect(PREVIEWABLE_WRITE_TOOLS).toHaveLength(40)

    const tools = createOpsTools({
      scope: () => new Set(['ssh-1']),
      scopeRevision: () => '2026-01-01T00:00:00.000Z',
      taskId: () => 'task-40-of-40',
      taskSignal: () => new AbortController().signal,
      audit: vi.fn(),
      requestApproval: async () => false
    })
    const registeredWrites = tools.filter((t) => t.write === true).map((t) => t.name)
    expect(registeredWrites).toHaveLength(40)
    expect(new Set(registeredWrites)).toEqual(new Set(WRITE_TOOLS.map((w) => w.name)))
    expect(new Set(PREVIEWABLE_WRITE_TOOLS)).toEqual(new Set(registeredWrites))

    // 验证全部 40/40 写工具经 createToolContext 统一审批包装均自动产出冻结 ChangePreviewSummary 与 64 位 hex planHash
    const captured = new Map<string, AgentApprovalInput>()
    const wrapSignal = new AbortController().signal
    const ctx = createToolContext({
      scope: () => new Set(['ssh-1']),
      scopeRevision: () => '2026-01-01T00:00:00.000Z',
      taskId: () => 'task-40-wrap',
      taskSignal: () => wrapSignal,
      audit: vi.fn(),
      requestApproval: async (req) => {
        captured.set(req.title, req)
        return false
      }
    })

    for (const meta of WRITE_TOOLS) {
      const wrapped = ctx.guardedWrite(meta.name, async (_input, mark) => {
        const ok = await ctx.options.requestApproval({
          connectionId: 'ssh-1',
          title: meta.name,
          detail: `执行 ${meta.name}`,
          deploymentEnv: 'prod'
        })
        mark(ok ? 'allowed' : 'denied')
        return { ok: false }
      })
      await wrapped({ connectionId: 'ssh-1' })
      const req = captured.get(meta.name)
      expect(req, `缺少写工具 ${meta.name} 的审批拦截`).toBeDefined()
      expect(req!.planHash, `${meta.name} 缺少 64 位 planHash`).toMatch(/^[a-f0-9]{64}$/)
      expect(req!.preview, `${meta.name} 缺少 ChangePreviewSummary`).toBeDefined()
      expect(req!.preview!.tool).toBe(meta.name)
      expect(req!.preview!.status).toBe('ready')
      expect(req!.preview!.planHash).toBe(req!.planHash)
      expect(req!.preview!.previewHash).toMatch(/^[a-f0-9]{64}$/)
      expect(req!.preview!.target.targetRevision).toMatch(/^[a-f0-9]{12}$/)
    }
    expect(captured.size).toBe(40)
  })

  it('P2 补齐 5 个写路径精确 noop 短路：ops_file_restore / ops_env_init_apply / ops_llm_stop / ops_llm_uninstall / ops_k8s_cluster_import', async () => {
    const requestApproval = vi.fn(async () => true)
    const noopSignal = new AbortController().signal
    const tools = createOpsTools({
      scope: () => new Set(['ssh-1']),
      scopeRevision: () => '2026-01-01T00:00:00.000Z',
      taskId: () => 'task-p2-noops',
      taskSignal: () => noopSignal,
      audit: vi.fn(),
      requestApproval
    })
    const call = (name: string, input: Record<string, unknown>) =>
      tools.find((t) => t.name === name)!.handler(input)

    // 1. 必改项 1：ops_file_restore 严格按 ssh-maintenance.py 协议 { op: 'read' } -> { before: targetHash } 判 noop，绝不发 { op: 'restore' }
    const targetHash = 'a'.repeat(64)
    const afterHash = 'b'.repeat(64)
    mocks.maintainHost.mockResolvedValueOnce({
      name: 'prod-web',
      env: 'prod',
      evidenceRef: 'ssh:11111111-1111-1111-1111-111111111111',
      data: { before: targetHash, mode: '0o600', text: 'port=8080', matches: 1, truncated: false, suspicious: false }
    })
    const restoreRes = await call('ops_file_restore', {
      connectionId: 'ssh-1',
      path: '/home/ops/app.conf',
      before: targetHash,
      after: afterHash
    })
    expect(restoreRes).toMatchObject({ status: 'unchanged', alreadySatisfied: true, noop: true, ok: true, verified: true })
    expect(mocks.maintainHost).toHaveBeenCalledTimes(1)
    expect(mocks.maintainHost.mock.calls[0][1]).toEqual({ op: 'read', path: '/home/ops/app.conf' })

    // 同步验证 ops_change_preview 对 ops_file_restore 同样依据 readRes.data.before 返回 status: 'noop' 且不发 restore
    mocks.maintainHost.mockClear()
    mocks.maintainHost.mockResolvedValueOnce({
      name: 'prod-web',
      env: 'prod',
      evidenceRef: 'ssh:33333333-3333-3333-3333-333333333333',
      data: { before: targetHash, mode: '0o600', text: 'port=8080', matches: 1, truncated: false, suspicious: false }
    })
    const restorePreview = (await call('ops_change_preview', {
      tool: 'ops_file_restore',
      params: { connectionId: 'ssh-1', path: '/home/ops/app.conf', before: targetHash, after: afterHash }
    })) as { status: string; idempotency: { alreadySatisfied: boolean; confidence: string } }
    expect(restorePreview.status).toBe('noop')
    expect(restorePreview.idempotency.alreadySatisfied).toBe(true)
    expect(restorePreview.idempotency.confidence).toBe('exact')
    expect(mocks.maintainHost).toHaveBeenCalledTimes(1)
    expect(mocks.maintainHost.mock.calls[0][1]).toEqual({ op: 'read', path: '/home/ops/app.conf' })

    // 2. ops_env_init_apply：dockerInitSatisfied === true -> noop
    const envPlanHash = 'c'.repeat(64)
    mocks.peekDeploymentPlan.mockReturnValueOnce({
      plan: {
        kind: 'docker-init',
        planId: 'plan-env-1',
        planHash: envPlanHash,
        connectionId: 'ssh-1',
        env: 'prod',
        connectionName: 'prod-web',
        expiresAt: Date.now() + 60_000
      },
      dockerInitSatisfied: true
    })
    const envRes = await call('ops_env_init_apply', {
      connectionId: 'ssh-1',
      planId: 'plan-env-1',
      planHash: envPlanHash
    })
    expect(envRes).toMatchObject({ status: 'unchanged', alreadySatisfied: true, noop: true, ok: true, verified: true })

    // 3. ops_llm_stop：服务已处于 stopped -> noop
    mocks.getLlmDeployRecord.mockResolvedValueOnce({
      deployId: 'llm-1',
      connectionId: 'ssh-1',
      serviceName: 'qwen-local',
      deployStatus: 'stopped'
    })
    const llmStopRes = await call('ops_llm_stop', { connectionId: 'ssh-1', deployId: 'llm-1' })
    expect(llmStopRes).toMatchObject({ status: 'unchanged', alreadySatisfied: true, noop: true, ok: true, verified: true })

    // 4. ops_llm_uninstall：服务已处于 uninstalled -> noop
    mocks.getLlmDeployRecord.mockResolvedValueOnce({
      deployId: 'llm-2',
      connectionId: 'ssh-1',
      serviceName: 'qwen-old',
      deployStatus: 'uninstalled'
    })
    const llmUninstallRes = await call('ops_llm_uninstall', { connectionId: 'ssh-1', deployId: 'llm-2' })
    expect(llmUninstallRes).toMatchObject({ status: 'unchanged', alreadySatisfied: true, noop: true, ok: true, verified: true })

    // 5. ops_k8s_cluster_import：相同命名空间与读写/k3s 配置已纳管 -> noop
    mocks.loadCluster.mockResolvedValueOnce({
      ref: { connectionId: 'ssh-1', scope: 'prod-ns', writable: true, k3s: false },
      runs: []
    })
    const kubeImportRes = await call('ops_k8s_cluster_import', {
      connectionId: 'ssh-1',
      namespace: 'prod-ns',
      writable: true,
      k3s: false
    })
    expect(kubeImportRes).toMatchObject({ status: 'unchanged', alreadySatisfied: true, noop: true, ok: true, verified: true })

    expect(requestApproval).not.toHaveBeenCalled()
  })

  it('P3：engine.ts isApprovalPreviewValid 严格拒绝含 blocking 冲突、过期、非 ready 或哈希不一致的预演摘要', () => {
    const hash = 'd'.repeat(64)
    const baseSummary = {
      previewId: 'prev-eng-1',
      planHash: hash,
      previewHash: hash,
      tool: 'ops_service_action',
      status: 'ready' as const,
      expiresAt: Date.now() + 60_000,
      target: { resourceType: 'host_service' as const },
      intentSummary: '重启服务',
      changes: ['restart'],
      diffs: [],
      packageChanges: [],
      affectedServices: [],
      conflicts: [],
      verification: { mode: 'automated' as const, checks: [] },
      rollback: { supported: true, automatic: false, backupWillBeCreated: false, summary: '可回滚' },
      warnings: [],
      evidenceRef: 'preview:11111111-1111-1111-1111-111111111111'
    }

    expect(isApprovalPreviewValid({ planHash: hash, preview: baseSummary })).toBe(true)
    // warning 冲突允许放行
    expect(
      isApprovalPreviewValid({
        planHash: hash,
        preview: { ...baseSummary, conflicts: [buildConflict('file_conflict', '提示覆盖', '已备份', { severity: 'warning' })] }
      })
    ).toBe(true)
    // blocking 冲突严格拒绝（返回 false）
    expect(
      isApprovalPreviewValid({
        planHash: hash,
        preview: { ...baseSummary, conflicts: [buildConflict('lock_busy', '锁占用', '稍后重试', { severity: 'blocking' })] }
      })
    ).toBe(false)
    // 过期 / 哈希不匹配 / 上下文 planHash 不匹配均拒绝
    expect(isApprovalPreviewValid({ planHash: hash, preview: { ...baseSummary, expiresAt: Date.now() - 1 } })).toBe(false)
    expect(isApprovalPreviewValid({ planHash: 'e'.repeat(64), preview: baseSummary })).toBe(false)
    expect(isApprovalPreviewValid({ planHash: hash, preview: baseSummary }, 'e'.repeat(64))).toBe(false)
  })

  it('P4：peekMaintenancePlan 在 item.signal?.aborted 后立刻返回 null', async () => {
    const controller = new AbortController()
    const ctx = createToolContext({
      scope: () => new Set(['ssh-1']),
      scopeRevision: () => '2026-01-01T00:00:00.000Z',
      taskId: () => 'task-p4-abort',
      taskSignal: () => controller.signal,
      audit: vi.fn(),
      requestApproval: async () => false
    })
    const { createMaintenanceTools } = await import('./tools/maintenance.tools')
    const maintTools = createMaintenanceTools(ctx)
    const fileDiff = maintTools.find((t) => t.name === 'ops_file_diff')!

    const content = 'port=8080\n'
    const { createHash } = await import('node:crypto')
    const afterHash = createHash('sha256').update(content).digest('hex')
    mocks.maintainHost.mockResolvedValueOnce({
      name: 'prod-web',
      env: 'prod',
      evidenceRef: 'maint:22222222-2222-2222-2222-222222222222',
      data: { before: '0'.repeat(64), after: afterHash, backup: true, diff: '+port=8080', mode: 384, gid: 0 }
    })

    const ticket = (await fileDiff.handler({
      connectionId: 'ssh-1',
      path: '/home/ops/app.conf',
      content
    })) as { planId: string; planHash: string }

    expect(ctx.peekers.peekMaintenancePlan?.(ticket.planId, ticket.planHash, 'ops_file_apply')).not.toBeNull()
    controller.abort()
    expect(ctx.peekers.peekMaintenancePlan?.(ticket.planId, ticket.planHash, 'ops_file_apply')).toBeNull()
  })

  it('建议 #3：经 createOpsTools() 触发 Step 2 setChangePreviewHardBlockHook（144 硬拒绝槽位）', async () => {
    const signal = new AbortController().signal
    const requestApproval = vi.fn(async () => true)
    const tools = createOpsTools({
      scope: () => new Set(['ssh-1']),
      scopeRevision: () => '2026-01-01T00:00:00.000Z',
      taskId: () => 'task-hard-block-e2e',
      taskSignal: () => signal,
      audit: vi.fn(),
      requestApproval
    })
    setChangePreviewHardBlockHook((tool) =>
      tool === 'ops_service_action'
        ? buildConflict('precondition_failed', '命中 144 灾难性硬拒绝红线', '禁止执行高危操作')
        : null
    )
    mocks.prepareServiceAction.mockResolvedValueOnce({
      previewId: 'svc-hb-1',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      connectionId: 'ssh-1',
      connectionName: 'prod-web',
      env: 'prod',
      unit: 'nginx.service',
      action: 'stop',
      currentState: 'active'
    })

    const previewTool = tools.find((t) => t.name === 'ops_change_preview')!
    const svcTool = tools.find((t) => t.name === 'ops_service_action')!

    const previewRes = (await previewTool.handler({
      tool: 'ops_service_action',
      params: { connectionId: 'ssh-1', unit: 'nginx.service', action: 'stop' }
    })) as { status: string; conflicts: Array<{ message: string; severity: string }> }
    expect(previewRes.status).toBe('conflict')
    expect(previewRes.conflicts.some((c) => c.severity === 'blocking' && c.message.includes('144'))).toBe(true)

    await expect(
      svcTool.handler({ connectionId: 'ssh-1', unit: 'nginx.service', action: 'stop' })
    ).rejects.toSatisfy((err: unknown) => err instanceof PreApprovalBlockedError && err.preApprovalBlocked === 'hard_blocked')
    expect(requestApproval).not.toHaveBeenCalled()
    expect(mocks.executeServiceAction).not.toHaveBeenCalled()
  })
})
