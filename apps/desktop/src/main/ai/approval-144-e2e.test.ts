import type { AsyncLocalStorage } from 'node:async_hooks'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AiEvent } from '../../shared/api'
import { defaultTaskBudget } from '../models/agent-task.repository'
import type { StoredConnection } from '../models/connection.repository'
import { AcpCycle, type ToolAttempt } from './agent-task/acp-cycle'
import { reviewAcpEvents } from './agent-task/acp-outcome'
import { buildAuditCsv, formatAuditLine, safeAuditEntry } from './audit-format'
import { aiEngine } from './engine'
import {
  createChangePreviewHardBlockHook,
  resetRiskPolicyProvidersForTest
} from './risk-policy'
import {
  clearChangePreviewCache,
  previewChange,
  runHardBlockHook,
  setChangePreviewHardBlockHook
} from '../services/change-preview.service'

const mocks = vi.hoisted(() => ({
  connections: [] as StoredConnection[],
  planHash: 'a'.repeat(64),
  planVersion: 1,
  recordAcpApproval: vi.fn(),
  audit: vi.fn(),
  writePolicy: vi.fn(async (_policy?: unknown) => {})
}))

vi.mock('electron', () => ({
  app: { getPath: () => process.env.TEMP ?? '.' },
  BrowserWindow: { getAllWindows: () => [] }
}))

vi.mock('../services/agent-task.service', () => ({
  agentTaskService: {
    beginAcpTask: () => 'task-144',
    acpBinding: () => ({
      stepId: 'run',
      planVersion: mocks.planVersion,
      planHash: mocks.planHash
    }),
    syncAcpTodos: vi.fn(() => {
      mocks.planHash = 'b'.repeat(64)
      mocks.planVersion += 1
    }),
    recordAcpApproval: (...args: unknown[]) => mocks.recordAcpApproval(...args),
    finishAcpTask: vi.fn(),
    updateAcpBudget: vi.fn(),
    recordAcpThought: vi.fn(),
    recordAcpToolCall: vi.fn(),
    recordAcpToolResult: vi.fn()
  }
}))

vi.mock('../models/connection.repository', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../models/connection.repository')>()),
  readConnections: vi.fn(async () => mocks.connections)
}))

vi.mock('./governance.store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./governance.store')>()),
  writeGovernancePolicy: (policy: unknown) => mocks.writePolicy(policy)
}))

vi.mock('./audit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./audit')>()),
  appendAiAudit: (...args: unknown[]) => mocks.audit(...args)
}))

vi.mock('./task-scope', () => ({
  validateTaskScope: async () => ({
    scope: new Set(mocks.connections.map((c) => c.id)),
    targets: mocks.connections.map((c) => ({ id: c.id, updatedAt: c.updatedAt })),
    notice: '已授权测试主机'
  })
}))

interface EngineHarness {
  cycle: AcpCycle
  execution: AsyncLocalStorage<{
    cycle: AcpCycle
    attempt: ToolAttempt
    write: boolean
    tool: string
    input: Record<string, unknown>
    approvalMeta?: Record<string, unknown>
  }>
  requestAgentApproval(input: Record<string, unknown>): Promise<boolean>
  handleNotification(method: string, params: unknown): void
  clearTask(): void
  owner: unknown
  policy: { deniedWriteTools: string[]; requireProdConfirm: boolean; subagentEnabled: boolean }
}

function makeConn(id: string, env: 'local' | 'test' | 'prod', updatedAt = '2026-01-01T00:00:00.000Z'): StoredConnection {
  return {
    id,
    name: `${env}-${id}`,
    type: 'ssh',
    host: '10.0.0.12',
    port: 22,
    username: 'ops',
    database: '',
    env,
    readonly: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt
  }
}

