import { describe, expect, it } from 'vitest'
import type {
  AgentPlanStep,
  AgentTask,
  AgentTaskBudget,
  AgentTaskEvent,
  AgentTaskEventDraft,
  AgentTaskPlan
} from '../../../shared/contracts/agent-task'
import {
  AgentTaskRuntime,
  type AgentApprovalDecision,
  type AgentApprovalPort,
  type AgentApprovalRequestInput,
  type AgentDecisionDraft,
  type AgentDecisionRequest,
  type AgentModelPort,
  type AgentPlanDraft,
  type AgentPlanRequest,
  type AgentReflectDraft,
  type AgentReflectRequest,
  type AgentRuntimeStore,
  type AgentToolCallRequest,
  type AgentToolDescriptor,
  type AgentToolObservation,
  type AgentToolPort
} from './runtime'

function budget(overrides: Partial<AgentTaskBudget> = {}): AgentTaskBudget {
  return {
    maxSteps: 12,
    maxModelCalls: 24,
    maxToolCalls: 30,
    maxReplans: 2,
    stepTimeoutMs: 120_000,
    taskTimeoutMs: 900_000,
    usedModelCalls: 0,
    usedToolCalls: 0,
    usedReplans: 0,
    ...overrides
  }
}

function makeTask(overrides: Partial<AgentTask> = {}): AgentTask {
  return {
    id: 't1',
    title: '测试任务',
    goal: '检查主机状态',
    mode: 'agent',
    driver: 'internal',
    status: 'queued',
    planVersion: 0,
    budget: budget(),
    modelRef: null,
    role: 'general',
    createdAt: 1000,
    ...overrides
  }
}

class MemoryStore implements AgentRuntimeStore {
  tasks = new Map<string, AgentTask>()
  plans = new Map<string, AgentTaskPlan[]>()
  events = new Map<string, AgentTaskEvent[]>()
  cancelled = new Set<string>()
  private seq = 0

  constructor(task: AgentTask, plan: AgentTaskPlan | null = null) {
    this.tasks.set(task.id, clone(task))
    if (plan) this.plans.set(task.id, [clone(plan)])
  }

  get(taskId: string): { task: AgentTask; plan: AgentTaskPlan | null } | null {
    const task = this.tasks.get(taskId)
    if (!task) return null
    const plan = this.plans.get(taskId)?.find((item) => item.version === task.planVersion) ?? null
    return { task: clone(task), plan: plan ? clone(plan) : null }
  }

  saveTask(task: AgentTask): void {
    this.tasks.set(task.id, clone(task))
  }

  replacePlan(task: AgentTask, plan: AgentTaskPlan): void {
    this.tasks.set(task.id, clone(task))
    const versions = this.plans.get(task.id) ?? []
    const next = [...versions.filter((item) => item.version !== plan.version), clone(plan)].sort(
      (left, right) => left.version - right.version
    )
    this.plans.set(task.id, next)
  }

  saveStep(taskId: string, planVersion: number, step: AgentPlanStep): void {
    const version = this.plans.get(taskId)?.find((item) => item.version === planVersion)
    if (!version) throw new Error('计划版本不存在')
    version.steps = version.steps.map((item) => (item.id === step.id ? clone(step) : item))
  }

  addEvent(taskId: string, draft: AgentTaskEventDraft): AgentTaskEvent {
    this.seq += 1
    const existing = this.events.get(taskId) ?? []
    const seq = existing.reduce((max, event) => Math.max(max, event.seq), 0) + 1
    const event = {
      ...draft,
      id: `e-${this.seq}`,
      taskId,
      seq,
      createdAt: 5000 + this.seq
    } as AgentTaskEvent
    this.events.set(taskId, [...existing, event])
    return event
  }

  isCancelled(taskId: string): boolean {
    return this.cancelled.has(taskId)
  }

  planVersions(taskId: string): AgentTaskPlan[] {
    return this.plans.get(taskId) ?? []
  }

