import { maskSensitive } from '../mask'
import { diffPlans, validatePlan } from './plan'
import type {
  AgentPlanStep,
  AgentStepRisk,
  AgentTask,
  AgentTaskEvent,
  AgentTaskEventDraft,
  AgentTaskPlan
} from '../../../shared/contracts/agent-task'

/** 工具元数据：名称、说明与读写属性；真实权限仍由工具端口与治理策略决定。 */
export interface AgentToolDescriptor {
  name: string
  description: string
  write: boolean
}

export interface AgentPlanRequest {
  taskGoal: string
  scopeNote: string
  tools: AgentToolDescriptor[]
  maxSteps: number
  previousPlan?: AgentTaskPlan
  reason?: string
  repair?: string
}

export interface AgentDecisionRequest {
  taskGoal: string
  plan: AgentTaskPlan
  step: AgentPlanStep
  tools: AgentToolDescriptor[]
  observations: AgentStepObservation[]
}

export interface AgentReflectRequest {
  taskGoal: string
  plan: AgentTaskPlan
  step: AgentPlanStep
  observation: AgentToolObservation
  observations: AgentStepObservation[]
}

export interface AgentPlanDraft {
  title: string
  goal: string
  assumptions?: string[]
  constraints?: string[]
  steps: unknown
}

export interface AgentDecisionDraft {
  tool: string
  args: Record<string, unknown>
  rationale?: string
}

export interface AgentReflectDraft {
  outcome: 'done' | 'retry' | 'fail' | 'replan' | 'manual'
  summary?: string
  reason?: string
}

/** 模型端口：计划、单步决策与反思；实现必须返回结构化数据，不能直接修改任务状态。 */
export interface AgentModelPort {
  plan(request: AgentPlanRequest): Promise<AgentPlanDraft>
  decide(request: AgentDecisionRequest): Promise<AgentDecisionDraft>
  reflect(request: AgentReflectRequest): Promise<AgentReflectDraft>
}

export interface AgentStepObservation {
  tool: string
  ok: boolean
  summary: string
  error?: string
}

export interface AgentToolCallRequest {
  taskId: string
  stepId: string
  tool: string
  args: Record<string, unknown>
  timeoutMs: number
  signal: AbortSignal
}

export interface AgentToolObservation {
  ok: boolean
  durationMs: number
  summary: string
  error?: string
  artifactRefs?: string[]
}

/** 工具端口：只负责执行与返回摘要，不直接写任务状态或事件。 */
export interface AgentToolPort {
  catalog(): AgentToolDescriptor[]
  execute(request: AgentToolCallRequest): Promise<AgentToolObservation>
}

export interface AgentApprovalRequestInput {
  taskId: string
  stepId: string
  planId: string
  planHash: string
  tool: string
  title: string
  detail?: string
  stepRisk: AgentStepRisk
  connectionId?: string
}

export interface AgentApprovalDecision {
  approvalId: string
  allowed: boolean
  reason?: string
}

/** 审批端口：请求审批时即绑定计划哈希，执行前可再次确认审批仍有效。 */
export interface AgentApprovalPort {
  request(input: AgentApprovalRequestInput): Promise<AgentApprovalDecision>
  confirm(input: {
    taskId: string
    stepId: string
    approvalId: string
    planHash: string
  }): boolean
}

export interface AgentRuntimeTaskState {
  task: AgentTask
  plan: AgentTaskPlan | null
}

/** 运行时持久化端口：由任务服务实现仓储写入与事件广播，单测可替换为内存实现。 */
export interface AgentRuntimeStore {
  get(taskId: string): AgentRuntimeTaskState | null
  saveTask(task: AgentTask): void
  replacePlan(task: AgentTask, plan: AgentTaskPlan): void
  saveStep(taskId: string, planVersion: number, step: AgentPlanStep): void
  addEvent(taskId: string, draft: AgentTaskEventDraft): AgentTaskEvent
  isCancelled(taskId: string): boolean
}