describe('144 + 135 端到端审批、会话授权、修订模式与审计 E2E', () => {
  const engine = aiEngine as unknown as EngineHarness
  const events: AiEvent[] = []
  const owner = {
    isDestroyed: () => false,
    send: (_ch: string, event: AiEvent) => events.push(event)
  }

  beforeEach(() => {
    vi.clearAllMocks()
    clearChangePreviewCache()
    resetRiskPolicyProvidersForTest()
    events.length = 0
    mocks.planHash = 'a'.repeat(64)
    mocks.planVersion = 1
    mocks.recordAcpApproval.mockReturnValue(true)
    mocks.connections = [makeConn('test-host', 'test')]

    Object.assign(engine, {
      owner,
      client: { request: vi.fn(), notify: vi.fn() },
      agentSessionId: 'sess-144',
      copilotSessionId: 'copilot-144',
      agentTaskId: 'task-144',
      policyLoaded: true,
      policy: { deniedWriteTools: [], requireProdConfirm: true, subagentEnabled: false },
      sessions: new Map([
        ['sess-144', 'agent'],
        ['copilot-144', 'copilot']
      ]),
      scope: new Set(['test-host']),
      taskController: new AbortController(),
      task: { taskScope: { targets: [{ id: 'test-host', updatedAt: '2026-01-01T00:00:00.000Z' }] } },
      cycle: new AcpCycle('修改测试配置文件', defaultTaskBudget(), [], true)
    })
  })

  afterEach(() => {
    engine.clearTask()
    setChangePreviewHardBlockHook(null)
    vi.useRealTimers()
  })

  async function invokeApproval(
    tool = 'ops_file_apply',
    input: Record<string, unknown> = { connectionId: 'test-host', path: '/home/ops/app.conf' },
    approvalInput: Record<string, unknown> = {
      connectionId: 'test-host',
      title: '更新 app.conf',
      detail: 'port=8080'
    }
  ) {
    const cycle = engine.cycle
    const attempt = cycle.start(tool, input, true, 'run', mocks.planVersion)
    const store: {
      cycle: AcpCycle
      attempt: ToolAttempt
      tool: string
      input: Record<string, unknown>
      write: boolean
      approvalMeta?: Record<string, unknown>
    } = { cycle, attempt, tool, input, write: true }
    return engine.execution.run(store, async () => {
      const allowed = await engine.requestAgentApproval(approvalInput)
      cycle.finish(attempt, tool, true, allowed ? undefined : 'denied')
      return { allowed, attempt, store }
    })
  }

  it('M144-2：非生产中风险可逆操作创建「本次对话允许」后，同任务第二次自动命中快速路径；计划哈希变更与策略收紧即刻失效', async () => {
    const firstPromise = invokeApproval('ops_file_apply', {
      connectionId: 'test-host',
      path: '/home/ops/a.conf'
    })
    await vi.waitFor(() => expect(events.some((e) => e.type === 'approval')).toBe(true))
    const reqEvent = events.find((e) => e.type === 'approval')
    if (reqEvent?.type !== 'approval') throw new Error('missing approval event')
    expect(reqEvent.request.sessionGrantEligible).toBe(true)
    expect(reqEvent.request.options.some((o) => o.kind === 'allow_session')).toBe(true)
    expect(reqEvent.request.preview?.source).toBe('tool_preview')
    expect(reqEvent.request.preview?.diffs[0]?.untrusted).toBe(true)
    expect(reqEvent.request.actionHash).toMatch(/^[a-f0-9]{64}$/)

    aiEngine.respondApproval({ id: reqEvent.request.id, optionId: 'allow_session' }, owner as never)
    const first = await firstPromise
    expect(first.allowed).toBe(true)
    expect(aiEngine.listApprovalGrants(owner as never)).toHaveLength(1)

    // 同任务第二次同类可逆操作：自动命中 auto_allowed_session 快速路径，不弹新审批卡
    events.length = 0
    const second = await invokeApproval('ops_sftp_write', {
      connectionId: 'test-host',
      remotePath: '/home/ops/b.conf',
      content: 'ok'
    })
    expect(second.allowed).toBe(true)
    expect(second.attempt.approvalId).toBeTruthy()
    expect(events.some((e) => e.type === 'approval')).toBe(false)
    const autoResolved = events.find((e) => e.type === 'approval_resolved')
    expect(autoResolved).toMatchObject({
      type: 'approval_resolved',
      level: 'session',
      autoMatched: true,
      hitCount: 1,
      maxHits: 10
    })

    // 策略收紧（R144-3：禁用 ops_sftp_write 通过 resolveEffectiveDeniedTools 联动失效 file_write）
    await aiEngine.setPolicy({
      deniedWriteTools: ['ops_sftp_write'],
      requireProdConfirm: true,
      subagentEnabled: false
    })
    expect(aiEngine.listApprovalGrants(owner as never)).toHaveLength(0)
    expect(
      mocks.audit.mock.calls.some(([entry]) => entry.tool === 'approval:revoke')
    ).toBe(true)

    // 恢复策略并重新授权，验证 syncAcpTodos 引起 planHash 变化时即刻失效
    await aiEngine.setPolicy({
      deniedWriteTools: [],
      requireProdConfirm: true,
      subagentEnabled: false
    })
    events.length = 0
    const thirdPromise = invokeApproval('ops_file_apply', {
      connectionId: 'test-host',
      path: '/home/ops/c.conf'
    })
    await vi.waitFor(() => expect(events.some((e) => e.type === 'approval')).toBe(true))
    const req3 = events.find((e) => e.type === 'approval')
    if (req3?.type !== 'approval') throw new Error('missing req3')
    aiEngine.respondApproval({ id: req3.request.id, optionId: 'allow_session' }, owner as never)
    await thirdPromise
    expect(aiEngine.listApprovalGrants(owner as never)).toHaveLength(1)

    engine.handleNotification('session/update', {
      sessionId: 'sess-144',
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'todo-1',
        title: 'todo_write',
        rawInput: { todos: [{ content: '新步骤', status: 'in_progress' }] }
      }
    })
    expect(aiEngine.listApprovalGrants(owner as never)).toHaveLength(0)
  })

  it('M144-7：IPC listApprovalGrants / revokeApprovalGrant 强校验 event.sender 归属', () => {
    const foreignSender = { isDestroyed: () => false }
    expect(() => aiEngine.listApprovalGrants(foreignSender as never)).toThrow(/窗口已变化/)
    expect(() => aiEngine.revokeApprovalGrant({ all: true }, foreignSender as never)).toThrow(/窗口已变化/)
    expect(aiEngine.listApprovalGrants(owner as never)).toEqual([])
  })

  it('M144-5：退回修改携带脱敏反馈并进入 revisionMode（允许只读预演/探查、仍禁写）', async () => {
    const p = invokeApproval('ops_file_apply', {
      connectionId: 'test-host',
      path: '/home/ops/app.conf'
    })
    await vi.waitFor(() => expect(events.some((e) => e.type === 'approval')).toBe(true))
    const req = events.find((e) => e.type === 'approval')
    if (req?.type !== 'approval') throw new Error('missing req')

    aiEngine.respondApproval(
      {
        id: req.request.id,
        optionId: null,
        revise: true,
        reviseFeedback: '请改为端口 8081，勿用 password=canary_secret_42'
      },
      owner as never
    )
    const res = await p
    expect(res.allowed).toBe(false)
    expect(engine.cycle.revisionMode).toBe(true)
    expect(engine.cycle.reviseFeedback).toContain('8081')
    expect(engine.cycle.reviseFeedback).not.toContain('canary_secret_42')

    const review = engine.cycle.review()
    expect(review.retry).toContain('用户修改意见（仅作方案修订参考')
    expect(review.retry).not.toContain('canary_secret_42')

    // revisionMode 下允许调用新的只读预演工具，但写操作仍被严禁
    const profile = engine.cycle.start('ops_host_profile', { connectionId: 'test-host' }, false, 'run', 1)
    engine.cycle.finish(profile, 'ops_host_profile', false)
    expect(engine.cycle.writeBlock).toContain('退回修改')
    expect(() =>
      engine.cycle.start('ops_change_preview', { tool: 'ops_file_apply', params: {} }, false, 'run', 1)
    ).not.toThrow()
    expect(() =>
      engine.cycle.start('ops_file_apply', { connectionId: 'test-host', path: '/home/ops/new.conf' }, true, 'run', 1)
    ).toThrow(/已退回修改|修订/)
  })

  it('M144-5：60s 超时自动拒绝、零执行并记录 timeout 级别', async () => {
    vi.useFakeTimers()
    const p = invokeApproval('ops_file_apply', {
      connectionId: 'test-host',
      path: '/home/ops/timeout.conf'
    })
    await vi.waitFor(() => expect(events.some((e) => e.type === 'approval')).toBe(true))
    await vi.advanceTimersByTimeAsync(60_500)
    const res = await p
    expect(res.allowed).toBe(false)
    expect(res.store.approvalMeta).toMatchObject({ approvalLevel: 'timeout', approval: 'denied' })
    expect(events.some((e) => e.type === 'approval_resolved' && e.level === 'timeout')).toBe(true)
  })

  it('M144-4 / M144-8 / R144-3：硬拒绝接入 135 槽位零远端调用，且 reviewAcpEvents 不误报缺审批号；64 位 hex 防脱敏误伤且 CSV 保持 12 列头', async () => {
    // 1. 135 Step 2 HardBlockHook 联调（写路径 runHardBlockHook 抛 PreApprovalBlockedError；预演路径零远端探查返回 blocking conflict）
    setChangePreviewHardBlockHook(createChangePreviewHardBlockHook())
    const previewCtx = {
      taskId: 'task-144',
      scope: new Set(['test-host']),
      scopeRevision: () => '2026-01-01T00:00:00.000Z',
      moduleAdmin: false
    }
    expect(() =>
      runHardBlockHook(
        'ops_ssh_run_script',
        { connectionId: 'test-host', content: 'find / -delete' },
        previewCtx
      )
    ).toThrow(/hb\.destructive\.find_delete|find -delete/)
    const previewRes = await previewChange(
      'ops_ssh_run_script',
      { connectionId: 'test-host', content: 'find / -delete' },
      previewCtx
    )
    expect(previewRes.preview.status).toBe('conflict')
    expect(previewRes.preview.conflicts.some((c) => c.severity === 'blocking')).toBe(true)

    // 2. reviewAcpEvents 识别 preApprovalBlocked: 'hard_blocked' 与 approval(hard_blocked) 不误报缺审批号
    const review = reviewAcpEvents([
      {
        id: 'e1',
        taskId: 'task-144',
        stepId: 'run',
        seq: 1,
        type: 'approval',
        createdAt: 1,
        payload: {
          approvalId: 'a1',
          stepId: 'run',
          title: '硬拒绝',
          risk: 'critical',
          hardBlockRuleId: 'hb.destructive.find_delete',
          status: 'hard_blocked'
        }
      },
      {
        id: 'e2',
        taskId: 'task-144',
        stepId: 'run',
        seq: 2,
        type: 'tool_result',
        createdAt: 2,
        payload: {
          attemptId: 'att-1',
          tool: 'ops_ssh_run_script',
          write: true,
          ok: false,
          durationMs: 1,
          error: '已硬拒绝',
          preApprovalBlocked: 'hard_blocked'
        }
      }
    ])
    expect([...review.issues].some((msg) => msg.includes('缺少本次变更审批编号'))).toBe(false)
    expect([...review.issues].some((msg) => msg.includes('hb.destructive.find_delete'))).toBe(true)

    // 3. 含连续 11 位手机号样数字的 64 位 hex 哈希免受脱敏误伤，且 CSV 保持 12 列头展示 6 级中文
    const trickyHex = 'abcdef1381234567890abcdef1234567890abcdef1234567890abcdef1234567'
    const entry = safeAuditEntry({
      at: '2026-12-25T10:00:00.000Z',
      source: 'agent',
      tool: 'ops_file_apply',
      status: 'ok',
      durationMs: 12,
      approval: 'allowed',
      approvalLevel: 'session',
      staticRisk: 'medium',
      aiRisk: 'low',
      finalRisk: 'medium',
      grantId: 'grant-1',
      planHash: trickyHex,
      actionHash: trickyHex,
      previewHash: trickyHex
    })
    expect(entry.planHash).toBe(trickyHex)
    expect(entry.actionHash).toBe(trickyHex)
    expect(entry.previewHash).toBe(trickyHex)
    expect(JSON.parse(formatAuditLine(entry).trim())).toMatchObject({
      approvalLevel: 'session',
      staticRisk: 'medium',
      aiRisk: 'low',
      finalRisk: 'medium'
    })

    const csvLines = buildAuditCsv([entry]).split('\r\n')
    expect(csvLines[0]).toBe('时间,来源,会话ID,工具,连接ID,状态,审批,确认人,耗时(ms),参数,错误,任务ID')
    expect(csvLines[1]).toContain('允许(本次对话)')
  })
})
