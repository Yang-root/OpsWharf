import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentTaskApprovalRequest,
  AgentTaskEventPush
} from '../../shared/contracts/agent-task'
import type {
  AgentDecisionDraft,
  AgentDecisionRequest,
  AgentModelPort,
  AgentPlanDraft,
  AgentPlanRequest,
  AgentReflectDraft,
  AgentReflectRequest,
  AgentToolCallRequest,
  AgentToolDescriptor,
  AgentToolObservation,
  AgentToolPort
} from '../ai/agent-task/runtime'
import { AgentTaskRuntime } from '../ai/agent-task/runtime'
import { acpToolFailure } from '../ai/agent-task/acp-outcome'
import { validatePlan } from '../ai/agent-task/plan'

const paths = vi.hoisted(() => ({ userData: '' }))

vi.mock('electron', () => ({
  app: { getPath: () => paths.userData },
  BrowserWindow: { getAllWindows: () => [] }
}))

import {
  closeAgentTaskDb,
  getAgentTask,
  replaceAgentPlan,
  saveAgentTask
} from '../models/agent-task.repository'
import { createAgentTaskService, type AgentTaskService } from './agent-task.service'

function makeService(options: Parameters<typeof createAgentTaskService>[0] = {}): {
  service: AgentTaskService
  pushes: AgentTaskEventPush[]
} {
  const pushes: AgentTaskEventPush[] = []
  const service = createAgentTaskService({
    broadcast: (push) => pushes.push(push),
    approvalContext: async () => ({ env: 'prod', requiresProdConfirm: true }),
    ...options
  })
  return { service, pushes }
}

const catalog: AgentToolDescriptor[] = [
  { name: 'ops_list_connections', description: '列出连接', write: false },
  { name: 'ops_ssh_run_script', description: '执行脚本', write: true }
]

function stepDraft(id: string, title: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    title,
    description: `${title} 的具体操作`,
    expectedOutcome: `${title} 返回可验证结果`,
    risk: 'read',
    ...extra
  }
}

function modelStub(handlers: {
  plan: (request: AgentPlanRequest) => AgentPlanDraft | Promise<AgentPlanDraft>
  decide: (request: AgentDecisionRequest) => AgentDecisionDraft | Promise<AgentDecisionDraft>
  reflect: (request: AgentReflectRequest) => AgentReflectDraft | Promise<AgentReflectDraft>
}): AgentModelPort {
  return {
    plan: async (request) => handlers.plan(request),
    decide: async (request) => handlers.decide(request),
    reflect: async (request) => handlers.reflect(request)
  }
}

function toolStub(
  handlers: Record<
    string,
    (args: Record<string, unknown>, signal: AbortSignal) => AgentToolObservation | Promise<AgentToolObservation>
  >
): { port: AgentToolPort; calls: AgentToolCallRequest[] } {
  const calls: AgentToolCallRequest[] = []
  return {
    calls,
    port: {
      catalog: () => catalog,
      execute: async (request) => {
        calls.push(request)
        const handler = handlers[request.tool]
        if (!handler) return { ok: false, durationMs: 1, summary: '', error: '未实现' }
        return await handler(request.args, request.signal)
      }
    }
  }
}

function registerRuntime(
  service: AgentTaskService,
  handlers: {
    plan: (request: AgentPlanRequest) => AgentPlanDraft
    decide: (request: AgentDecisionRequest) => AgentDecisionDraft
    reflect: (request: AgentReflectRequest) => AgentReflectDraft
    tools: Record<
      string,
      (
        args: Record<string, unknown>,
        signal: AbortSignal
      ) => AgentToolObservation | Promise<AgentToolObservation>
    >
  }
): { tools: ReturnType<typeof toolStub> } {
  const tools = toolStub(handlers.tools)
  const runtime = new AgentTaskRuntime({
    store: service.createRuntimeStore(),
    model: modelStub(handlers),
    tools: tools.port,
    approvals: service.createApprovalPort()
  })
  service.setInternalRunner((taskId) => runtime.run(taskId))
  return { tools }
}

