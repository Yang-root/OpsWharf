import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentPlanStep,
  AgentTaskDetail,
  AgentTaskEvent,
  AgentTaskEventPush
} from '@shared/api'
import { useAgentTaskStore } from './agent-task.store'

function step(overrides: Partial<AgentPlanStep> = {}): AgentPlanStep {
  return {
    id: 's1',
    index: 0,
    title: '查看连接',
    description: '列出连接',
    status: 'in_progress',
    dependsOn: [],
    toolHints: [],
    expectedOutcome: '返回至少一个连接',
    risk: 'read',
    approvalRequired: false,
    attempts: 1,
    maxAttempts: 2,
    evidenceRefs: [],
    artifactRefs: [],
    ...overrides
  }
}

function detail(id: string, overrides: Partial<AgentTaskDetail> = {}): AgentTaskDetail {
  const steps = overrides.plan?.steps ?? [step()]
  return {
    task: {
      id,
      title: `任务 ${id}`,
      goal: '检查主机状态',
      mode: 'agent',
      driver: 'acp',
      status: 'running',
      planVersion: 1,
      budget: {
        maxSteps: 12,
        maxModelCalls: 24,
        maxToolCalls: 30,
        maxReplans: 2,
        stepTimeoutMs: 120_000,
        taskTimeoutMs: 900_000,
        usedModelCalls: 0,
        usedToolCalls: 0,
        usedReplans: 0
      },
      modelRef: null,
      role: 'general',
      createdAt: 1000,
      startedAt: 1000
    },
    plan: {
      id: `plan-${id}`,
      taskId: id,
      version: 1,
      title: '测试计划',
      goal: '检查主机状态',
      mode: 'agent',
      assumptions: [],
      constraints: [],
      steps,
      planHash: 'a'.repeat(64),
      createdAt: 1000,
      updatedAt: 1000
    },
    approval: null,
    ...overrides
  }
}

function event(
  taskId: string,
  seq: number,
  type: AgentTaskEvent['type'] = 'step_updated'
): AgentTaskEvent {
  if (type === 'step_updated') {
    return {
      id: `e-${seq}`,
      taskId,
      stepId: 's1',
      seq,
      type,
      payload: { stepId: 's1', status: 'in_progress', title: '查看连接' },
      createdAt: 1000 + seq
    }
  }
  return {
    id: `e-${seq}`,
    taskId,
    stepId: 's1',
    seq,
    type: 'thought_summary',
    payload: { text: `摘要 ${seq}` },
    createdAt: 1000 + seq
  }
}

interface ApiStub {
  get: ReturnType<typeof vi.fn>
  events: ReturnType<typeof vi.fn>
  cancel: ReturnType<typeof vi.fn>
  approve: ReturnType<typeof vi.fn>
  retryStep: ReturnType<typeof vi.fn>
  takeover: ReturnType<typeof vi.fn>
  onEvent: ReturnType<typeof vi.fn>
}

let api: ApiStub
let listener: ((push: AgentTaskEventPush) => void) | null = null