  taskEvents(taskId: string): AgentTaskEvent[] {
    return this.events.get(taskId) ?? []
  }
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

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

const readCatalog: AgentToolDescriptor[] = [
  { name: 'ops_list_connections', description: '列出连接', write: false },
  { name: 'ops_ssh_metrics', description: '主机指标', write: false },
  { name: 'ops_ssh_run_script', description: '执行脚本', write: true }
]

function modelStub(handlers: {
  plan: (request: AgentPlanRequest) => AgentPlanDraft | Promise<AgentPlanDraft>
  decide: (request: AgentDecisionRequest) => AgentDecisionDraft | Promise<AgentDecisionDraft>
  reflect: (request: AgentReflectRequest) => AgentReflectDraft | Promise<AgentReflectDraft>
}): { port: AgentModelPort; requests: { plan: AgentPlanRequest[]; decide: AgentDecisionRequest[]; reflect: AgentReflectRequest[] } } {
  const requests = { plan: [] as AgentPlanRequest[], decide: [] as AgentDecisionRequest[], reflect: [] as AgentReflectRequest[] }
  return {
    requests,
    port: {
      plan: async (request) => {
        requests.plan.push(request)
        return handlers.plan(request)
      },
      decide: async (request) => {
        requests.decide.push(request)
        return handlers.decide(request)
      },
      reflect: async (request) => {
        requests.reflect.push(request)
        return handlers.reflect(request)
      }
    }
  }
}

function toolStub(
  catalog: AgentToolDescriptor[],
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
        if (!handler) {
          return { ok: false, durationMs: 1, summary: '', error: `未实现工具 ${request.tool}` }
        }
        return await handler(request.args, request.signal)
      }
    }
  }
}

function approvalStub(
  decide: (input: AgentApprovalRequestInput) => { allowed: boolean; reason?: string },
  confirm: (input: { taskId: string; stepId: string; approvalId: string; planHash: string }) => boolean = () => true
): { port: AgentApprovalPort; requests: AgentApprovalRequestInput[]; confirms: string[] } {
  const requests: AgentApprovalRequestInput[] = []
  const confirms: string[] = []
  let index = 0
  return {
    requests,
    confirms,
    port: {
      request: async (input): Promise<AgentApprovalDecision> => {
        requests.push(input)
        index += 1
        const result = decide(input)
        return { approvalId: `ap-${index}`, ...result }
      },
      confirm: (input) => {
        confirms.push(input.planHash)
        return confirm(input)
      }
    }
  }
}

function runtimeFor(
  store: MemoryStore,
  model: AgentModelPort,
  tools: AgentToolPort,
  approvals: AgentApprovalPort
): AgentTaskRuntime {
  return new AgentTaskRuntime({ store, model, tools, approvals })
}