async function waitForApproval(
  service: AgentTaskService,
  taskId: string
): Promise<AgentTaskApprovalRequest> {
  for (let i = 0; i < 200; i += 1) {
    const detail = service.get({ taskId })
    if (detail.approval) return detail.approval
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error('未出现待审批请求')
}

beforeEach(() => {
  paths.userData = mkdtempSync(join(tmpdir(), 'ops104-svc-'))
})

afterEach(() => {
  closeAgentTaskDb()
  rmSync(paths.userData, { recursive: true, force: true })
})

describe('AgentTaskService 查询、入参校验与 ACP 适配器', () => {
  it('校验 IPC 入参并拒绝未知任务', () => {
    const { service } = makeService()
    expect(() => service.list({ limit: 0 })).toThrow(/limit/)
    expect(() => service.list({ limit: 51 })).toThrow(/limit/)
    expect(() => service.get({ taskId: '' })).toThrow(/任务编号/)
    expect(() => service.get({ taskId: 'missing' })).toThrow(/任务不存在/)
    expect(() => service.events({ taskId: 'missing', afterSeq: 0 })).toThrow(/任务不存在/)
    expect(service.list({ limit: 5 })).toEqual([])
  })

  it('ACP 会话映射：任务/计划/思考/工具证据/审批/成功收敛与事件补齐', () => {
    const { service, pushes } = makeService()
    const taskId = service.beginAcpTask({
      goal: '检查主机 password=secret123',
      scope: { targets: [{ id: 'c1', updatedAt: 'v1' }] },
      role: 'host',
      modelRef: { providerId: 'deepseek-official', modelId: 'deepseek-flash' }
    })
    const started = service.get({ taskId })
    expect(started.task).toMatchObject({
      driver: 'acp',
      status: 'running',
      role: 'host',
      planVersion: 1
    })
    expect(started.task.goal).not.toContain('secret123')
    expect(started.plan?.steps).toHaveLength(1)
    expect(started.plan?.steps[0].status).toBe('in_progress')
    expect(started.plan?.planHash).toMatch(/^[a-f0-9]{64}$/)
    expect(pushes.map((push) => push.event.type)).toEqual(
      expect.arrayContaining(['plan_updated', 'step_updated'])
    )

    service.recordAcpThought(taskId, '思考 token: abcdef123456')
    service.recordAcpToolCall(taskId, { toolCallId: 'call1', title: '查看主机指标' })
    service.recordAcpToolResult(taskId, {
      tool: 'ops_ssh_metrics',
      ok: true,
      durationMs: 12,
      summary: 'CPU 10%'
    })
    const during = service.get({ taskId })
    expect(during.plan?.steps[0].evidenceRefs).toHaveLength(1)
    expect(during.plan?.steps[0].summary).toContain('CPU 10%')

    for (const status of ['requested', 'allowed'] as const) {
      service.recordAcpApproval(taskId, {
        approvalId: 'ap-1', title: '重启容器', status, risk: 'high',
        env: 'prod', requiresProdConfirm: true, detail: 'docker restart shop'
      })
    }
    service.recordAcpToolResult(taskId, { tool: 'ops_docker_action', write: true, ok: true, durationMs: 7 })
    service.finishAcpTask(taskId, { status: 'succeeded', summary: '会话完成' })
    const done = service.get({ taskId })
    expect(done.task.status).toBe('succeeded')
    expect(done.plan?.steps[0].status).toBe('done')
    expect(done.task.result?.summary).toContain('会话完成')
    // 已终态任务再次收敛不覆盖
    service.finishAcpTask(taskId, { status: 'failed', error: '不应覆盖' })
    expect(service.get({ taskId }).task.status).toBe('succeeded')

    const all = service.events({ taskId, afterSeq: 0, limit: 200 })
    expect(all.map((event) => event.seq)).toEqual(all.map((_, index) => index + 1))
    expect(all.some((event) => event.type === 'thought_summary')).toBe(true)
    expect(JSON.stringify(all)).not.toContain('abcdef123456')
    expect(JSON.stringify(all)).not.toContain('secret123')
    const approvalEvent = all.find((event) => event.type === 'approval')
    expect(approvalEvent?.payload).toMatchObject({
      approvalId: 'ap-1',
      status: 'requested',
      planHash: started.plan?.planHash
    })
    const tail = service.events({ taskId, afterSeq: all.length - 2 })
    expect(tail.every((event) => event.seq > all.length - 2)).toBe(true)
    expect(() => service.events({ taskId, afterSeq: -1 })).toThrow(/afterSeq/)
    expect(() => service.events({ taskId, limit: 501 })).toThrow(/limit/)
  })

  it('ACP 待办清单同步为多步骤计划，并按当前步骤记录证据与收口', () => {
    const { service } = makeService()
    const taskId = service.beginAcpTask({ goal: '查看当前服务器容器状态' })
    service.syncAcpTodos(taskId, [
      { content: '列出可用连接', status: 'in_progress' },
      { content: '查询容器状态', status: 'pending' },
      { content: '汇总检查结果', status: 'pending' }
    ])
    const planned = service.get({ taskId })
    expect(planned.plan?.version).toBe(2)
    expect(planned.plan?.steps.map((step) => step.title)).toEqual([
      '列出可用连接',
      '查询容器状态',
      '汇总检查结果'
    ])
    expect(planned.plan?.steps.map((step) => step.status)).toEqual([
      'in_progress',
      'pending',
      'pending'
    ])
    expect(planned.plan?.steps[0].startedAt).toBeTypeOf('number')

    service.recordAcpToolResult(taskId, {
      tool: 'ops_list_connections',
      ok: true,
      durationMs: 5,
      summary: '找到 2 个连接'
    })
    const progressed = service.get({ taskId })
    expect(progressed.plan?.steps[0].evidenceRefs).toHaveLength(1)
    expect(progressed.plan?.steps[0].summary).toContain('找到 2 个连接')

    service.syncAcpTodos(taskId, [
      { content: '列出可用连接', status: 'completed' },
      { content: '查询容器状态', status: 'in_progress' },
      { content: '汇总检查结果', status: 'pending' }
    ])
    const second = service.get({ taskId })
    expect(second.plan?.version).toBe(3)
    expect(second.plan?.steps.map((step) => step.status)).toEqual([
      'done',
      'in_progress',
      'pending'
    ])
    expect(second.plan?.steps[0].evidenceRefs).toHaveLength(1)
    expect(second.plan?.steps[0].finishedAt).toBeTypeOf('number')

    service.recordAcpToolResult(taskId, { tool: 'ops_docker_ps', ok: true, durationMs: 8 })
    service.syncAcpTodos(taskId, [
      { content: '列出可用连接', status: 'completed' },
      { content: '查询容器状态', status: 'completed' },
      { content: '汇总检查结果', status: 'in_progress' }
    ])
    service.recordAcpToolResult(taskId, { tool: 'ops_collaborate', ok: true, durationMs: 3 })
    service.finishAcpTask(taskId, { status: 'succeeded', summary: '会话完成' })
    const done = service.get({ taskId })
    expect(done.task.status).toBe('succeeded')
    expect(done.plan?.steps.map((step) => step.status)).toEqual(['done', 'done', 'done'])
  })

  it.each([true,false])('A12 A14 仅同一步骤同一检查解除失败 %s',same=>{
    const {service}=makeService()
    const taskId=service.beginAcpTask({goal:'复验'})
    for (const attempt of [1,2]) {
      service.recordAcpToolResult(taskId,{
        tool:'ops_env_probe',stepId:'run',planVersion:1,attemptId:'read-'+attempt,attempt,
        checkKey:attempt===1 || same?'original':'different',ok:attempt===2,durationMs:4,error:attempt===1?'超时':undefined
      })
    }
    service.finishAcpTask(taskId,{status:'succeeded'})
    expect(service.get({taskId}).task.status).toBe(same?'succeeded':'failed')
    expect(service.events({taskId}).filter(event=>event.type==='tool_result')).toHaveLength(2)
  })

  it.each([true,false])('A19 执行回执与原审批精确匹配 %s',same=>{
    const {service}=makeService()
    const taskId=service.beginAcpTask({goal:'重启测试机'})
    for (const status of ['requested','allowed'] as const) {
      service.recordAcpApproval(taskId,{approvalId:'a',title:'重启',status})
      expect(service.get({taskId}).task.status).toBe(status==='requested'?'awaiting_approval':'running')
    }
    service.recordAcpToolResult(taskId,{tool:'ops_docker_action',write:true,attemptId:'1',checkKey:'check',
      approvalId:same?'a':'b',ok:true,durationMs:3})
    service.finishAcpTask(taskId,{status:'succeeded'})
    expect(service.get({taskId}).task.status).toBe(same?'succeeded':'failed')
  })

  it('工具失败后正常结束会话也保留失败，后续查询不能掩盖失败', () => {
    const { service } = makeService()
    const taskId = service.beginAcpTask({ goal: '读取主机指标' })
    service.recordAcpToolResult(taskId, { tool: 'ops_ssh_metrics', ok: false, durationMs: 9, error: '连接失败 password=test12345' })
    service.recordAcpToolResult(taskId, { tool: 'ops_list_connections', ok: true, durationMs: 2 })
    service.finishAcpTask(taskId, { status: 'succeeded' })
    const { task, plan } = service.get({ taskId })
    expect(task.status).toBe('failed')
    expect(plan?.steps[0].status).toBe('failed')
    expect(task.result?.unresolved.join()).toContain('连接失败')
    expect(JSON.stringify(task)).not.toContain('test12345')
    expect(service.events({ taskId }).at(-1)?.payload).toMatchObject({ status: 'failed' })
  })

  it.each(['requested', 'denied', 'expired', 'allowed'] as const)('审批 %s 后仅查询，即使重写清单也不能完成变更', (status) => {
    const { service } = makeService()
    const taskId = service.beginAcpTask({ goal: '更新服务' })
    service.recordAcpApproval(taskId, { approvalId: 'ap', title: '更新', status })
    service.syncAcpTodos(taskId, [{ content: '读取状态', status: 'in_progress' }])
    service.recordAcpToolResult(taskId, { tool: 'ops_service_status', ok: true, durationMs: 5 })
    service.finishAcpTask(taskId, { status: 'succeeded' })
    expect(service.get({ taskId }).task.status).toBe('failed')
    expect(service.get({ taskId }).task.result?.unresolved.join()).toContain('审批')
  })

  it('没有工具回执的清单不因模型自报完成而成功', () => {
    const { service } = makeService()
    const taskId = service.beginAcpTask({ goal: '检查服务' })
    service.syncAcpTodos(taskId, [{ content: '服务状态', status: 'completed' }, { content: '核验', status: 'pending' }])
    service.finishAcpTask(taskId, { status: 'succeeded' })
    const { task, plan } = service.get({ taskId })
    expect(task.status).toBe('failed')
    expect(task.result?.evidenceRefs).toEqual([])
    expect(task.result?.unresolved.join()).toContain('缺少可验证的工具回执')
    expect(plan?.steps.map(s => s.status)).toEqual(['done', 'blocked'])
  })

  it('全部待办标记完成但没有任何工具回执时任务仍失败', () => {
    const { service } = makeService()
    const taskId = service.beginAcpTask({ goal: '检查服务' })
    service.syncAcpTodos(taskId, [
      { content: '检查服务状态', status: 'completed' },
      { content: '汇总检查结果', status: 'completed' }
    ])
    service.finishAcpTask(taskId, { status: 'succeeded' })
    const { task, plan } = service.get({ taskId })
    expect(task.status).toBe('failed')
    expect(task.result?.unresolved.join()).toContain('缺少可验证的工具回执')
    expect(plan?.steps.map(s => s.status)).toEqual(['done', 'done'])
  })

  it('先取证后建待办且合并推进步骤时不被误判阻塞', () => {
    const { service } = makeService()
    const taskId = service.beginAcpTask({ goal: '进行服务器全方面巡检' })
    service.recordAcpToolResult(taskId, { tool: 'ops_list_connections', ok: true, durationMs: 1 })
    service.recordAcpToolResult(taskId, { tool: 'ops_ssh_task_guide', ok: true, durationMs: 1 })
    service.syncAcpTodos(taskId, [
      { content: '核对授权连接与环境信息', status: 'completed' },
      { content: '采集主机概览与资源指标', status: 'in_progress' },
      { content: '采集进程、服务与容器状态', status: 'pending' },
      { content: '汇总巡检结论、风险与证据缺口', status: 'pending' }
    ])
    const planned = service.get({ taskId })
    expect(planned.plan?.steps[0].status).toBe('done')
    expect(planned.plan?.steps[1].status).toBe('in_progress')
    service.recordAcpToolResult(taskId, { tool: 'ops_host_overview', ok: true, durationMs: 1 })
    service.recordAcpToolResult(taskId, { tool: 'ops_docker_ps', ok: true, durationMs: 1 })
    service.syncAcpTodos(taskId, [
      { content: '核对授权连接与环境信息', status: 'completed' },
      { content: '采集主机概览与资源指标', status: 'completed' },
      { content: '采集进程、服务与容器状态', status: 'completed' },
      { content: '汇总巡检结论、风险与证据缺口', status: 'completed' }
    ])
    service.finishAcpTask(taskId, { status: 'succeeded', summary: '巡检完成' })
    const { task, plan } = service.get({ taskId })
    expect(task.status).toBe('succeeded')
    expect(task.result?.unresolved).toEqual([])
    expect(plan?.steps.map(s => s.status)).toEqual(['done', 'done', 'done', 'done'])
    expect(task.result?.evidenceRefs).toEqual(
      expect.arrayContaining([
        expect.stringContaining('ops_list_connections'),
        expect.stringContaining('ops_ssh_task_guide')
      ])
    )
  })

  it('普通对话不补造工具证据', () => {
    const { service } = makeService()
    const taskId = service.beginAcpTask({ goal: '你好' })
    service.finishAcpTask(taskId, { status: 'succeeded' })
    expect(service.get({ taskId }).task).toMatchObject({ status: 'succeeded', result: { evidenceRefs: [] } })
  })

  it('区分部署执行与查询历史失败记录', () => {
    expect(acpToolFailure('ops_docker_action', { ok: false })).toBeTruthy()
    expect(acpToolFailure('ops_ssh_run_script', { status: 'succeeded', exitCode: 0, verifyStatus: 'failed' })).toBeTruthy()
    expect(acpToolFailure('ops_docker_deploy', { status: 'failed' })).toBeTruthy()
    expect(acpToolFailure('ops_release_deploy', { status: 'succeeded', healthStatus: 'failed' })).toBeTruthy()
    expect(acpToolFailure('ops_release_detail', { status: 'failed' })).toBeUndefined()
    expect(acpToolFailure('ops_docker_deploy', { status: 'succeeded', healthStatus: 'passed' })).toBeUndefined()
  })

  it('ACP 会话失败时不标记完成，错误脱敏并收敛任务', () => {
    const { service } = makeService()
    const taskId = service.beginAcpTask({ goal: '执行检查', title: '检查任务' })
    service.recordAcpToolResult(taskId, {
      tool: 'ops_ssh_metrics',
      ok: false,
      durationMs: 9,
      error: '连接失败 password=abc12345'
    })
    service.finishAcpTask(taskId, { status: 'failed', error: '执行失败 token=xyz98765' })
    const detail = service.get({ taskId })
    expect(detail.task.status).toBe('failed')
    expect(detail.plan?.steps[0].status).toBe('failed')
    expect(detail.plan?.steps[0].error).not.toContain('xyz98765')
    expect(JSON.stringify(detail)).not.toContain('xyz98765')
    expect(JSON.stringify(service.events({ taskId }))).not.toContain('abc12345')
  })

  it('取消与人工接管：通知 ACP 会话、收敛步骤并保持幂等', () => {
    const { service, pushes } = makeService()
    const cancelled: string[] = []
    service.setAcpCancelHandler((taskId) => cancelled.push(taskId))

    const cancelTask = service.beginAcpTask({ goal: '取消测试' })
    const cancelledDetail = service.cancel({ taskId: cancelTask })
    expect(cancelled).toEqual([cancelTask])
    expect(cancelledDetail.task.status).toBe('cancelled')
    expect(cancelledDetail.plan?.steps[0].status).toBe('cancelled')
    const finished = pushes.filter(
      (push) => push.taskId === cancelTask && push.event.type === 'finished'
    )
    expect(finished).toHaveLength(1)
    // 已终态再次取消幂等
    expect(service.cancel({ taskId: cancelTask }).task.status).toBe('cancelled')

    const takeoverTask = service.beginAcpTask({ goal: '接管测试' })
    const takeover = service.takeover({ taskId: takeoverTask, reason: '需要人工核对' })
    expect(takeover.task.status).toBe('manual_takeover')
    expect(takeover.plan?.steps[0].status).toBe('cancelled')
    expect(cancelled).toContain(takeoverTask)
    expect(service.get({ taskId: takeoverTask }).task.result?.summary).toContain('人工接管')
  })
})

describe('AgentTaskService 内部运行时审批、取消与重试', () => {
  const writePlan = (request: AgentPlanRequest): AgentPlanDraft =>
    request.previousPlan
      ? { title: '重试计划', goal: '执行脚本', steps: [stepDraft('s3', '查看连接')] }
      : {
          title: '执行脚本',
          goal: '执行脚本',
          steps: [
            stepDraft('s1', '执行修复脚本', { risk: 'write', toolHints: ['ops_ssh_run_script'] }),
            stepDraft('s2', '复核状态', { dependsOn: ['s1'] })
          ]
        }

  it('写步骤审批：缺少生产确认被拒绝，确认后执行写工具并成功', async () => {
    const { service, pushes } = makeService()
    const { tools } = registerRuntime(service, {
      plan: writePlan,
      decide: (request) => ({
        tool: request.step.id === 's1' ? 'ops_ssh_run_script' : 'ops_list_connections',
        args: { connectionId: 'c1', script: 'echo ok', password: 'abc12345' }
      }),
      reflect: () => ({ outcome: 'done', summary: '完成' }),
      tools: {
        ops_ssh_run_script: () => ({ ok: true, durationMs: 20, summary: '脚本退出码 0' }),
        ops_list_connections: () => ({ ok: true, durationMs: 5, summary: '返回 1 个连接' })
      }
    })
    const created = service.createInternalTask({
      goal: '执行脚本',
      scope: { targets: [{ id: 'c1', updatedAt: 'v1' }] }
    })
    const taskId = created.task.id
    service.startInternalTask(taskId)
    const approval = await waitForApproval(service, taskId)
    expect(approval).toMatchObject({
      taskId,
      stepId: 's1',
      env: 'prod',
      requiresProdConfirm: true,
      risk: 'high'
    })
    expect(approval.planHash).toMatch(/^[a-f0-9]{64}$/)
    expect(JSON.stringify(service.events({ taskId }))).not.toContain('abc12345')

    expect(() =>
      service.approve({ taskId, approvalId: approval.id, optionId: 'allow_once' })
    ).toThrow(/生产确认/)
    expect(() =>
      service.approve({ taskId, approvalId: approval.id, optionId: 'allow_session', confirmedProd: true })
    ).toThrow(/暂不支持本次对话允许/)
    expect(() =>
      service.approve({ taskId, approvalId: approval.id, optionId: 'allow_always', confirmedProd: true })
    ).toThrow(/不允许永久自动授权/)
    expect(service.get({ taskId }).approval?.id).toBe(approval.id)

    const approved = service.approve({
      taskId,
      approvalId: approval.id,
      optionId: 'allow_once',
      confirmedProd: true
    })
    expect(approved.approval).toBeNull()
    await service.waitForIdle(taskId)
    const done = service.get({ taskId })
    expect(done.task.status).toBe('succeeded')
    expect(done.plan?.steps.map((step) => step.status)).toEqual(['done', 'done'])
    expect(tools.calls.filter((call) => call.tool === 'ops_ssh_run_script')).toHaveLength(1)
    const approvalEvents = pushes
      .filter((push) => push.taskId === taskId && push.event.type === 'approval')
      .map((push) => (push.event.payload as Record<string, unknown>).status)
    expect(approvalEvents).toEqual(['requested', 'allowed'])
  })

  it('拒绝审批后不执行写工具并阻塞依赖步骤', async () => {
    const { service } = makeService()
    const { tools } = registerRuntime(service, {
      plan: writePlan,
      decide: (request) => ({
        tool: request.step.id === 's1' ? 'ops_ssh_run_script' : 'ops_list_connections',
        args: { connectionId: 'c1' }
      }),
      reflect: () => ({ outcome: 'done', summary: '完成' }),
      tools: {
        ops_ssh_run_script: () => ({ ok: true, durationMs: 20, summary: '不应执行' }),
        ops_list_connections: () => ({ ok: true, durationMs: 5, summary: '不应执行' })
      }
    })
    const taskId = service.createInternalTask({ goal: '执行脚本' }).task.id
    service.startInternalTask(taskId)
    const approval = await waitForApproval(service, taskId)
    service.approve({ taskId, approvalId: approval.id, optionId: null, confirmedProd: true })
    await service.waitForIdle(taskId)
    const detail = service.get({ taskId })
    expect(detail.task.status).toBe('failed')
    expect(detail.plan?.steps[0]).toMatchObject({ status: 'failed' })
    expect(detail.plan?.steps[0].error).toContain('审批被拒绝')
    expect(detail.plan?.steps[1]).toMatchObject({ status: 'blocked' })
    expect(tools.calls).toHaveLength(0)
  })

  it('审批超时自动拒绝；计划哈希变化使审批失效且不执行写工具', async () => {
    const timeout = makeService({ approvalTimeoutMs: 30 })
    const timeoutRuntime = registerRuntime(timeout.service, {
      plan: writePlan,
      decide: () => ({ tool: 'ops_ssh_run_script', args: { connectionId: 'c1' } }),
      reflect: () => ({ outcome: 'done', summary: '完成' }),
      tools: {
        ops_ssh_run_script: () => ({ ok: true, durationMs: 1, summary: '不应执行' }),
        ops_list_connections: () => ({ ok: true, durationMs: 1, summary: '不应执行' })
      }
    })
    const timeoutTask = timeout.service.createInternalTask({ goal: '执行脚本' }).task.id
    timeout.service.startInternalTask(timeoutTask)
    await timeout.service.waitForIdle(timeoutTask)
    const timedOut = timeout.service.get({ taskId: timeoutTask })
    expect(timedOut.task.status).toBe('failed')
    expect(timedOut.plan?.steps[0].error).toContain('审批超时')
    expect(timeoutRuntime.tools.calls).toHaveLength(0)

    const { service } = makeService()
    const { tools } = registerRuntime(service, {
      plan: writePlan,
      decide: () => ({ tool: 'ops_ssh_run_script', args: { connectionId: 'c1' } }),
      reflect: () => ({ outcome: 'done', summary: '完成' }),
      tools: {
        ops_ssh_run_script: () => ({ ok: true, durationMs: 1, summary: '不应执行' }),
        ops_list_connections: () => ({ ok: true, durationMs: 1, summary: '不应执行' })
      }
    })
    const taskId = service.createInternalTask({ goal: '执行脚本' }).task.id
    service.startInternalTask(taskId)
    const approval = await waitForApproval(service, taskId)
    const record = getAgentTask(taskId)!
    const nextPlan = validatePlan(
      {
        taskId,
        version: 2,
        title: '新计划',
        goal: '执行脚本',
        steps: [stepDraft('s9', '查看连接')],
        scope: record.task.scope,
        id: `plan-${taskId}-2`
      },
      catalog
    )
    replaceAgentPlan({ ...record.task, planVersion: 2 }, nextPlan)
    expect(() =>
      service.approve({
        taskId,
        approvalId: approval.id,
        optionId: 'allow_once',
        confirmedProd: true
      })
    ).toThrow(/审批已失效/)
    await service.waitForIdle(taskId)
    expect(service.get({ taskId }).task.status).toBe('failed')
    expect(tools.calls).toHaveLength(0)
  })

  it('取消内部运行时任务：pending 不调度，运行中步骤标记不确定副作用', async () => {
    const { service } = makeService()
    const control: { release?: () => void } = {}
    let markStarted: () => void = () => {}
    const toolStarted = new Promise<void>((resolve) => {
      markStarted = resolve
    })
    registerRuntime(service, {
      plan: () => ({
        title: '执行脚本',
        goal: '执行脚本',
        steps: [
          stepDraft('s1', '执行修复脚本', { risk: 'write', toolHints: ['ops_ssh_run_script'] }),
          stepDraft('s2', '复核状态', { dependsOn: ['s1'] })
        ]
      }),
      decide: () => ({ tool: 'ops_ssh_run_script', args: { connectionId: 'c1' } }),
      reflect: () => ({ outcome: 'done', summary: '完成' }),
      tools: {
        ops_ssh_run_script: () => {
          markStarted()
          return new Promise<AgentToolObservation>((done) => {
            control.release = () => done({ ok: true, durationMs: 10, summary: '脚本执行完成' })
          })
        },
        ops_list_connections: () => ({ ok: true, durationMs: 1, summary: '不应执行' })
      }
    })
    const taskId = service.createInternalTask({ goal: '执行脚本' }).task.id
    service.startInternalTask(taskId)
    const approval = await waitForApproval(service, taskId)
    service.approve({ taskId, approvalId: approval.id, optionId: 'allow_once', confirmedProd: true })
    await toolStarted
    service.cancel({ taskId })
    control.release?.()
    await service.waitForIdle(taskId)
    const detail = service.get({ taskId })
    expect(detail.task.status).toBe('cancelled')
    expect(detail.plan?.steps[0].status).toBe('cancelled')
    expect(detail.plan?.steps[0].summary).toContain('可能仍会生效')
    expect(detail.plan?.steps[1].status).toBe('cancelled')
    expect(detail.plan?.steps[1].summary).toContain('未执行')
  })

  it('重试只允许内部任务的失败/阻塞步骤，并重置步骤与依赖', async () => {
    const { service } = makeService()
    const created = service.createInternalTask({ goal: '重试测试' })
    const taskId = created.task.id
    const base = getAgentTask(taskId)!.task
    saveAgentTask({ ...base, status: 'running', startedAt: 1 })
    const plan = validatePlan(
      {
        taskId,
        version: 1,
        title: '重试计划',
        goal: '重试测试',
        steps: [
          stepDraft('s1', '查看连接'),
          stepDraft('s2', '复核状态', { dependsOn: ['s1'] })
        ],
        id: `plan-${taskId}-1`
      },
      catalog
    )
    plan.steps[0].status = 'failed'
    plan.steps[0].error = '连接失败'
    plan.steps[1].status = 'blocked'
    replaceAgentPlan({ ...base, status: 'running', planVersion: 1 }, plan)
    saveAgentTask({ ...getAgentTask(taskId)!.task, status: 'failed' })

    const ran: string[] = []
    service.setInternalRunner(async (id) => {
      ran.push(id)
      return getAgentTask(id)!.task
    })
    const retried = service.retryStep({ taskId, stepId: 's1' })
    expect(retried.task.status).toBe('running')
    expect(retried.plan?.steps.map((step) => step.status)).toEqual(['pending', 'pending'])
    await service.waitForIdle(taskId)
    expect(ran).toEqual([taskId])
    expect(() => service.retryStep({ taskId, stepId: 's1' })).toThrow(/仅失败或阻塞/)

    const acpTask = service.beginAcpTask({ goal: '外部任务' })
    expect(() => service.retryStep({ taskId: acpTask, stepId: 'run' })).toThrow(/不支持单步重试/)
  })

  it('未注册内部执行器时拒绝启动与重试，不产生伪进度', () => {
    const { service } = makeService()
    const taskId = service.createInternalTask({ goal: '不能执行' }).task.id
    expect(() => service.startInternalTask(taskId)).toThrow(/内部运行时尚未接入/)
    const record = getAgentTask(taskId)!
    expect(record.task.status).toBe('queued')
  })
})

it('A19 重开任务库后收敛已审批但没有回执的任务，不重放或误报未执行',()=>{
  const {service}=makeService()
  const taskId=service.beginAcpTask({goal:'更新服务'})
  for (const status of ['requested','allowed'] as const) {
    service.recordAcpApproval(taskId,{approvalId:'a',title:'更新服务',status})
  }
  const completed=service.beginAcpTask({goal:'你好'})
  service.finishAcpTask(completed,{status:'succeeded'})
  closeAgentTaskDb()
  const restarted=makeService().service
  expect(restarted.recoverInterruptedTasks()).toBe(1)
  const detail=restarted.get({taskId})
  expect(detail.task.status).toBe('manual_takeover')
  expect(detail.task.result?.unresolved.join()).toContain('缺少变更回执')
  expect(detail.plan?.steps[0].summary).not.toContain('未执行')
  expect(restarted.get({taskId:completed}).task.status).toBe('succeeded')
  expect(restarted.recoverInterruptedTasks()).toBe(0)
})

describe('137 后台任务',()=>{
  const scope={targets:[{id:'ssh-demo',updatedAt:'r1'}]}
  it('SQLite 重开保留后台进度、原始回执与未决审批，不恢复旧授权',()=>{
    const {service,pushes}=makeService()
    const taskId=service.beginAcpTask({goal:'检查服务后重启',scope,verifyOnly:true})
    const planHash=service.background({taskId}).plan!.planHash
    service.background({taskId})
    expect(pushes.filter(p=>p.event.type==='background')).toHaveLength(1)
    service.recordAcpToolResult(taskId,{tool:'ops_service_status',ok:true,durationMs:1})
    service.recordAcpApproval(taskId,{approvalId:'old-ticket',title:'重启服务',status:'requested'})
    expect(pushes.at(-1)).toMatchObject({background:true,event:{type:'approval'}})
    closeAgentTaskDb()
    const restarted=makeService().service
    expect(restarted.recoverInterruptedTasks()).toBe(1)
    expect(restarted.recoverInterruptedTasks()).toBe(0)
    const detail=restarted.get({taskId})
    expect(detail.approval).toBeNull()
    expect(detail.task.backgroundAt).toBeDefined()
    expect(detail.task.result?.evidenceRefs.length).toBeGreaterThan(0)
    const request={taskId,planHash,confirmed:true as const}
    const checkpoint=restarted.checkpoint(request,scope)
    expect(checkpoint.verifyOnly).toBe(true)
    expect(checkpoint.context).toContain('ops_service_status')
    expect(checkpoint.context).not.toContain('old-ticket')
    expect(()=>restarted.checkpoint({...request,planHash:'wrong'},scope)).toThrow('计划')
    expect(checkpoint.context).toContain('expired')
    expect(()=>restarted.checkpoint({...request,confirmed:false},scope)).toThrow('确认')
    expect(()=>restarted.checkpoint(request,{targets:[{id:'ssh-demo',updatedAt:'r2'}]})).toThrow('修订')
    expect(()=>restarted.checkpoint(request,{...scope,moduleAdmin:true})).toThrow('范围')
    expect(()=>restarted.approve({taskId,approvalId:'old-ticket',optionId:'allow_once'})).toThrow()
  })
  it('后台取消仅中断一次，不能续跑已取消任务',()=>{
    const {service,pushes}=makeService()
    const cancel=vi.fn()
    service.setAcpCancelHandler(cancel)
    const taskId=service.beginAcpTask({goal:'查询内存',scope})
    const planHash=service.background({taskId}).plan!.planHash
    service.cancel({taskId})
    service.cancel({taskId})
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(pushes.at(-1)).toMatchObject({background:true,event:{type:'finished',payload:{status:'cancelled'}}})
    expect(()=>service.background({taskId})).toThrow()
    expect(()=>service.checkpoint({taskId,planHash,confirmed:true},scope)).toThrow()
  })
  it('正常退出记录中断，续查独立收口，不改原任务，缺新证据不算成功',()=>{
    const {service}=makeService()
    const taskId=service.beginAcpTask({goal:'核实部署状态',scope})
    service.background({taskId})
    service.interruptBackground(taskId)
    service.finishAcpTask(taskId,{status:'cancelled',summary:'引擎关闭'})
    expect(service.get({taskId}).task.status).toBe('manual_takeover')
    for (const tool of ['none','ops_list_connections','ops_deploy_status']) {
      const id=service.beginAcpTask({goal:'核实部署状态',scope,resumedFrom:taskId})
      if (tool!=='none') service.recordAcpToolResult(id,{tool,ok:true,durationMs:1})
      service.finishAcpTask(id,{status:'succeeded',summary:'已查询'})
      expect(service.get({taskId:id}).task).toMatchObject({resumedFrom:taskId,status:tool==='ops_deploy_status'?'succeeded':'failed'})
    }
    expect(service.get({taskId}).task.status).toBe('manual_takeover')
  })
})