export interface AgentTaskRuntimeOptions {
  store: AgentRuntimeStore
  model: AgentModelPort
  tools: AgentToolPort
  approvals: AgentApprovalPort
  now?: () => number
}

type StepOutcome = 'continue' | 'replanned' | 'cancelled' | 'manual'

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

function truncate(value: string, max: number): string {
  if (value.length <= max) return value
  return `${value.slice(0, Math.max(0, max - 1))}…`
}

/** 进入模型/事件前统一脱敏再截断，避免凭据随摘要扩散。 */
function safeText(value: string, max: number): string {
  return truncate(maskSensitive(value), max)
}

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue)
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => [key, stableValue(item)] as const)
    return Object.fromEntries(entries)
  }
  return value
}

function stableStringify(value: unknown): string {
  try {
    return JSON.stringify(stableValue(value))
  } catch {
    return String(value)
  }
}

function summarizeArgs(args: Record<string, unknown>): string {
  return safeText(stableStringify(args), 300)
}

function findConnectionId(args: Record<string, unknown>): string | undefined {
  for (const key of ['connectionId', 'sshConnectionId', 'sqlConnectionId']) {
    const value = args[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return undefined
}

function clonePlan(plan: AgentTaskPlan): AgentTaskPlan {
  return JSON.parse(JSON.stringify(plan)) as AgentTaskPlan
}

function cloneStep(step: AgentPlanStep): AgentPlanStep {
  return JSON.parse(JSON.stringify(step)) as AgentPlanStep
}

export class AgentTaskRuntime {
  private readonly now: () => number

  constructor(private readonly options: AgentTaskRuntimeOptions) {
    this.now = options.now ?? Date.now
  }

  /** 执行或续跑一个内部运行时任务；任何异常都收敛为任务失败，不向外抛未处理错误。 */
  async run(taskId: string): Promise<AgentTask> {
    const loaded = this.options.store.get(taskId)
    if (!loaded) throw new Error('任务不存在或已删除')
    const task: AgentTask = { ...loaded.task, budget: { ...loaded.task.budget } }
    if (['succeeded', 'cancelled', 'manual_takeover'].includes(task.status)) return task
    let plan: AgentTaskPlan | null = loaded.plan ? clonePlan(loaded.plan) : null
    const tools = this.options.tools.catalog()
    const toolMap = new Map(tools.map((tool) => [tool.name, tool]))
    const observations = new Map<string, AgentStepObservation[]>()
    task.startedAt = task.startedAt ?? this.now()

    try {
      if (task.status === 'queued') {
        task.status = 'planning'
        this.persistTask(task)
      }
      if (!plan) {
        plan = await this.generatePlan(task, null, undefined, tools)
      } else if (task.status !== 'running') {
        task.status = 'running'
        this.persistTask(task)
      }

      let current = plan
      let guard = 0
      while (true) {
        guard += 1
        if (guard > 256) throw new Error('步骤调度次数超过上限，已停止')
        if (this.isCancelled(task.id)) return this.finishCancelled(task, current)
        if (this.now() - (task.startedAt ?? this.now()) > task.budget.taskTimeoutMs) {
          throw new Error('任务执行超时，已停止')
        }

        const step = this.pickRunnable(current.steps)
        if (!step) {
          if (this.blockUnreachable(task, current)) continue
          break
        }

        const outcome = await this.runStep(task, current, step, tools, toolMap, observations)
        if (outcome === 'cancelled') return this.finishCancelled(task, current)
        if (outcome === 'manual') return this.finishManual(task, current, step)
        if (outcome === 'replanned') {
          const reloaded = this.options.store.get(task.id)
          if (reloaded?.plan) {
            current = reloaded.plan
            task.planVersion = reloaded.task.planVersion
            task.status = reloaded.task.status
          }
        }
      }
      return this.finishByOutcome(task, current)
    } catch (cause) {
      return this.failRun(task, plan, cause)
    }
  }

  private async generatePlan(
    task: AgentTask,
    previous: AgentTaskPlan | null,
    reason: string | undefined,
    tools: AgentToolDescriptor[]
  ): Promise<AgentTaskPlan> {
    const version = previous ? previous.version + 1 : 1
    let lastError = ''
    for (let attempt = 0; attempt < 2; attempt += 1) {
      this.spendModelCall(task)
      let draft: AgentPlanDraft
      try {
        draft = await this.options.model.plan({
          taskGoal: task.goal,
          scopeNote: task.scope
            ? `已授权目标 ${task.scope.targets.length} 个`
            : '未授权任何连接，只能做本地解释',
          tools,
          maxSteps: task.budget.maxSteps,
          ...(previous ? { previousPlan: clonePlan(previous) } : {}),
          ...(reason ? { reason } : {}),
          ...(attempt > 0 ? { repair: lastError } : {})
        })
      } catch (cause) {
        lastError = errorMessage(cause)
        if (attempt === 1) throw new Error(`计划生成失败：${safeText(lastError, 300)}`)
        continue
      }
      try {
        const validated = validatePlan(
          {
            taskId: task.id,
            version,
            title: draft?.title,
            goal: draft?.goal,
            assumptions: draft?.assumptions,
            constraints: draft?.constraints,
            steps: draft?.steps,
            ...(reason ? { reason } : {}),
            scope: task.scope,
            now: this.now()
          },
          tools
        )
        if (previous) {
          const required = previous.steps.filter(item => !['done','skipped'].includes(item.status))
          const remaining = validated.steps.map(item => item.expectedOutcome)
          if (validated.goal !== previous.goal || required.some(item => {
            const index = remaining.indexOf(item.expectedOutcome)
            if (index < 0) return true
            remaining.splice(index,1)
            return false
          })) throw Error('重规划必须保留原目标和未通过的验收条件')
        }
        if (validated.steps.length > task.budget.maxSteps) {
          throw new Error(`计划步骤不能超过 ${task.budget.maxSteps} 个`)
        }
        if (task.status === 'planning' || task.status === 'queued') task.status = 'running'
        task.planVersion = validated.version
        this.persistPlan(task, validated)
        this.appendEvent(task, {
          type: 'plan_updated',
          payload: {
            version: validated.version,
            planHash: validated.planHash,
            stepCount: validated.steps.length,
            ...(reason ? { reason: safeText(reason, 200) } : {}),
            diff: diffPlans(previous, validated)
          }
        })
        return validated
      } catch (cause) {
        lastError = errorMessage(cause)
        if (attempt === 1) throw new Error(`计划生成失败：${safeText(lastError, 300)}`)
      }
    }
    throw new Error(`计划生成失败：${safeText(lastError || '未知错误', 300)}`)
  }

  private async runStep(
    task: AgentTask,
    plan: AgentTaskPlan,
    step: AgentPlanStep,
    tools: AgentToolDescriptor[],
    toolMap: ReadonlyMap<string, AgentToolDescriptor>,
    observations: Map<string, AgentStepObservation[]>
  ): Promise<StepOutcome> {
    step.status = 'in_progress'
    step.attempts += 1
    step.startedAt = this.now()
    step.finishedAt = undefined
    step.error = undefined
    this.persistStep(task, plan, step)
    this.emitStep(task, step)

    const history = observations.get(step.id) ?? []
    const loopCounts = new Map<string, number>()
    let requiredCheck: string | undefined
    const maxIterations = Math.max(1, step.maxAttempts) * 4 + 2
    let iterations = 0

    while (true) {
      iterations += 1
      if (iterations > maxIterations) {
        this.failStep(task, plan, step, '步骤尝试次数超过上限，已停止')
        return 'continue'
      }
      if (this.isCancelled(task.id)) return 'cancelled'

      // Reason：只产出决策摘要与工具选择，不能直接把步骤置为完成
      this.spendModelCall(task)
      let decision: AgentDecisionDraft
      try {
        decision = await this.options.model.decide({
          taskGoal: task.goal,
          plan: clonePlan(plan),
          step: cloneStep(step),
          tools,
          observations: history.map((item) => ({ ...item }))
        })
      } catch (cause) {
        this.failStep(task, plan, step, `模型决策失败：${safeText(errorMessage(cause), 300)}`)
        return 'continue'
      }
      if (this.isCancelled(task.id)) return 'cancelled'
      const rationale =
        typeof decision?.rationale === 'string' && decision.rationale.trim()
          ? safeText(decision.rationale.trim(), 300)
          : ''
      if (rationale) {
        this.appendEvent(task, { type: 'thought_summary', stepId: step.id, payload: { text: rationale } })
      }

      const toolName = typeof decision?.tool === 'string' ? decision.tool : ''
      const tool = toolMap.get(toolName)
      const args = decision?.args
      if (!tool || !args || typeof args !== 'object' || Array.isArray(args)) {
        this.failStep(
          task,
          plan,
          step,
          tool ? '模型返回的工具参数不合法' : `模型选择了未注册工具：${toolName || '（空）'}`
        )
        return 'continue'
      }

      const callKey = `${toolName}:${stableStringify(args)}`
      const count = (loopCounts.get(callKey) ?? 0) + 1
      loopCounts.set(callKey, count)
      if (count > 2) {
        this.failStep(task, plan, step, '检测到重复工具调用，已停止以避免循环')
        return 'continue'
      }

      if (requiredCheck && requiredCheck !== callKey) {
        this.failStep(task,plan,step,'重试目标或参数已变化，请保留原验收条件重新规划')
        return 'continue'
      }
      let approvalId: string | undefined
      const needsApproval = step.approvalRequired || step.risk !== 'read' || tool.write
      if (needsApproval) {
        step.status = 'awaiting_approval'
        task.status = 'awaiting_approval'
        this.persistTask(task)
        this.persistStep(task, plan, step)
        this.emitStep(task, step)

        let approvalDecision: AgentApprovalDecision
        try {
          approvalDecision = await this.options.approvals.request({
            taskId: task.id,
            stepId: step.id,
            planId: plan.id,
            planHash: plan.planHash,
            tool: toolName,
            title: `${step.title}（${toolName}）`,
            detail: maskSensitive(stableStringify(args)),
            stepRisk: step.risk,
            ...(findConnectionId(args) ? { connectionId: findConnectionId(args) } : {})
          })
        } catch (cause) {
          this.restoreAfterApproval(task, plan, step)
          this.failStep(task, plan, step, `审批请求失败：${safeText(errorMessage(cause), 300)}`)
          return 'continue'
        }

        if (this.isCancelled(task.id)) return 'cancelled'
        this.restoreAfterApproval(task, plan, step)
        if (!approvalDecision.allowed) {
          const message =
            approvalDecision.reason === 'expired'
              ? '审批超时，已拒绝执行'
              : approvalDecision.reason === 'cancelled'
                ? '任务已取消，未执行'
                : !approvalDecision.reason || approvalDecision.reason === 'denied'
                  ? '审批被拒绝，未执行'
                  : `审批未通过：${safeText(approvalDecision.reason, 200)}`
          this.failStep(task, plan, step, message)
          return 'continue'
        }
        const confirmed = this.options.approvals.confirm({
          taskId: task.id,
          stepId: step.id,
          approvalId: approvalDecision.approvalId,
          planHash: plan.planHash
        })
        approvalId = approvalDecision.approvalId
        if (!confirmed || callKey !== `${toolName}:${stableStringify(args)}`) {
          this.failStep(task, plan, step, '计划已变更或审批已失效，未执行写操作')
          return 'continue'
        }
      }
      if (this.isCancelled(task.id)) return 'cancelled'

      // Act：真实执行工具并记录工具事件与证据引用
      this.spendToolCall(task)
      this.appendEvent(task, {
        type: 'tool_call',
        stepId: step.id,
        payload: { tool: toolName, title: step.title, argsSummary: summarizeArgs(args) }
      })
      const observation = await this.executeTool(task, step, toolName, args)
      this.recordObservation(task, step, toolName, observation, tool.write, approvalId)
      if (this.isCancelled(task.id)) return 'cancelled'
      history.push({
        tool: toolName,
        ok: observation.ok,
        summary: truncate(observation.summary, 200),
        ...(observation.error ? { error: truncate(observation.error, 200) } : {})
      })
      observations.set(step.id, history)
      step.finishedAt = undefined
      this.persistStep(task, plan, step)

      // Reflect：依据真实工具结果决定完成、重试、重规划或人工接管
      this.spendModelCall(task)
      let reflection: AgentReflectDraft
      try {
        reflection = await this.options.model.reflect({
          taskGoal: task.goal,
          plan: clonePlan(plan),
          step: cloneStep(step),
          observation,
          observations: history.map((item) => ({ ...item }))
        })
      } catch (cause) {
        this.failStep(task, plan, step, `模型反思失败：${safeText(errorMessage(cause), 300)}`)
        return 'continue'
      }
      if (this.isCancelled(task.id)) return 'cancelled'

      const outcome = reflection?.outcome
      if (outcome === 'done') {
        if (!observation.ok || step.evidenceRefs.length === 0) {
          this.failStep(task, plan, step, '缺少可验证的工具证据，不能标记完成')
          return 'continue'
        }
        step.status = 'done'
        step.finishedAt = this.now()
        step.error = undefined
        step.summary =
          typeof reflection.summary === 'string' && reflection.summary.trim()
            ? safeText(reflection.summary.trim(), 300)
            : safeText(observation.summary || '步骤完成', 300)
        this.persistStep(task, plan, step)
        this.emitStep(task, step)
        return 'continue'
      }
      if (needsApproval && (outcome === 'retry' || outcome === 'replan')) {
        this.failStep(task,plan,step,'变更已下发，禁止自动重放。请核对回执并重新审批后续操作')
        return 'continue'
      }
      if (outcome === 'retry') {
        if (!observation.ok) requiredCheck = callKey
        if (step.attempts >= step.maxAttempts) {
          this.failStep(
            task,
            plan,
            step,
            safeText(
              typeof reflection.reason === 'string' && reflection.reason.trim()
                ? reflection.reason.trim()
                : '已达到最大重试次数',
              300
            )
          )
          return 'continue'
        }
        step.attempts += 1
        this.persistStep(task, plan, step)
        this.emitStep(task, step)
        continue
      }
      if (outcome === 'replan') {
        if (task.budget.usedReplans >= task.budget.maxReplans) {
          this.failStep(task, plan, step, '超出重规划预算，无法重新规划')
          return 'continue'
        }
        const reason = safeText(
          typeof reflection.reason === 'string' && reflection.reason.trim()
            ? reflection.reason.trim()
            : '步骤失败需要重新规划',
          200
        )
        task.budget.usedReplans += 1
        this.persistTask(task)
        await this.generatePlan(task, plan, reason, tools)
        return 'replanned'
      }
      if (outcome === 'manual') {
        const reason = safeText(
          typeof reflection.reason === 'string' && reflection.reason.trim()
            ? reflection.reason.trim()
            : '需要人工接管',
          300
        )
        step.status = 'failed'
        step.error = reason
        step.finishedAt = this.now()
        this.persistStep(task, plan, step)
        this.emitStep(task, step)
        return 'manual'
      }
      this.failStep(
        task,
        plan,
        step,
        typeof reflection?.reason === 'string' && reflection.reason.trim()
          ? safeText(reflection.reason.trim(), 300)
          : outcome
            ? `未知反思结果：${String(outcome)}`
            : '模型未返回有效反思结果'
      )
      return 'continue'
    }
  }

  private restoreAfterApproval(task: AgentTask, plan: AgentTaskPlan, step: AgentPlanStep): void {
    task.status = 'running'
    step.status = 'in_progress'
    this.persistTask(task)
    this.persistStep(task, plan, step)
    this.emitStep(task, step)
  }

  private failStep(
    task: AgentTask,
    plan: AgentTaskPlan,
    step: AgentPlanStep,
    message: string
  ): void {
    step.status = 'failed'
    step.error = message
    step.finishedAt = this.now()
    this.persistStep(task, plan, step)
    this.emitStep(task, step)
    this.appendEvent(task, { type: 'error', stepId: step.id, payload: { message } })
  }

  private recordObservation(
    task: AgentTask,
    step: AgentPlanStep,
    tool: string,
    observation: AgentToolObservation,
    write?: boolean,
    approvalId?: string
  ): void {
    const evidenceRef = observation.ok
      ? `tool:${tool}:${step.id}:${step.attempts}:${step.evidenceRefs.length + 1}`
      : undefined
    this.appendEvent(task, {
      type: 'tool_result',
      stepId: step.id,
      payload: {
        tool,
        ...(write && {write:true}),
        ...(approvalId && {approvalId}),
        planVersion:task.planVersion, attempt:step.attempts,
        ok: observation.ok,
        durationMs: Math.max(0, Math.round(observation.durationMs)),
        ...(observation.summary ? { summary: safeText(observation.summary, 300) } : {}),
        ...(observation.error ? { error: safeText(observation.error, 300) } : {}),
        ...(evidenceRef ? { evidenceRef } : {})
      }
    })
    if (evidenceRef) step.evidenceRefs.push(evidenceRef)
    if (observation.ok && observation.artifactRefs?.length) {
      for (const ref of observation.artifactRefs) {
        if (!ref || step.artifactRefs.includes(ref)) continue
        step.artifactRefs.push(ref)
        this.appendEvent(task, { type: 'artifact', stepId: step.id, payload: { artifactRef: ref } })
      }
    }
    step.summary = safeText(observation.summary || step.summary || '', 300)
    if (observation.ok) step.error = undefined
    else step.error = safeText(observation.error || '工具执行失败', 300)
  }

  private async executeTool(
    task: AgentTask,
    step: AgentPlanStep,
    tool: string,
    args: Record<string, unknown>
  ): Promise<AgentToolObservation> {
    const now = this.now
    const started = now()
    const remaining = Math.max(1, task.budget.taskTimeoutMs - (now() - (task.startedAt ?? now())))
    const timeoutMs = Math.max(1, Math.min(task.budget.stepTimeoutMs, remaining))
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeoutPromise = new Promise<AgentToolObservation>((resolve) => {
      timer = setTimeout(() => {
        controller.abort()
        resolve({
          ok: false,
          durationMs: now() - started,
          summary: '',
          error: `步骤执行超时（${timeoutMs}ms）`
        })
      }, timeoutMs)
      timer.unref?.()
    })
    const executePromise = this.options.tools
      .execute({ taskId: task.id, stepId: step.id, tool, args, timeoutMs, signal: controller.signal })
      .then((observation) => observation)
      .catch((cause): AgentToolObservation => ({
        ok: false,
        durationMs: now() - started,
        summary: '',
        error: errorMessage(cause)
      }))
    try {
      const observation = await Promise.race([executePromise, timeoutPromise])
      const artifactRefs = Array.isArray(observation?.artifactRefs)
        ? observation.artifactRefs.filter((item): item is string => typeof item === 'string')
        : undefined
      return {
        ok: Boolean(observation?.ok),
        durationMs:
          typeof observation?.durationMs === 'number' && Number.isFinite(observation.durationMs)
            ? observation.durationMs
            : now() - started,
        summary: typeof observation?.summary === 'string' ? observation.summary : '',
        ...(observation?.error ? { error: String(observation.error) } : {}),
        ...(artifactRefs?.length ? { artifactRefs } : {})
      }
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  private pickRunnable(steps: readonly AgentPlanStep[]): AgentPlanStep | undefined {
    for (const step of steps) {
      if (step.status !== 'pending') continue
      const ready = step.dependsOn.every((id) => {
        const dep = steps.find((item) => item.id === id)
        return dep ? dep.status === 'done' || dep.status === 'skipped' : false
      })
      if (ready) return step
    }
    return undefined
  }

  private blockUnreachable(task: AgentTask, plan: AgentTaskPlan): boolean {
    let changed = false
    for (const step of plan.steps) {
      if (step.status !== 'pending') continue
      const blocked = step.dependsOn.some((id) => {
        const dep = plan.steps.find((item) => item.id === id)
        return dep ? ['failed', 'blocked', 'cancelled'].includes(dep.status) : true
      })
      if (!blocked) continue
      step.status = 'blocked'
      step.error = '依赖步骤未完成'
      step.finishedAt = this.now()
      this.persistStep(task, plan, step)
      this.emitStep(task, step)
      changed = true
    }
    return changed
  }

  private finishByOutcome(task: AgentTask, plan: AgentTaskPlan): AgentTask {
    const success = plan.steps.every((step) => step.status === 'done' || step.status === 'skipped')
    const failed = plan.steps.filter((step) => step.status === 'failed').length
    const blocked = plan.steps.filter((step) => step.status === 'blocked').length
    task.status = success ? 'succeeded' : 'failed'
    task.finishedAt = this.now()
    task.result = {
      summary: success ? '任务已完成' : `任务未完全成功：${failed} 个步骤失败，${blocked} 个步骤阻塞`,
      unresolved: plan.steps
        .filter((step) => ['failed', 'blocked', 'pending', 'in_progress', 'awaiting_approval'].includes(step.status))
        .map((step) => `${step.title}（${step.status}）${step.error ? `：${step.error}` : ''}`),
      evidenceRefs: [...new Set(plan.steps.flatMap((step) => step.evidenceRefs))],
      artifactRefs: [...new Set(plan.steps.flatMap((step) => step.artifactRefs))]
    }
    this.persistTask(task)
    this.appendEvent(task, {
      type: 'finished',
      payload: { status: task.status, summary: task.result.summary }
    })
    return task
  }

  private finishCancelled(task: AgentTask, plan: AgentTaskPlan): AgentTask {
    for (const step of plan.steps) {
      if (!['pending', 'in_progress', 'awaiting_approval', 'blocked'].includes(step.status)) continue
      const wasActive = step.status === 'in_progress' || step.status === 'awaiting_approval'
      step.status = 'cancelled'
      step.finishedAt = this.now()
      step.summary = wasActive
        ? '任务已取消；已下发的操作结果可能仍会生效，需人工核对'
        : '任务已取消，未执行'
      this.persistStep(task, plan, step)
      this.emitStep(task, step)
    }
    if (!['succeeded', 'cancelled', 'manual_takeover'].includes(task.status)) {
      task.status = 'cancelled'
      task.finishedAt = this.now()
      task.result = {
        summary: '任务已取消',
        unresolved: plan.steps
          .filter((step) => step.status === 'failed' || step.status === 'blocked')
          .map((step) => `${step.title}（${step.status}）`),
        evidenceRefs: [...new Set(plan.steps.flatMap((step) => step.evidenceRefs))],
        artifactRefs: [...new Set(plan.steps.flatMap((step) => step.artifactRefs))]
      }
      this.persistTask(task)
      this.appendEvent(task, {
        type: 'finished',
        payload: { status: task.status, summary: task.result.summary }
      })
    }
    return task
  }

  private finishManual(task: AgentTask, plan: AgentTaskPlan, current: AgentPlanStep): AgentTask {
    for (const step of plan.steps) {
      if (step !== current && ['pending', 'blocked'].includes(step.status)) {
        step.status = 'cancelled'
        step.finishedAt = this.now()
        step.summary = '已转人工接管，未执行'
        this.persistStep(task, plan, step)
        this.emitStep(task, step)
      }
    }
    task.status = 'manual_takeover'
    task.finishedAt = this.now()
    task.result = {
      summary: `已转人工接管：${current.error ?? current.title}`,
      unresolved: plan.steps
        .filter((step) => step.status === 'failed' || step.status === 'blocked' || step.status === 'pending')
        .map((step) => `${step.title}（${step.status}）${step.error ? `：${step.error}` : ''}`),
      evidenceRefs: [...new Set(plan.steps.flatMap((step) => step.evidenceRefs))],
      artifactRefs: [...new Set(plan.steps.flatMap((step) => step.artifactRefs))]
    }
    this.persistTask(task)
    this.appendEvent(task, {
      type: 'finished',
      payload: { status: task.status, summary: task.result.summary }
    })
    return task
  }

  private failRun(task: AgentTask, plan: AgentTaskPlan | null, cause: unknown): AgentTask {
    const message = safeText(errorMessage(cause), 500)
    if (plan) {
      for (const step of plan.steps) {
        if (step.status !== 'in_progress' && step.status !== 'awaiting_approval') continue
        step.status = 'failed'
        step.error = message
        step.finishedAt = this.now()
        try {
          this.persistStep(task, plan, step)
          this.emitStep(task, step)
        } catch {
          // 持久化失败不覆盖原始错误
        }
      }
    }
    if (!['succeeded', 'cancelled', 'manual_takeover'].includes(task.status)) {
      try {
        task.status = 'failed'
        task.finishedAt = task.finishedAt ?? this.now()
        task.result = {
          summary: `任务失败：${message}`,
          unresolved: plan
            ? plan.steps
                .filter((step) => ['failed', 'blocked', 'pending', 'in_progress', 'awaiting_approval'].includes(step.status))
                .map((step) => `${step.title}（${step.status}）${step.error ? `：${step.error}` : ''}`)
            : [],
          evidenceRefs: plan ? [...new Set(plan.steps.flatMap((step) => step.evidenceRefs))] : [],
          artifactRefs: plan ? [...new Set(plan.steps.flatMap((step) => step.artifactRefs))] : []
        }
        this.persistTask(task)
      } catch {
        // 任务可能已被并发取消并落盘，保持原始错误
      }
    }
    this.appendEvent(task, { type: 'error', payload: { message } })
    this.appendEvent(task, {
      type: 'finished',
      payload: { status: task.status, summary: task.result?.summary ?? message, error: message }
    })
    return task
  }

  private spendModelCall(task: AgentTask): void {
    if (task.budget.usedModelCalls >= task.budget.maxModelCalls) {
      throw new Error('模型调用预算已用尽，任务已停止')
    }
    task.budget.usedModelCalls += 1
  }

  private spendToolCall(task: AgentTask): void {
    if (task.budget.usedToolCalls >= task.budget.maxToolCalls) {
      throw new Error('工具调用预算已用尽，任务已停止')
    }
    task.budget.usedToolCalls += 1
  }

  private isCancelled(taskId: string): boolean {
    try {
      return this.options.store.isCancelled(taskId)
    } catch {
      return false
    }
  }

  private persistTask(task: AgentTask): void {
    this.options.store.saveTask(task)
  }

  private persistPlan(task: AgentTask, plan: AgentTaskPlan): void {
    this.options.store.replacePlan(task, plan)
  }

  private persistStep(task: AgentTask, plan: AgentTaskPlan, step: AgentPlanStep): void {
    this.options.store.saveStep(task.id, plan.version, step)
  }

  private emitStep(task: AgentTask, step: AgentPlanStep): void {
    this.appendEvent(task, {
      type: 'step_updated',
      stepId: step.id,
      payload: {
        stepId: step.id,
        status: step.status,
        title: step.title,
        ...(step.summary ? { summary: step.summary } : {}),
        ...(step.error ? { error: step.error } : {}),
        attempts: step.attempts
      }
    })
  }

  /** 事件写入失败不阻断任务执行；仓储上限与脱敏由服务层兜底。 */
  private appendEvent(task: AgentTask, draft: AgentTaskEventDraft): void {
    try {
      this.options.store.addEvent(task.id, draft)
    } catch (cause) {
      console.warn('任务事件写入失败', errorMessage(cause))
    }
  }
}


