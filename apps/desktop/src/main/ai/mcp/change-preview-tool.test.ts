import { afterAll, describe, expect, it, vi } from 'vitest'
import { mkdirSync, rmSync } from 'node:fs'

const tempDir = vi.hoisted(() => `${process.env.TEMP ?? process.env.TMP ?? '.'}/opswharf-135-test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)

vi.mock('electron', () => ({
  app: { getPath: () => tempDir },
  BrowserWindow: { getAllWindows: () => [] }
}))

mkdirSync(tempDir, { recursive: true })
afterAll(() => {
  try {
    rmSync(tempDir, { recursive: true, force: true })
  } catch {
    // Windows 下 SQLite 句柄释放存在异步延迟，忽略临时目录清理错误
  }
})

import { analyzeAgentIntent } from '../cross-module'
import { AcpCycle } from '../agent-task/acp-cycle'
import { reviewAcpEvents, unchangedTarget } from '../agent-task/acp-outcome'
import type { AgentTaskEvent } from '../../../shared/contracts/agent-task'
import { createAgentTaskService } from '../../services/agent-task.service'
import { defaultTaskBudget } from '../../models/agent-task.repository'
import { createOpsTools } from './tools'

describe('135 MCP 工具、意图锁定、64 位哈希豁免与审批前阻断收口', () => {
  it('M135-3：cross-module 将纯预演/dry-run 纳入 readOnlyLocked，伴随执行允许 change', () => {
    const dry1 = analyzeAgentIntent('帮我预演重启 prod-web 的 nginx 服务')
    expect(dry1.readOnlyLocked).toBe(true)
    expect(dry1.mode).toBe('read_only')

    const dry2 = analyzeAgentIntent('对这个 compose 配置做一次 dry-run')
    expect(dry2.readOnlyLocked).toBe(true)
    expect(dry2.mode).toBe('read_only')

    const exec = analyzeAgentIntent('先预演然后执行重启 prod-web 的 nginx 服务')
    expect(exec.readOnlyLocked).toBe(false)
    expect(exec.mode).toBe('change')
  })

  it('M135-3：ops_change_preview 为只读工具，在只读/草稿模式可调用，且审计只记主 connectionId 与元数据', async () => {
    const audit = vi.fn()
    const requestApproval = vi.fn(async () => false)
    const tools = createOpsTools({
      scope: () => new Set(['ssh-1']),
      scopeRevision: () => '2026-01-01T00:00:00.000Z',
      taskId: () => 'task-preview-audit',
      taskSignal: () => new AbortController().signal,
      taskWriteBlock: () => '当前任务为只读模式，禁止写操作',
      audit,
      requestApproval
    })
    const previewTool = tools.find((t) => t.name === 'ops_change_preview')
    expect(previewTool).toBeDefined()
    expect(previewTool!.write).toBeFalsy()

    const result = (await previewTool!.handler({
      tool: 'ops_ssh_run_script',
      params: {
        connectionId: 'ssh-1',
        content: 'echo password=CanarySecret999',
        name: 'demo'
      }
    })) as Record<string, unknown>

    expect(result.dryRun).toBe(true)
    expect(result.sideEffectFree).toBe(true)
    expect(String(result.evidenceRef)).toMatch(/^preview:[0-9a-f-]{36}$/)
    expect(requestApproval).not.toHaveBeenCalled()
    expect(audit).toHaveBeenCalledTimes(1)
    const entry = audit.mock.calls[0][0]
    expect(entry.tool).toBe('ops_change_preview')
    expect(entry.args).not.toContain('CanarySecret999')
    expect(entry.args).toContain('ops_ssh_run_script')
    expect(entry.args).toContain('preview:')
  })

  it('M135-2：agent-task.service 对 64 位 hex actionHash/planHash/previewHash 豁免手机号/身份证脱敏', () => {
    const service = createAgentTaskService({ broadcast: () => {} })
    const taskId = service.beginAcpTask({
      goal: '测试 64 位哈希豁免',
      scope: { targets: [] },
      modelRef: null
    })
    // 构造包含 11 位手机号段（13812345678）与 18 位数字段的 64 位合法 hex SHA-256
    const phoneLikeHash = '13812345678abcdef0123456789012345678901234567890abcdef1234567890'
    const idCardLikeHash = '110101199001011234abcdef1234567890abcdef1234567890abcdef12345678'
    expect(phoneLikeHash).toMatch(/^[a-f0-9]{64}$/)
    expect(idCardLikeHash).toMatch(/^[a-f0-9]{64}$/)

    const ok = service.recordAcpApproval(taskId, {
      approvalId: 'appr-hash-1',
      title: '测试审批',
      status: 'requested',
      actionHash: phoneLikeHash,
      previewHash: idCardLikeHash,
      detail: '联系 13812345678 password=secretValue'
    })
    expect(ok).toBe(true)

    const events = service.events({ taskId })
    const approvalEvent = events.find((e) => e.type === 'approval')
    expect(approvalEvent?.type).toBe('approval')
    if (approvalEvent?.type === 'approval') {
      expect(approvalEvent.payload.actionHash).toBe(phoneLikeHash)
      expect(approvalEvent.payload.previewHash).toBe(idCardLikeHash)
      expect(approvalEvent.payload.detail).not.toContain('13812345678')
      expect(approvalEvent.payload.detail).not.toContain('secretValue')
    }
  })

  it('M135-5 & R135-1：preApprovalBlocked 精准豁免缺审批号，ok===true 永不豁免；AcpCycle 保留真实原因与文件类 finishUnchanged', () => {
    const baseEvent = { id: 'e1', taskId: 't1', stepId: 's1', seq: 1, createdAt: Date.now() }

    // 1. 审批前冲突阻断（ok=false + preApprovalBlocked='conflict'）：豁免缺审批号，保留真实错误
    const conflictEvents: AgentTaskEvent[] = [
      {
        ...baseEvent,
        type: 'tool_result',
        payload: {
          tool: 'ops_create_inspection_plan',
          write: true,
          ok: false,
          attemptId: 'att-1',
          durationMs: 10,
          error: '[name_conflict] 已存在同名巡检计划',
          preApprovalBlocked: 'conflict'
        }
      }
    ]
    const conflictReview = reviewAcpEvents(conflictEvents)
    expect(conflictReview.issues.has('[name_conflict] 已存在同名巡检计划')).toBe(true)
    expect(conflictReview.issues.has('缺少本次变更审批编号')).toBe(false)

    // 2. 铁律：ok===true && write && !approvalId 即使携带 preApprovalBlocked 也永不豁免！
    const forgedOkEvents: AgentTaskEvent[] = [
      {
        ...baseEvent,
        type: 'tool_result',
        payload: {
          tool: 'ops_sftp_write',
          write: true,
          ok: true,
          attemptId: 'att-2',
          durationMs: 10,
          preApprovalBlocked: 'conflict'
        }
      }
    ]
    expect(reviewAcpEvents(forgedOkEvents).issues.has('缺少本次变更审批编号')).toBe(true)

    // 3. unchangedTarget 泛化支持 ChangeNoopReceipt
    expect(
      unchangedTarget('ops_docker_action', {
        status: 'unchanged',
        alreadySatisfied: true,
        noop: true,
        ok: true,
        verified: true,
        evidenceRef: 'docker:prev-1'
      })
    ).toBe(true)

    // 4. R135-1：AcpCycle.finish 遇 preApprovalBlocked 保留真实冲突原因不被通用文案覆盖
    const cycle1 = new AcpCycle('重启服务', defaultTaskBudget(), { targets: [] }, true)
    const att1 = cycle1.start('ops_service_action', { connectionId: 'ssh-1' }, true, 's1', 1)
    cycle1.finish(att1, 'ops_service_action', true, '[lock_busy] 目标主机正在执行其他变更', undefined, 'conflict')
    expect(cycle1.blocked).toBe('[lock_busy] 目标主机正在执行其他变更')

    // 5. M135-5：finishUnchanged 覆盖 ops_file_apply / ops_file_restore 置 fileVerified=true
    for (const fileTool of ['ops_sftp_write', 'ops_file_apply', 'ops_file_restore']) {
      const c = new AcpCycle('写入配置文件 app.json', defaultTaskBudget(), { targets: [] }, true)
      const a = c.start(fileTool, { connectionId: 'ssh-1' }, true, 's1', 1)
      c.finishUnchanged(a, fileTool)
      c.body = '目标文件内容已一致，本次无需写入。'
      expect(c.review()).toEqual({})
    }
  })
})