beforeEach(() => {
  listener = null
  api = {
    get: vi.fn(async ({ taskId }: { taskId: string }) => detail(taskId)),
    events: vi.fn(async () => [event('t1', 1)]),
    cancel: vi.fn(async ({ taskId }: { taskId: string }) => detail(taskId)),
    approve: vi.fn(async ({ taskId }: { taskId: string }) => detail(taskId)),
    retryStep: vi.fn(async ({ taskId }: { taskId: string }) => detail(taskId)),
    takeover: vi.fn(async ({ taskId }: { taskId: string }) => detail(taskId)),
    onEvent: vi.fn((cb: (push: AgentTaskEventPush) => void) => {
      listener = cb
      return () => {}
    })
  }
  vi.stubGlobal('window', { api: { agentTask: api } })
  useAgentTaskStore.setState(useAgentTaskStore.getInitialState())
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('Agent 任务前端 store（按任务编号隔离）', () => {
  it('按任务编号加载详情与事件，订阅一次，默认不展开步骤详情', async () => {
    await useAgentTaskStore.getState().ensure('t1')
    const view = useAgentTaskStore.getState().views.t1
    expect(view.detail?.task.id).toBe('t1')
    expect(view.events.map((item) => item.seq)).toEqual([1])
    expect(view.loading).toBe(false)
    expect(view.error).toBeNull()
    expect(view.expandedStepId).toBeNull()
    expect(api.get).toHaveBeenCalledWith({ taskId: 't1' })
    expect(api.events).toHaveBeenCalledWith({ taskId: 't1', afterSeq: 0, limit: 500 })
    expect(listener).toBeTypeOf('function')

    // 再次 ensure 不重复请求
    api.get.mockClear()
    api.events.mockClear()
    await useAgentTaskStore.getState().ensure('t1')
    expect(api.get).not.toHaveBeenCalled()
    expect(api.events).not.toHaveBeenCalled()
  })

  it('任务不存在或读取失败时记录错误且不阻塞其他任务', async () => {
    api.get.mockRejectedValueOnce(new Error('任务不存在或已删除'))
    await useAgentTaskStore.getState().ensure('missing')
    const missing = useAgentTaskStore.getState().views.missing
    expect(missing.detail).toBeNull()
    expect(missing.loading).toBe(false)
    expect(missing.error).toContain('任务不存在')

    await useAgentTaskStore.getState().ensure('t2')
    expect(useAgentTaskStore.getState().views.t2.detail?.task.id).toBe('t2')
  })

  it('实时事件只更新已挂载任务：重复忽略、增量合并、缺口按 afterSeq 补齐', async () => {
    await useAgentTaskStore.getState().ensure('t1')
    api.get.mockClear()
    api.events.mockClear()

    // 未挂载的任务事件直接忽略，等组件 ensure 时全量拉取
    useAgentTaskStore.getState().handleEvent({ taskId: 't9', event: event('t9', 1) })
    expect(api.get).not.toHaveBeenCalled()

    // 重复序号忽略
    useAgentTaskStore.getState().handleEvent({ taskId: 't1', event: event('t1', 1) })
    expect(api.get).not.toHaveBeenCalled()

    // 连续序号增量应用并刷新详情
    useAgentTaskStore.getState().handleEvent({ taskId: 't1', event: event('t1', 2, 'thought_summary') })
    expect(useAgentTaskStore.getState().views.t1.events.map((item) => item.seq)).toEqual([1, 2])
    await vi.waitFor(() =>
      expect(api.get).toHaveBeenCalledWith({ taskId: 't1' })
    )

    // 序号跳跃时补齐中间事件
    api.events.mockResolvedValueOnce([
      event('t1', 3, 'thought_summary'),
      event('t1', 4, 'thought_summary')
    ])
    useAgentTaskStore
      .getState()
      .handleEvent({ taskId: 't1', event: event('t1', 4, 'thought_summary') })
    await vi.waitFor(() =>
      expect(useAgentTaskStore.getState().views.t1.events.map((item) => item.seq)).toEqual([
        1, 2, 3, 4
      ])
    )
    expect(api.events).toHaveBeenCalledWith({ taskId: 't1', afterSeq: 2, limit: 500 })
  })

  it('任务完成自动收起；用户手动展开后刷新不会再次收起，历史完成任务默认收起', async () => {
    await useAgentTaskStore.getState().ensure('t1')
    expect(useAgentTaskStore.getState().views.t1.collapsed).toBe(false)

    const succeeded = detail('t1')
    succeeded.task.status = 'succeeded'
    api.get.mockResolvedValueOnce(succeeded)
    await useAgentTaskStore.getState().refresh('t1')
    expect(useAgentTaskStore.getState().views.t1.collapsed).toBe(true)

    useAgentTaskStore.getState().setCollapsed('t1', false)
    expect(useAgentTaskStore.getState().views.t1.collapsed).toBe(false)
    api.get.mockResolvedValueOnce(succeeded)
    await useAgentTaskStore.getState().refresh('t1')
    expect(useAgentTaskStore.getState().views.t1.collapsed).toBe(false)

    api.get.mockResolvedValueOnce(succeeded)
    await useAgentTaskStore.getState().ensure('t-done')
    expect(useAgentTaskStore.getState().views['t-done'].collapsed).toBe(true)
  })

  it('取消、审批、重试、接管与折叠按任务隔离，错误保留不被刷新清除', async () => {
    await useAgentTaskStore.getState().ensure('t1')
    await useAgentTaskStore.getState().ensure('t2')
    const target = detail('t1')

    useAgentTaskStore.getState().setCollapsed('t1', true)
    expect(useAgentTaskStore.getState().views.t1.collapsed).toBe(true)
    expect(useAgentTaskStore.getState().views.t2.collapsed).toBe(false)

    await useAgentTaskStore.getState().cancel('t1')
    expect(api.cancel).toHaveBeenCalledWith({ taskId: 't1' })
    expect(useAgentTaskStore.getState().views.t1.detail).toEqual(target)

    await useAgentTaskStore.getState().approve('t1', {
      approvalId: 'ap-1',
      optionId: 'allow_once',
      confirmedProd: true
    })
    expect(api.approve).toHaveBeenCalledWith({
      taskId: 't1',
      approvalId: 'ap-1',
      optionId: 'allow_once',
      confirmedProd: true
    })

    await useAgentTaskStore.getState().retryStep('t1', 's1')
    expect(api.retryStep).toHaveBeenCalledWith({ taskId: 't1', stepId: 's1' })

    await useAgentTaskStore.getState().takeover('t2')
    expect(api.takeover).toHaveBeenCalledWith({ taskId: 't2' })

    useAgentTaskStore.getState().toggleStep('t1', 's1')
    expect(useAgentTaskStore.getState().views.t1.expandedStepId).toBe('s1')
    expect(useAgentTaskStore.getState().views.t2.expandedStepId).toBeNull()
    useAgentTaskStore.getState().toggleStep('t1', 's1')
    expect(useAgentTaskStore.getState().views.t1.expandedStepId).toBeNull()

    api.approve.mockRejectedValueOnce(new Error('该操作作用于生产连接，请勾选生产确认后再允许'))
    await useAgentTaskStore
      .getState()
      .approve('t1', { approvalId: 'ap-2', optionId: 'allow_once' })
    await vi.waitFor(() => expect(api.get).toHaveBeenCalled())
    expect(useAgentTaskStore.getState().views.t1.error).toContain('生产确认')
    useAgentTaskStore.getState().clearError('t1')
    expect(useAgentTaskStore.getState().views.t1.error).toBeNull()
  })
})