describe('Internal ReAct 运行时', () => {
  it('按依赖顺序执行多步只读工具并记录证据与事件', async () => {
    const store = new MemoryStore(makeTask())
    const model = modelStub({
      plan: () => ({
        title: '核对主机',
        goal: '检查主机状态',
        steps: [stepDraft('s1', '查看连接'), stepDraft('s2', '采集指标', { dependsOn: ['s1'] })]
      }),
      decide: (request) => ({
        tool: request.step.id === 's1' ? 'ops_list_connections' : 'ops_ssh_metrics',
        args: { connectionId: 'c1' },
        rationale: `执行 ${request.step.title}`
      }),
      reflect: (request) => ({ outcome: 'done', summary: `${request.step.title} 完成` })
    })
    const tools = toolStub(readCatalog, {
      ops_list_connections: () => ({ ok: true, durationMs: 12, summary: '返回 2 个连接' }),
      ops_ssh_metrics: () => ({ ok: true, durationMs: 30, summary: 'CPU 12%' })
    })
    const approvals = approvalStub(() => ({ allowed: false }))
    const task = await runtimeFor(store, model.port, tools.port, approvals.port).run('t1')

    expect(task.status).toBe('succeeded')
    expect(task.planVersion).toBe(1)
    expect(task.result?.summary).toContain('任务已完成')
    expect(task.budget.usedModelCalls).toBe(5)
    expect(task.budget.usedToolCalls).toBe(2)
    expect(tools.calls.map((call) => call.tool)).toEqual(['ops_list_connections', 'ops_ssh_metrics'])
    const loaded = store.get('t1')!
    expect(loaded.plan?.steps.map((step) => step.status)).toEqual(['done', 'done'])
    expect(loaded.plan?.steps.every((step) => step.evidenceRefs.length === 1)).toBe(true)
    const types = store.taskEvents('t1').map((event) => event.type)
    expect(types).toContain('plan_updated')
    expect(types).toContain('tool_call')
    expect(types).toContain('tool_result')
    expect(types.filter((type) => type === 'step_updated').length).toBeGreaterThanOrEqual(4)
    expect(types[types.length - 1]).toBe('finished')
    expect(approvals.requests).toHaveLength(0)
  })

  it('写步骤进入审批，批准后执行并绑定计划哈希', async () => {
    const store = new MemoryStore(makeTask())
    const model = modelStub({
      plan: () => ({
        title: '执行脚本',
        goal: '检查主机状态',
        steps: [stepDraft('s1', '执行修复脚本', { risk: 'write', toolHints: ['ops_ssh_run_script'] })]
      }),
      decide: () => ({ tool: 'ops_ssh_run_script', args: { connectionId: 'c1', script: 'echo ok' } }),
      reflect: () => ({ outcome: 'done', summary: '执行成功' })
    })
    const tools = toolStub(readCatalog, {
      ops_ssh_run_script: () => ({ ok: true, durationMs: 40, summary: '脚本退出码 0' })
    })
    const approvals = approvalStub(() => ({ allowed: true }))
    const task = await runtimeFor(store, model.port, tools.port, approvals.port).run('t1')
    expect(task.status).toBe('succeeded')
    expect(approvals.requests).toHaveLength(1)
    expect(approvals.requests[0]).toMatchObject({
      taskId: 't1',
      stepId: 's1',
      planHash: store.planVersions('t1')[0].planHash,
      tool: 'ops_ssh_run_script'
    })
    expect(approvals.confirms).toEqual([store.planVersions('t1')[0].planHash])
    expect(tools.calls).toHaveLength(1)
  })

  it('审批拒绝、超时或审批失效时不执行写工具并阻塞依赖步骤', async () => {
    for (const scenario of [
      { allowed: false, reason: 'denied', confirm: true, expects: /审批被拒绝/ },
      { allowed: false, reason: 'expired', confirm: true, expects: /审批超时/ },
      { allowed: true, reason: undefined, confirm: false, expects: /审批已失效/ }
    ]) {
      const store = new MemoryStore(makeTask())
      const model = modelStub({
        plan: () => ({
          title: '执行脚本',
          goal: '检查主机状态',
          steps: [
            stepDraft('s1', '执行修复脚本', { risk: 'write', toolHints: ['ops_ssh_run_script'] }),
            stepDraft('s2', '复核状态', { dependsOn: ['s1'] })
          ]
        }),
        decide: (request) => ({
          tool: request.step.id === 's1' ? 'ops_ssh_run_script' : 'ops_ssh_metrics',
          args: { connectionId: 'c1' }
        }),
        reflect: () => ({ outcome: 'done', summary: '完成' })
      })
      const tools = toolStub(readCatalog, {
        ops_ssh_run_script: () => ({ ok: true, durationMs: 20, summary: '脚本退出码 0' }),
        ops_ssh_metrics: () => ({ ok: true, durationMs: 10, summary: 'CPU 10%' })
      })
      const approvals = approvalStub(
        () => ({ allowed: scenario.allowed, ...(scenario.reason ? { reason: scenario.reason } : {}) }),
        () => scenario.confirm
      )
      const task = await runtimeFor(store, model.port, tools.port, approvals.port).run('t1')
      expect(task.status).toBe('failed')
      expect(tools.calls).toHaveLength(0)
      const steps = store.get('t1')!.plan!.steps
      expect(steps[0].status).toBe('failed')
      expect(steps[0].error).toMatch(scenario.expects)
      expect(steps[1].status).toBe('blocked')
      expect(steps[1].error).toContain('依赖步骤未完成')
    }
  })

  it('工具失败后缺少证据不能标记完成', async () => {
    const store = new MemoryStore(makeTask())
    const model = modelStub({
      plan: () => ({ title: '检查', goal: '检查主机状态', steps: [stepDraft('s1', '查看连接')] }),
      decide: () => ({ tool: 'ops_list_connections', args: {} }),
      reflect: () => ({ outcome: 'done', summary: '模型声称完成' })
    })
    const tools = toolStub(readCatalog, {
      ops_list_connections: () => ({ ok: false, durationMs: 5, summary: '', error: '连接失败' })
    })
    const approvals = approvalStub(() => ({ allowed: false }))
    const task = await runtimeFor(store, model.port, tools.port, approvals.port).run('t1')
    expect(task.status).toBe('failed')
    const step = store.get('t1')!.plan!.steps[0]
    expect(step.status).toBe('failed')
    expect(step.error).toContain('缺少可验证的工具证据')
    expect(step.evidenceRefs).toEqual([])
  })

  it('工具失败后按反思重试并最终成功', async () => {
    const store = new MemoryStore(makeTask())
    let attempt = 0
    const model = modelStub({
      plan: () => ({ title: '检查', goal: '检查主机状态', steps: [stepDraft('s1', '查看连接')] }),
      decide: () => ({ tool: 'ops_list_connections', args: { connectionId: 'c1' } }),
      reflect: (request) => {
        if (request.observation.ok) return { outcome: 'done', summary: '成功' }
        return { outcome: 'retry', reason: '短暂失败，重试' }
      }
    })
    const tools = toolStub(readCatalog, {
      ops_list_connections: () => {
        attempt += 1
        return attempt === 1
          ? { ok: false, durationMs: 5, summary: '', error: '连接超时' }
          : { ok: true, durationMs: 8, summary: '返回 1 个连接' }
      }
    })
    const approvals = approvalStub(() => ({ allowed: false }))
    const task = await runtimeFor(store, model.port, tools.port, approvals.port).run('t1')
    expect(task.status).toBe('succeeded')
    expect(model.requests.decide).toHaveLength(2)
    expect(model.requests.reflect).toHaveLength(2)
    expect(store.get('t1')!.plan!.steps[0]).toMatchObject({ status: 'done', attempts: 2 })
  })

  it('检测重复工具调用循环并停止', async () => {
    const store = new MemoryStore(makeTask())
    const model = modelStub({
      plan: () => ({
        title: '循环',
        goal: '检查主机状态',
        steps: [stepDraft('s1', '查看连接', { maxAttempts: 3 })]
      }),
      decide: () => ({ tool: 'ops_list_connections', args: { connectionId: 'c1' } }),
      reflect: () => ({ outcome: 'retry', reason: '再试一次' })
    })
    const tools = toolStub(readCatalog, {
      ops_list_connections: () => ({ ok: true, durationMs: 5, summary: '返回 1 个连接' })
    })
    const approvals = approvalStub(() => ({ allowed: false }))
    const task = await runtimeFor(store, model.port, tools.port, approvals.port).run('t1')
    expect(task.status).toBe('failed')
    expect(tools.calls).toHaveLength(2)
    expect(store.get('t1')!.plan!.steps[0].error).toContain('重复工具调用')
  })

  it('反思要求重规划时生成新版本计划并继续执行', async () => {
    const store = new MemoryStore(makeTask())
    const model = modelStub({
      plan: (request) =>
        request.previousPlan
          ? {
              title: '新方案',
              goal: '检查主机状态',
              steps: [stepDraft('s3', '改用指标采集', {expectedOutcome:'确认测试主机在线'})]
            }
          : { title: '旧方案', goal: '检查主机状态', steps: [stepDraft('s1', '查看连接', {expectedOutcome:'确认测试主机在线'})] },
      decide: (request) => ({
        tool: request.step.id === 's1' ? 'ops_list_connections' : 'ops_ssh_metrics',
        args: {}
      }),
      reflect: (request) =>
        request.step.id === 's1' && !request.observation.ok
          ? { outcome: 'replan', reason: '连接读取失败，改用主机指标' }
          : { outcome: 'done', summary: '完成' }
    })
    const tools = toolStub(readCatalog, {
      ops_list_connections: () => ({ ok: false, durationMs: 3, summary: '', error: '无法读取连接' }),
      ops_ssh_metrics: () => ({ ok: true, durationMs: 9, summary: 'CPU 20%' })
    })
    const approvals = approvalStub(() => ({ allowed: false }))
    const task = await runtimeFor(store, model.port, tools.port, approvals.port).run('t1')
    expect(task.status).toBe('succeeded')
    expect(task.planVersion).toBe(2)
    expect(task.budget.usedReplans).toBe(1)
    expect(model.requests.plan).toHaveLength(2)
    expect(model.requests.plan[1].previousPlan?.version).toBe(1)
    expect(model.requests.plan[1].reason).toContain('连接读取失败')
    expect(store.planVersions('t1').map((item) => item.version)).toEqual([1, 2])
    const planEvents = store.taskEvents('t1').filter((event) => event.type === 'plan_updated')
    expect(planEvents).toHaveLength(2)
    const replanned = planEvents[1].payload as Record<string, unknown>
    expect(replanned).toMatchObject({ version: 2, diff: { added: ['s3'], removed: ['s1'], changed: [] } })
  })

  it('重规划不能删除失败的验收条件',async()=>{
    const store = new MemoryStore(makeTask())
    const model = modelStub({
      plan:request=>({title:'检查',goal:'检查主机状态',steps:[request.previousPlan ?
        stepDraft('s2','查看连接') : stepDraft('s1','采集指标')]}),
      decide:()=>({tool:'ops_ssh_metrics',args:{}}),
      reflect:()=>({outcome:'replan',reason:'采集失败'})
    })
    const tools=toolStub(readCatalog,{ops_ssh_metrics:()=>({ok:false,durationMs:1,summary:'采集失败'})})
    const approvals=approvalStub(()=>({allowed:false}))
    const task=await runtimeFor(store,model.port,tools.port,approvals.port).run('t1')
    expect(task.status).toBe('failed')
    expect(tools.calls).toHaveLength(1)
  })

  it('取消后不再调度后续步骤并如实标记未确定副作用', async () => {
    let store!: MemoryStore
    const planner = () => ({
      title: '检查',
      goal: '检查主机状态',
      steps: [stepDraft('s1', '查看连接'), stepDraft('s2', '采集指标', { dependsOn: ['s1'] })]
    })
    store = new MemoryStore(makeTask())
    const model = modelStub({
      plan: planner,
      decide: (request) => ({ tool: request.step.id === 's1' ? 'ops_list_connections' : 'ops_ssh_metrics', args: {} }),
      reflect: () => ({ outcome: 'done', summary: '完成' })
    })
    const tools = toolStub(readCatalog, {
      ops_list_connections: () => {
        store.cancelled.add('t1')
        return { ok: true, durationMs: 5, summary: '操作已执行' }
      },
      ops_ssh_metrics: () => ({ ok: true, durationMs: 5, summary: 'CPU 10%' })
    })
    const approvals = approvalStub(() => ({ allowed: false }))
    const task = await runtimeFor(store, model.port, tools.port, approvals.port).run('t1')
    expect(task.status).toBe('cancelled')
    expect(tools.calls).toHaveLength(1)
    const steps = store.get('t1')!.plan!.steps
    expect(steps[0].status).toBe('cancelled')
    expect(steps[0].summary).toContain('可能仍会生效')
    expect(steps[1].status).toBe('cancelled')
    expect(steps[1].summary).toContain('未执行')
    expect(store.taskEvents('t1').some((event) => event.type === 'finished')).toBe(true)
  })

  it('反思要求人工接管时停止自动调度', async () => {
    const store = new MemoryStore(makeTask())
    const model = modelStub({
      plan: () => ({
        title: '检查',
        goal: '检查主机状态',
        steps: [stepDraft('s1', '查看连接'), stepDraft('s2', '采集指标', { dependsOn: ['s1'] })]
      }),
      decide: () => ({ tool: 'ops_list_connections', args: {} }),
      reflect: () => ({ outcome: 'manual', reason: '需要人工确认连接目标' })
    })
    const tools = toolStub(readCatalog, {
      ops_list_connections: () => ({ ok: true, durationMs: 5, summary: '返回 2 个连接' })
    })
    const approvals = approvalStub(() => ({ allowed: false }))
    const task = await runtimeFor(store, model.port, tools.port, approvals.port).run('t1')
    expect(task.status).toBe('manual_takeover')
    expect(task.result?.summary).toContain('人工接管')
    const steps = store.get('t1')!.plan!.steps
    expect(steps[0].status).toBe('failed')
    expect(steps[1].status).toBe('cancelled')
    expect(steps[1].summary).toContain('人工接管')
  })

  it('非法计划修复一次后继续，连续非法则失败', async () => {
    const store = new MemoryStore(makeTask())
    let planAttempt = 0
    const model = modelStub({
      plan: () => {
        planAttempt += 1
        if (planAttempt === 1) return { title: '坏计划', goal: '检查主机状态', steps: [] }
        return { title: '检查', goal: '检查主机状态', steps: [stepDraft('s1', '查看连接')] }
      },
      decide: () => ({ tool: 'ops_list_connections', args: {} }),
      reflect: () => ({ outcome: 'done', summary: '完成' })
    })
    const tools = toolStub(readCatalog, {
      ops_list_connections: () => ({ ok: true, durationMs: 4, summary: '返回 1 个连接' })
    })
    const approvals = approvalStub(() => ({ allowed: false }))
    const task = await runtimeFor(store, model.port, tools.port, approvals.port).run('t1')
    expect(task.status).toBe('succeeded')
    expect(model.requests.plan[1].repair).toContain('至少包含 1 个步骤')

    const badStore = new MemoryStore(makeTask({ id: 't2' }))
    const badModel = modelStub({
      plan: () => ({ title: '坏计划', goal: '检查主机状态', steps: [] }),
      decide: () => ({ tool: 'ops_list_connections', args: {} }),
      reflect: () => ({ outcome: 'done' })
    })
    const badTask = await runtimeFor(badStore, badModel.port, tools.port, approvals.port).run('t2')
    expect(badTask.status).toBe('failed')
    expect(badTask.result?.summary).toContain('计划生成失败')
  })

  it('未注册工具决策被拒绝，预算用尽与步骤超时自动停止', async () => {
    const unknownStore = new MemoryStore(makeTask({ id: 't3' }))
    const unknownModel = modelStub({
      plan: () => ({ title: '检查', goal: '检查主机状态', steps: [stepDraft('s1', '查看连接')] }),
      decide: () => ({ tool: 'ops_unknown', args: {} }),
      reflect: () => ({ outcome: 'done' })
    })
    const tools = toolStub(readCatalog, {
      ops_list_connections: () => ({ ok: true, durationMs: 1, summary: 'ok' })
    })
    const approvals = approvalStub(() => ({ allowed: false }))
    const unknownTask = await runtimeFor(unknownStore, unknownModel.port, tools.port, approvals.port).run('t3')
    expect(unknownTask.status).toBe('failed')
    expect(unknownStore.get('t3')!.plan!.steps[0].error).toContain('未注册工具')
    expect(tools.calls).toHaveLength(0)

    const budgetStore = new MemoryStore(makeTask({ id: 't4', budget: budget({ maxModelCalls: 2 }) }))
    const budgetModel = modelStub({
      plan: () => ({ title: '检查', goal: '检查主机状态', steps: [stepDraft('s1', '查看连接')] }),
      decide: () => ({ tool: 'ops_list_connections', args: {} }),
      reflect: () => ({ outcome: 'done' })
    })
    const budgetTask = await runtimeFor(budgetStore, budgetModel.port, tools.port, approvals.port).run('t4')
    expect(budgetTask.status).toBe('failed')
    expect(budgetTask.result?.summary).toContain('模型调用预算已用尽')

    const timeoutStore = new MemoryStore(
      makeTask({ id: 't5', budget: budget({ stepTimeoutMs: 20 }) })
    )
    const timeoutModel = modelStub({
      plan: () => ({ title: '检查', goal: '检查主机状态', steps: [stepDraft('s1', '查看连接')] }),
      decide: () => ({ tool: 'ops_list_connections', args: {} }),
      reflect: (request) => ({ outcome: 'fail', reason: request.observation.error })
    })
    const slowTools = toolStub(readCatalog, {
      ops_list_connections: () => new Promise<AgentToolObservation>(() => {})
    })
    const timeoutTask = await runtimeFor(timeoutStore, timeoutModel.port, slowTools.port, approvals.port).run('t5')
    expect(timeoutTask.status).toBe('failed')
    expect(timeoutModel.requests.reflect[0].observation.error).toContain('步骤执行超时')
  })
})
