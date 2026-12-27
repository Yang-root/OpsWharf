import type { ToolAttempt } from '../ai/agent-task/acp-cycle'
import { captureLearning } from '../models/learning.repository'
import { draft as learningDraft, reflect, confidence } from './learning.model'
import { scheduleAutoLearn } from './learning.service'
import { BrowserWindow } from 'electron'
import { randomUUID } from 'node:crypto'
import type {
  AgentPlanStep,
  AgentStepStatus,
  AgentTask,
  AgentTaskApprovalRequest,
  AgentTaskApproveInput,
  AgentTaskCancelInput,
  AgentTaskDetail,
  AgentTaskEvent,
  AgentTaskEventDraft,
  AgentTaskEventsInput,
  AgentTaskEventPush,
  AgentTaskListInput,
  AgentTaskQueryInput,
  AgentTaskRetryInput,
  AgentTaskStatus,
  AgentTaskSummary,
  AgentTaskTakeoverInput
} from '../../shared/contracts/agent-task'
import type {
  AgentTaskScope,
  AiApprovalGrantLevel,
  AiApprovalRisk,
  AiExpertRole
} from '../../shared/api'
import { isHighOrCriticalRisk } from '../../shared/contracts/approval'
import type { Environment } from '../../shared/contracts/connections'
import { readConnections } from '../models/connection.repository'
import { readGovernancePolicy } from '../ai/governance.store'
import { maskSensitive } from '../ai/mask'
import { classifyApprovalRisk } from '../ai/policy'
import {
  appendAgentTaskEvent,
  createAgentTask,
  defaultTaskBudget,
  getAgentTask,
  listAgentTaskEvents,
  MAX_TASK_EVENTS,
  MAX_AGENT_TASKS,
  listAgentTasks,
  replaceAgentPlan,
  saveAgentStep,
  saveAgentTask,
  type AgentTaskRecord
} from '../models/agent-task.repository'
import { diffPlans, MAX_PLAN_STEPS, MAX_STEP_TITLE, validatePlan } from '../ai/agent-task/plan'
import { reviewAcpEvents } from '../ai/agent-task/acp-outcome'
import type {
  AgentApprovalDecision,
  AgentApprovalPort,
  AgentApprovalRequestInput,
  AgentRuntimeStore
} from '../ai/agent-task/runtime'

const DEFAULT_APPROVAL_TIMEOUT_MS = 60_000
const MAX_TITLE = 60
const MAX_TEXT = 500

interface PendingApproval {
  request: AgentTaskApprovalRequest
  resolve: (decision: AgentApprovalDecision) => void
  timer: ReturnType<typeof setTimeout>
}

interface ResolvedApproval {
  taskId: string
  stepId: string
  planHash: string
  at: number
}

export interface AgentTaskServiceOptions {
  broadcast?: (push: AgentTaskEventPush) => void
  now?: () => number
  approvalTimeoutMs?: number
  approvalContext?: (
    connectionId?: string
  ) => Promise<{ env?: Environment; requiresProdConfirm: boolean }>
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, Math.max(0, max - 1))}…`
}

function cleanText(value: string, max: number): string {
  return truncate(maskSensitive(value.trim()), max)
}

function asObject(value: unknown, label = '参数'): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label}格式不正确`)
  }
  return value as Record<string, unknown>
}

function asId(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${label}不能为空`)
  const text = value.trim()
  if (text.length > 100) throw new Error(`${label}不合法`)
  return text
}

function asOptionalInt(value: unknown, label: string, min: number, max: number): number | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${label}需为 ${min}-${max} 的整数`)
  }
  return value
}

/** 递归脱敏事件载荷中的所有字符串，避免凭据经任务事件外泄。 */
function sanitizePayload(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return truncate(maskSensitive(value), MAX_TEXT)
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return value
  if (depth > 4) return undefined
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => sanitizePayload(item, depth + 1))
  }
  if (typeof value === 'object') {
    const result: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value as Record<string, unknown>).slice(0, 50)) {
      const sanitized = sanitizePayload(item, depth + 1)
      if (sanitized !== undefined) result[key] = sanitized
    }
    return result
  }
  return undefined
}

function defaultBroadcast(push: AgentTaskEventPush): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send('agentTask:event', push)
  }
}

function summarize(record: AgentTaskRecord): AgentTaskSummary {
  const steps = record.plan?.steps ?? []
  const current =
    steps.find((step) => step.status === 'in_progress' || step.status === 'awaiting_approval') ??
    steps.find((step) => step.status === 'pending')
  return {
    id: record.task.id,
    title: record.task.title,
    goal: record.task.goal,
    mode: record.task.mode,
    driver: record.task.driver,
    backgroundAt: record.task.backgroundAt,
    resumedFrom: record.task.resumedFrom,
    status: record.task.status,
    planVersion: record.task.planVersion,
    createdAt: record.task.createdAt,
    ...(record.task.startedAt !== undefined ? { startedAt: record.task.startedAt } : {}),
    ...(record.task.finishedAt !== undefined ? { finishedAt: record.task.finishedAt } : {}),
    stepCount: steps.length,
    doneCount: steps.filter((step) => step.status === 'done' || step.status === 'skipped').length,
    ...(current ? { currentStepTitle: current.title } : {})
  }
}

function terminalTask(status: AgentTaskStatus): boolean {
  return status === 'succeeded' || status === 'cancelled' || status === 'manual_takeover'
}

function openStepStatus(status: AgentStepStatus): boolean {
  return status === 'pending' || status === 'in_progress' || status === 'awaiting_approval' || status === 'blocked'
}

/** ACP 会话没有单步调度，工具与审批事件落到当前进行中的步骤上。 */
function activeAcpStep(plan: { steps: AgentPlanStep[] } | null): AgentPlanStep | undefined {
  const steps = plan?.steps ?? []
  return (
    steps.find((step) => step.status === 'in_progress') ??
    steps.find((step) => step.status === 'awaiting_approval') ??
    steps.find((step) => openStepStatus(step.status))
  )
}

/**
 * Agent 任务服务：任务查询与恢复、事件广播、审批绑定、取消/重试/接管，
 * 以及现有 ACP Agent 会话的适配器写入入口与内部运行时端口实现。
 */
export class AgentTaskService {
  private readonly broadcastFn: (push: AgentTaskEventPush) => void
  private readonly now: () => number
  private readonly approvalTimeoutMs: number
  private readonly approvalContext: (
    connectionId?: string
  ) => Promise<{ env?: Environment; requiresProdConfirm: boolean }>
  private readonly cancelled = new Set<string>()
  private readonly pendingApprovals = new Map<string, PendingApproval>()
  private readonly resolvedApprovals = new Map<string, ResolvedApproval>()
  private readonly activeRuns = new Map<string, Promise<unknown>>()
  private acpCancelHandler: ((taskId: string) => void) | null = null
  private internalRunner: ((taskId: string) => Promise<AgentTask>) | null = null

  constructor(options: AgentTaskServiceOptions = {}) {
    this.broadcastFn = options.broadcast ?? defaultBroadcast
    this.now = options.now ?? Date.now
    this.approvalTimeoutMs = options.approvalTimeoutMs ?? DEFAULT_APPROVAL_TIMEOUT_MS
    this.approvalContext = options.approvalContext ?? ((connectionId) => this.defaultApprovalContext(connectionId))
  }

  /** 现有 ACP Agent 会话取消时回调，用于同步中断会话。 */
  setAcpCancelHandler(handler: ((taskId: string) => void) | null): void {
    this.acpCancelHandler = handler
  }

  /** 注册内部 ReAct 运行时执行器（用于重试步骤）；运行时由调用方装配模型与工具端口。 */
  setInternalRunner(runner: ((taskId: string) => Promise<AgentTask>) | null): void {
    this.internalRunner = runner
  }

  /** Called once after acquiring the desktop singleton, before accepting any tasks. */
  recoverInterruptedTasks(): number {
    let recovered = 0
    for (const {task} of listAgentTasks(MAX_AGENT_TASKS)) {
      if (!['queued','planning','running','awaiting_approval','paused'].includes(task.status)) continue
      try {
        this.markTaskManualTakeover(task.id, '上次应用退出时任务中断，旧审批失效。请核对原记录和目标状态，勿重复提交')
        recovered++
      } catch {
        console.warn('中断任务恢复失败，请人工检查任务历史')
      }
    }
    return recovered
  }

  list(input?: AgentTaskListInput): AgentTaskSummary[] {
    const parsed = input === undefined ? {} : asObject(input, '查询参数')
    const limit = asOptionalInt(parsed.limit, 'limit', 1, 50) ?? 20
    return listAgentTasks(limit).map(summarize)
  }

  get(input: AgentTaskQueryInput): AgentTaskDetail {
    const parsed = asObject(input, '查询参数')
    return this.detail(asId(parsed.taskId, '任务编号'))
  }

  background(input:AgentTaskQueryInput):AgentTaskDetail {
    const detail=this.get(input)
    const {task}=detail
    if (!['planning','running','queued','awaiting_approval'].includes(task.status))
      throw Error('仅进行中的任务可转入后台')
    if (task.backgroundAt !== undefined) return detail
    const at=this.now()
    saveAgentTask({...task,backgroundAt:at})
    this.recordEvent(task.id,{type:'background',payload:{at}})
    return this.detail(task.id)
  }

  /** Never hydrate an old ACP session or restore an approval token. Only reconstruct read-only context. */
  checkpoint(input: {taskId:string;planHash:string;confirmed:boolean}, scope:AgentTaskScope) {
    if (input?.confirmed!==true || !input.planHash) throw Error('请先确认只读续查')
    const {task,plan}=this.get(input)
    if (task.driver!=='acp' || !['manual_takeover','failed'].includes(task.status) ||
        !plan || plan.planHash!==input.planHash || task.planVersion!==plan.version)
      throw Error('原任务或计划已变化，请重新核对')
    const original=task.scope
    if (!original?.targets.length || original.moduleAdmin || scope.moduleAdmin ||
        original.targets.length!==scope.targets.length || original.targets.some((t,i)=>
          t.id!==scope.targets[i].id || t.updatedAt!==scope.targets[i].updatedAt) ||
        JSON.stringify(original.incident)!==JSON.stringify(scope.incident))
      throw Error('原任务范围或连接修订不一致，不能续查')
    const events=listAgentTaskEvents(task.id,0,MAX_TASK_EVENTS)
    const receipts=events.flatMap(e=>e.type==='tool_result' && e.payload.ok && e.payload.evidenceRef ?
      [{step:e.stepId,tool:e.payload.tool,ref:e.payload.evidenceRef,write:!!e.payload.write}]:[])
    const verifyOnly=task.verifyOnly || events.some(e=>e.type==='approval' || e.type==='tool_result' && e.payload.write) ||
      plan.steps.some(s=>s.risk!=='read' || s.approvalRequired) || events.length>=MAX_TASK_EVENTS
    const completed=plan.steps.filter(s=>s.status==='done' || s.status==='skipped').map(s=>s.title)
    const remaining=plan.steps.filter(s=>s.status!=='done' && s.status!=='skipped').map(s=>s.title)
    return {taskId:task.id,goal:task.goal,verifyOnly,context:JSON.stringify({
      taskId:task.id,completed,remaining,receipts:receipts.slice(-24),incomplete:events.length>=MAX_TASK_EVENTS,
      pastApprovals:events.flatMap(e=>e.type==='approval' ? [{step:e.stepId,status:e.payload.status}]:[]).slice(-12)
    })}
  }

  interruptBackground(taskId:string) {
    const task=getAgentTask(taskId)?.task
    if (task?.driver==='acp' && task.backgroundAt!==undefined && ['running','awaiting_approval'].includes(task.status))
      this.markTaskManualTakeover(taskId,'应用或引擎停止，原审批失效。请只读核对未决结果，不要重复提交')
  }

  events(input: AgentTaskEventsInput): AgentTaskEvent[] {
    const parsed = asObject(input, '查询参数')
    const taskId = asId(parsed.taskId, '任务编号')
    const afterSeq = asOptionalInt(parsed.afterSeq, 'afterSeq', 0, 100_000) ?? 0
    const limit = asOptionalInt(parsed.limit, 'limit', 1, 500) ?? 200
    const record = getAgentTask(taskId)
    if (!record) throw new Error('任务不存在或已删除')
    return listAgentTaskEvents(taskId, afterSeq, limit)
  }

  cancel(input: AgentTaskCancelInput): AgentTaskDetail {
    const parsed = asObject(input, '取消参数')
    const taskId = asId(parsed.taskId, '任务编号')
    const record = getAgentTask(taskId)
    if (!record) throw new Error('任务不存在或已删除')
    if (terminalTask(record.task.status)) return this.detail(taskId)
    this.cancelled.add(taskId)
    this.resolveTaskApprovals(taskId, 'cancelled')
    if (record.task.driver === 'acp') {
      this.tryAcpCancel(taskId)
      const finished = this.markTaskCancelled(taskId, '用户已取消任务')
      return this.detail(finished?.task.id ?? taskId)
    }
    if (!this.activeRuns.has(taskId)) {
      this.markTaskCancelled(taskId, '用户已取消任务')
    }
    return this.detail(taskId)
  }

  approve(input: AgentTaskApproveInput): AgentTaskDetail {
    const parsed = asObject(input, '审批参数')
    const taskId = asId(parsed.taskId, '任务编号')
    const approvalId = asId(parsed.approvalId, '审批编号')
    const optionId =
      parsed.optionId === null || parsed.optionId === undefined
        ? null
        : asId(parsed.optionId, '审批选项')
    const confirmedProd = parsed.confirmedProd === true
    const record = getAgentTask(taskId)
    if (!record) throw new Error('任务不存在或已删除')
    const pending = this.pendingApprovals.get(approvalId)
    if (!pending || pending.request.taskId !== taskId) {
      throw new Error('审批不存在或已过期')
    }
    const now = this.now()
    if (now >= pending.request.expiresAt) {
      this.settleApproval(pending, {
        approvalId,
        allowed: false,
        reason: 'expired'
      })
      throw new Error('审批已过期，请重新发起')
    }
    if (optionId === 'allow_session') {
      throw new Error('内部运行时暂不支持本次对话允许，请使用允许一次')
    }
    if (optionId === 'allow_always') {
      throw new Error('不允许永久自动授权，请逐次审批')
    }
    const allow = optionId !== null && optionId !== 'reject_once'
    if (optionId !== null && !pending.request.options.some((option) => option.optionId === optionId)) {
      throw new Error('无效的审批选项')
    }
    const requiresConfirm =
      pending.request.requiresProdConfirm === true ||
      pending.request.env === 'prod' ||
      isHighOrCriticalRisk(pending.request.risk)
    if (allow && requiresConfirm && !confirmedProd) {
      throw new Error('该操作作用于生产连接或高/极高风险目标，请勾选生产确认后再允许')
    }
    // 批准前重算当前计划哈希，计划变化即失效
    const currentHash = record.plan?.planHash ?? ''
    if (allow && currentHash !== pending.request.planHash) {
      this.settleApproval(
        pending,
        { approvalId, allowed: false, reason: '计划已变更，审批失效' },
        'denied',
        '计划已变更，审批失效'
      )
      throw new Error('计划已变更，审批已失效，请重新规划后再执行')
    }
    this.settleApproval(
      pending,
      { approvalId, allowed: allow, reason: allow ? undefined : 'denied' },
      allow ? 'allowed' : 'denied'
    )
    if (allow) {
      this.resolvedApprovals.set(approvalId, {
        taskId,
        stepId: pending.request.stepId,
        planHash: pending.request.planHash,
        at: now
      })
      if (this.resolvedApprovals.size > 100) {
        const oldest = [...this.resolvedApprovals.entries()].sort((a, b) => a[1].at - b[1].at)[0]
        if (oldest) this.resolvedApprovals.delete(oldest[0])
      }
    }
    return this.detail(taskId)
  }

  retryStep(input: AgentTaskRetryInput): AgentTaskDetail {
    const parsed = asObject(input, '重试参数')
    const taskId = asId(parsed.taskId, '任务编号')
    const stepId = asId(parsed.stepId, '步骤编号')
    const record = getAgentTask(taskId)
    if (!record) throw new Error('任务不存在或已删除')
    if (record.task.driver !== 'internal') {
      throw new Error('外部 Agent 会话任务不支持单步重试，请重新发起任务')
    }
    if (terminalTask(record.task.status)) throw new Error('任务已结束，不能重试步骤')
    const plan = record.plan
    if (!plan) throw new Error('任务尚未生成计划，无法重试步骤')
    const step = plan.steps.find((item) => item.id === stepId)
    if (!step) throw new Error('步骤不存在或已删除')
    if (step.status !== 'failed' && step.status !== 'blocked') {
      throw new Error('仅失败或阻塞的步骤可以重试')
    }
    if (!this.internalRunner) throw new Error('内部运行时尚未接入，无法重试步骤')
    if (plan.steps.some(s=>s.risk!=='read' || s.approvalRequired) ||
        listAgentTaskEvents(taskId,0,MAX_TASK_EVENTS).some(e=>e.type==='approval'||e.type==='tool_result' && e.payload.write))
      throw Error('涉及变更或审批的任务不可重放，请先核对原回执')
    if(this.activeRuns.has(taskId)) throw Error('任务正在执行，请等待原回执')
    if(this.activeRuns.size>=3) throw Error('限流，同时运行的内部任务已达到 3 个')
    const task: AgentTask = {
      ...record.task,
      status: 'running',
      finishedAt: undefined,
      result: undefined
    }
    saveAgentTask(task)
    this.resetStep(taskId, plan.version, step)
    for (const dep of this.dependentSteps(plan.steps, step.id)) {
      if (dep.status === 'blocked') this.resetStep(taskId, plan.version, dep)
    }
    this.cancelled.delete(taskId)
    this.launchInternal(taskId)
    return this.detail(taskId)
  }

  takeover(input: AgentTaskTakeoverInput): AgentTaskDetail {
    const parsed = asObject(input, '接管参数')
    const taskId = asId(parsed.taskId, '任务编号')
    const reason =
      parsed.reason === undefined || parsed.reason === null
        ? undefined
        : cleanText(String(parsed.reason), 200)
    const record = getAgentTask(taskId)
    if (!record) throw new Error('任务不存在或已删除')
    if (terminalTask(record.task.status)) return this.detail(taskId)
    this.cancelled.add(taskId)
    this.resolveTaskApprovals(taskId, 'manual_takeover')
    if (record.task.driver === 'acp') this.tryAcpCancel(taskId)
    this.markTaskManualTakeover(taskId, reason)
    return this.detail(taskId)
  }

  /** 等待内部运行时任务执行完成；用于测试与受控调用。 */
  async waitForIdle(taskId?: string): Promise<void> {
    const pending = taskId
      ? [this.activeRuns.get(taskId)].filter((item): item is Promise<unknown> => Boolean(item))
      : [...this.activeRuns.values()]
    await Promise.allSettled(pending)
  }

  // ── 现有 ACP Agent 会话适配器入口 ───────────────────────────────────────────

  /**
   * 为一次现有 Agent 会话创建任务与单步计划。
   * 外部会话无法预知未来步骤，因此只映射真实发生的工具调用与结果，不伪造未来步骤。
   */
  beginAcpTask(input: {
    resumedFrom?:string
    verifyOnly?:boolean
    learningRefs?:string[]
    goal: string
    title?: string
    scope?: AgentTaskScope
    role?: AiExpertRole
    modelRef?: { providerId: string; modelId: string } | null
  }): string {
    const goalText = cleanText(typeof input.goal === 'string' ? input.goal : '', MAX_TEXT) || 'Agent 任务'
    const title = cleanText(
      typeof input.title === 'string' && input.title.trim() ? input.title : goalText,
      MAX_TITLE
    )
    const now = this.now()
    const taskId = randomUUID()
    const task: AgentTask = {
      id: taskId,
      title,
      goal: goalText,
      mode: 'agent',
      driver: 'acp',
      ...(input.resumedFrom && {resumedFrom:input.resumedFrom}),
      ...(input.verifyOnly && {verifyOnly:true}),
      learningRefs:input.learningRefs,
      status: 'running',
      ...(input.scope ? { scope: input.scope } : {}),
      planVersion: 0,
      budget: defaultTaskBudget(),
      modelRef: input.modelRef ?? null,
      role: input.role ?? 'general',
      createdAt: now,
      startedAt: now
    }
    createAgentTask(task)
    const plan = validatePlan(
      {
        taskId,
        version: 1,
        title,
        goal: goalText,
        assumptions: [],
        constraints: ['由现有 Agent 会话执行，步骤按真实工具调用与结果记录'],
        steps: [
          {
            id: 'run',
            title: truncate(title, MAX_STEP_TITLE),
            description: goalText,
            expectedOutcome: 'Agent 会话返回完成回执或明确错误',
            risk: 'read',
            approvalRequired: false,
            toolHints: [],
            maxAttempts: 1
          }
        ],
        scope: input.scope,
        now
      },
      []
    )
    const step = plan.steps[0]
    step.status = 'in_progress'
    step.attempts = 1
    step.startedAt = now
    plan.updatedAt = now
    task.planVersion = 1
    replaceAgentPlan(task, plan)
    this.recordEvent(taskId, {
      type: 'plan_updated',
      payload: { version: 1, planHash: plan.planHash, stepCount: 1, diff: { added: ['run'], removed: [], changed: [] } }
    })
    this.recordEvent(taskId, {
      type: 'step_updated',
      stepId: step.id,
      payload: { stepId: step.id, status: 'in_progress', title: step.title, attempts: 1 }
    })
    return taskId
  }

  /**
   * 同步 ACP 模型通过 todo_write 维护的任务清单为多步骤计划。
   * 只映射模型实际写下的步骤与状态，不补造未出现的步骤。
   */
  syncAcpTodos(
    taskId: string,
    rawItems: ReadonlyArray<{ content?: unknown; status?: unknown }>
  ): void {
    try {
      const record = getAgentTask(taskId)
      if (!record || terminalTask(record.task.status)) return
      if (!Array.isArray(rawItems) || rawItems.length === 0) return
      const previous = record.plan
      const items = rawItems
        .slice(0, MAX_PLAN_STEPS)
        .map((item) => {
          const title = cleanText(
            typeof item?.content === 'string' ? item.content : '',
            MAX_STEP_TITLE
          )
          const rawStatus = typeof item?.status === 'string' ? item.status.trim() : ''
          const status: AgentStepStatus =
            rawStatus === 'completed' || rawStatus === 'done'
              ? 'done'
              : rawStatus === 'in_progress' || rawStatus === 'in-progress'
                ? 'in_progress'
                : 'pending'
          return { title, status }
        })
        .filter((item) => item.title.length > 0)
      if (items.length === 0) return
      if (
        previous &&
        previous.steps.length === items.length &&
        previous.steps.every(
          (step, index) =>
            step.title === items[index].title && step.status === items[index].status
        )
      ) {
        return
      }

      const now = this.now()
      // 同名步骤无法可靠匹配，不能把一份回执复用到多个步骤。
      const previousByTitle = new Map<string, AgentPlanStep>()
      for (const step of previous?.steps ?? []) {
        if (previous?.steps.filter(s => s.title === step.title).length === 1 &&
            items.filter(s => s.title === step.title).length === 1) {
          previousByTitle.set(step.title, step)
        }
      }
      const version = record.task.planVersion + 1
      const plan = validatePlan(
        {
          taskId,
          version,
          title: record.task.title,
          goal: record.task.goal,
          assumptions: previous?.assumptions ?? [],
          constraints: previous?.constraints?.length
            ? previous.constraints
            : ['步骤清单来自 Agent 任务进度记录，按真实工具调用补充证据'],
          steps: items.map((item, index) => ({
            id: `todo-${index + 1}`,
            title: item.title,
            description: item.title,
            expectedOutcome: `完成：${item.title}`,
            risk: 'read',
            approvalRequired: false,
            maxAttempts: 1
          })),
          scope: record.task.scope,
          reason: 'Agent 更新任务步骤清单',
          now
        },
        []
      )
      plan.steps.forEach((step, index) => {
        const item = items[index]
        const prev = previousByTitle.get(item.title)
        step.status = item.status
        if (prev) {
          step.attempts = prev.attempts
          step.evidenceRefs = [...prev.evidenceRefs]
          step.artifactRefs = [...prev.artifactRefs]
          if (prev.summary) step.summary = prev.summary
          if (prev.error) step.error = prev.error
          if (prev.startedAt !== undefined) step.startedAt = prev.startedAt
          if (prev.finishedAt !== undefined) step.finishedAt = prev.finishedAt
        }
        // 待办清单是模型维护的进度视图；工具回执与任务成败由收口审查统一核对，
        // 步骤在清单创建前已完成或本身不需要调用工具时没有独立证据，不能据此降级。
        if (step.status === 'done' && step.error) {
          step.status = 'failed'
        }
        if (step.status === 'in_progress') {
          if (step.startedAt === undefined) step.startedAt = now
          step.attempts = Math.max(1, step.attempts)
        } else if (step.status === 'done') {
          if (step.startedAt === undefined) step.startedAt = now
          if (step.finishedAt === undefined) step.finishedAt = now
          step.attempts = Math.max(1, step.attempts)
        }
      })
      replaceAgentPlan(record.task, plan)
      this.recordEvent(taskId, {
        type: 'plan_updated',
        payload: {
          version: plan.version,
          planHash: plan.planHash,
          stepCount: plan.steps.length,
          diff: diffPlans(previous, plan)
        }
      })
      plan.steps.forEach((step) => {
        const prev = previousByTitle.get(step.title)
        if (prev && prev.status === step.status) return
        this.recordEvent(taskId, {
          type: 'step_updated',
          stepId: step.id,
          payload: {
            stepId: step.id,
            status: step.status,
            title: step.title,
            attempts: step.attempts,
            ...(step.summary ? { summary: step.summary } : {})
          }
        })
      })
    } catch {
      // 模型给出的清单格式异常时忽略，不影响 Agent 对话
    }
  }

  recordAcpThought(taskId: string, text: string): void {
    if (typeof text !== 'string' || !text.trim()) return
    try {
      this.recordEvent(taskId, {
        type: 'thought_summary',
        payload: { text: truncate(maskSensitive(text.trim()), 300) }
      })
    } catch {
      // 适配器写入失败不影响对话
    }
  }

  recordAcpToolCall(taskId: string, input: { toolCallId?: string; title: string }): void {
    try {
      const record = getAgentTask(taskId)
      if (!record || terminalTask(record.task.status)) return
      const title = cleanText(input.title || '工具调用', 80)
      const step = activeAcpStep(record.plan)
      this.recordEvent(taskId, {
        type: 'tool_call',
        ...(step ? { stepId: step.id } : {}),
        payload: {
          ...(input.toolCallId ? { toolCallId: input.toolCallId.slice(0, 100) } : {}),
          tool: title,
          title
        }
      })
      if (step && !step.summary) {
        step.summary = truncate(`调用工具：${title}`, 300)
        saveAgentStep(taskId, record.task.planVersion, step)
      }
    } catch {
      // 适配器写入失败不影响对话
    }
  }

  acpBinding(taskId: string) {
    const record = getAgentTask(taskId)
    if (!record?.plan || record.task.driver !== 'acp' ||
        !['running','awaiting_approval'].includes(record.task.status)) return null
    return {stepId:activeAcpStep(record.plan)?.id, planVersion:record.task.planVersion, planHash:record.plan.planHash}
  }

  updateAcpBudget(taskId: string, budget: AgentTask['budget']) {
    const record = getAgentTask(taskId)
    if (record?.task.driver === 'acp' && record.task.status === 'running') saveAgentTask({...record.task,budget})
  }

  recordAcpToolResult(
    taskId: string,
    input: Partial<ToolAttempt> & {
      artifactRef?: string
      tool: string
      moduleAction?: string
      write?: boolean
      ok: boolean
      durationMs: number
      summary?: string
      error?: string
      preApprovalBlocked?: 'conflict' | 'policy_denied' | 'hard_blocked'
    }
  ): void {
    try {
      const record = getAgentTask(taskId)
      if (!record || terminalTask(record.task.status)) return
      const step = input.stepId ? record.plan?.steps.find(item => item.id === input.stepId) : activeAcpStep(record.plan)
      const tool = cleanText(input.tool || '工具', 80)
      const evidenceRef = input.ok || input.attemptId ? `tool:${tool}:acp:${randomUUID()}` : undefined
      if (step) {
        if (input.attempt) step.attempts = Math.max(step.attempts,input.attempt)
        if (input.ok && evidenceRef) step.evidenceRefs.push(evidenceRef)
        if (input.ok && input.write && input.approvalId && input.artifactRef &&
            /^sha256:[a-f0-9]{64}$/.test(input.artifactRef) && !step.artifactRefs.includes(input.artifactRef)) {
          step.artifactRefs.push(input.artifactRef)
          this.recordEvent(taskId,{type:'artifact',stepId:step.id,payload:{artifactRef:input.artifactRef}})
        }
        step.summary = input.ok
          ? truncate(maskSensitive(input.summary?.trim() || `工具 ${tool} 执行成功`), 300)
          : truncate(`工具 ${tool} 执行失败`, 300)
        if (!input.ok) {
          step.error = truncate(maskSensitive(input.error?.trim() || `工具 ${tool} 执行失败`), 300)
        }
        saveAgentStep(taskId, record.task.planVersion, step)
      }
      this.recordEvent(taskId, {
        type: 'tool_result',
        ...(input.stepId || step ? {stepId:input.stepId ?? step?.id} : {}),
        payload: {
          tool,
          ...(input.attemptId && {attemptId:input.attemptId, attempt:input.attempt, checkKey:input.checkKey,
            planVersion:input.planVersion, approvalId:input.approvalId, draftHash:input.draftHash, targetIndex:input.targetIndex}),
          write: input.write === true,
          ...(input.moduleAction && {moduleAction:input.moduleAction}),
          ok: input.ok,
          durationMs: Math.max(0, Math.round(input.durationMs)),
          ...(input.summary?.trim() ? { summary: truncate(maskSensitive(input.summary.trim()), 300) } : {}),
          ...(input.error?.trim() ? { error: truncate(maskSensitive(input.error.trim()), 300) } : {}),
          ...(evidenceRef ? { evidenceRef } : {}),
          ...(input.preApprovalBlocked ? { preApprovalBlocked: input.preApprovalBlocked } : {})
        }
      })
      if (step?.error && input.ok && input.checkKey && !input.write) {
        const events = listAgentTaskEvents(taskId,0,MAX_TASK_EVENTS).filter(event => event.stepId === step.id)
        if (!reviewAcpEvents(events).issues.size) {
          step.error = undefined
          saveAgentStep(taskId,record.task.planVersion,step)
        }
      }
    } catch {
      // 适配器写入失败不影响对话
    }
  }

  recordAcpApproval(
    taskId: string,
    input: {
      approvalId: string
      title: string
      status: 'requested' | 'allowed' | 'denied' | 'expired' | 'revised' | 'hard_blocked'
      risk?: AiApprovalRisk
      staticRisk?: AiApprovalRisk
      aiRisk?: AiApprovalRisk
      finalRisk?: AiApprovalRisk
      grantLevel?: AiApprovalGrantLevel
      grantId?: string
      hardBlockRuleId?: string
      env?: Environment
      requiresProdConfirm?: boolean
      detail?: string
      actionHash?: string
      previewHash?: string
      revise?: boolean
      reviseFeedback?: string
    }
  ): boolean {
    try {
      const record = getAgentTask(taskId)
      if (!record || !['running','awaiting_approval'].includes(record.task.status)) return false
      const step = activeAcpStep(record.plan)
      const waiting = input.status === 'requested'
      if (record.task.status === (waiting ? 'running' : 'awaiting_approval')) {
        saveAgentTask({...record.task,status:waiting ? 'awaiting_approval' : 'running'})
        if (step && step.status === (waiting ? 'in_progress' : 'awaiting_approval')) {
          step.status = waiting ? 'awaiting_approval' : 'in_progress'
          saveAgentStep(taskId, record.task.planVersion, step)
        }
      }
      this.recordEvent(taskId, {
        type: 'approval',
        ...(step ? { stepId: step.id } : {}),
        payload: {
          approvalId: input.approvalId.slice(0, 100),
          ...(input.actionHash && {actionHash:input.actionHash}),
          ...(input.previewHash && {previewHash:input.previewHash}),
          ...(input.revise && {revise:true}),
          ...(input.reviseFeedback ? { reviseFeedback: cleanText(input.reviseFeedback, 200) } : {}),
          stepId: step?.id ?? '',
          title: cleanText(input.title || '变更操作', 120),
          risk: input.risk ?? 'medium',
          ...(input.staticRisk ? { staticRisk: input.staticRisk } : {}),
          ...(input.aiRisk ? { aiRisk: input.aiRisk } : {}),
          ...(input.finalRisk ? { finalRisk: input.finalRisk } : {}),
          ...(input.grantLevel ? { grantLevel: input.grantLevel } : {}),
          ...(input.grantId ? { grantId: input.grantId.slice(0, 100) } : {}),
          ...(input.hardBlockRuleId ? { hardBlockRuleId: input.hardBlockRuleId.slice(0, 100) } : {}),
          ...(input.env ? { env: input.env } : {}),
          ...(input.requiresProdConfirm ? { requiresProdConfirm: true } : {}),
          ...(input.detail ? { detail: truncate(maskSensitive(input.detail), 300) } : {}),
          planHash: record.plan?.planHash ?? '',
          status: input.status
        }
      })
      return true
    } catch {
      return false
    }
  }

  /** ACP Agent 会话结束/失败/取消时收敛任务与步骤状态；已终态任务不覆盖。 */
  finishAcpTask(
    taskId: string,
    outcome: { status: 'succeeded' | 'failed' | 'cancelled'; summary?: string; error?: string }
  ): void {
    try {
      const record = getAgentTask(taskId)
      if (!record || record.task.driver !== 'acp' || !['running','awaiting_approval'].includes(record.task.status)) return
      if (outcome.status === 'cancelled') {
        this.markTaskCancelled(taskId, outcome.summary || 'Agent 会话已取消')
        return
      }
      const now = this.now()
      const steps = record.plan?.steps ?? []
      const events = listAgentTaskEvents(taskId, 0, MAX_TASK_EVENTS)
      const { issues, hasAction } = reviewAcpEvents(events)
      const pureChat = !hasAction && steps.length === 1 && steps[0].id === 'run'
      // 多步待办清单不能仅凭模型自报完成收口，至少需要一条成功工具回执作为证据；
      // 步骤级独立证据不做强绑定，因为一个步骤可包含多次工具调用或无需工具。
      const hasToolEvidence = events.some(
        (event) =>
          event.type === 'tool_result' &&
          event.payload.ok === true &&
          (!record.task.resumedFrom || (!event.payload.write && event.payload.tool !== 'ops_list_connections')) &&
          typeof event.payload.evidenceRef === 'string'
      )
      if (!pureChat && !hasToolEvidence) issues.add('缺少可验证的工具回执')
      if (record.task.resumedFrom && !hasToolEvidence) issues.add('只读续查未取得新证据，原任务结果仍待核对')
      const stopped = outcome.status === 'failed'
        ? truncate(maskSensitive(outcome.error?.trim() || 'Agent 会话执行失败'), 300)
        : undefined
      if (stopped) issues.add(stopped)
      if (!steps.length) issues.add('任务计划缺失，请核对执行记录')
      if (events.length + steps.length + 1 > MAX_TASK_EVENTS) issues.add('任务事件记录不完整，请人工核对')
      for (const step of steps) {
        if (step.status === 'done' || step.status === 'skipped') continue
        const waiting = step.status === 'pending' || step.status === 'blocked'
        if (waiting) {
          step.status = 'blocked'
          step.error ??= `步骤未核实：${step.title}`
        } else if (!step.error && !issues.size && (pureChat || step.evidenceRefs.length > 0)) {
          step.status = 'done'
          if (pureChat) step.summary = '对话已结束，未执行工具操作'
        } else {
          step.status = 'failed'
          step.error = stopped ?? step.error ?? issues.values().next().value ?? `缺少执行回执：${step.title}`
        }
        if (step.error) issues.add(step.error)
        step.finishedAt = now
        saveAgentStep(taskId, record.task.planVersion, step)
        if (events.length + steps.length + 1 <= MAX_TASK_EVENTS) {
          this.recordEvent(taskId, {
            type: 'step_updated',
            stepId: step.id,
            payload: {
              stepId: step.id, status: step.status, title: step.title, attempts: step.attempts,
              ...(step.summary ? { summary: step.summary } : {}),
              ...(step.error ? { error: step.error } : {})
            }
          })
        }
      }
      const success = issues.size === 0
      const unresolved = [...issues].slice(0, 20)
      // 待办清单替换旧计划后，旧步骤上的取证仍保留在事件记录中，结果汇总一并带上。
      const evidenceRefs = [
        ...new Set([
          ...steps.flatMap((item) => item.evidenceRefs),
          ...events.flatMap((event) =>
            event.type === 'tool_result' &&
            event.payload.ok === true &&
            typeof event.payload.evidenceRef === 'string'
              ? [event.payload.evidenceRef]
              : []
          )
        ])
      ]
      const task: AgentTask = {
        ...record.task,
        status: success ? 'succeeded' : 'failed',
        finishedAt: now,
        result: {
          summary: success
            ? truncate(maskSensitive(outcome.summary?.trim() || 'Agent 会话已完成'), 300)
            : stopped ?? unresolved[0],
          unresolved,
          evidenceRefs,
          artifactRefs: [...new Set(steps.flatMap((item) => item.artifactRefs))]
        }
      }
      saveAgentTask(task)
      this.recordEvent(taskId, {
        type: 'finished',
        payload: {
          status: task.status,
          summary: task.result?.summary,
          ...(task.result?.unresolved.length ? { error: task.result.unresolved[0] } : {})
        }
      })
    } catch {
      // 适配器收口失败不影响对话结果
    }
  }

  // ── 内部运行时端口实现 ─────────────────────────────────────────────────────

  /** 运行时持久化端口：直接落到本地仓储并广播事件。 */
  createRuntimeStore(): AgentRuntimeStore {
    return {
      get: (taskId) => {
        const record = getAgentTask(taskId)
        return record ? { task: record.task, plan: record.plan } : null
      },
      saveTask: (task) => {
        saveAgentTask(task)
      },
      replacePlan: (task, plan) => {
        replaceAgentPlan(task, plan)
      },
      saveStep: (taskId, planVersion, step) => {
        saveAgentStep(taskId, planVersion, step)
      },
      addEvent: (taskId, draft) => this.recordEvent(taskId, draft),
      isCancelled: (taskId) => this.cancelled.has(taskId)
    }
  }

  /** 审批端口：任务内审批与计划哈希绑定，超时或取消自动拒绝。 */
  createApprovalPort(): AgentApprovalPort {
    return {
      request: (input) => this.requestTaskApproval(input),
      confirm: (input) => this.confirmTaskApproval(input)
    }
  }

  /** 内部运行时创建任务入口（供后续部署类 spec 与单测使用）。 */
  createInternalTask(input: {
    goal: string
    title?: string
    scope?: AgentTaskScope
    role?: AiExpertRole
    modelRef?: { providerId: string; modelId: string } | null
  }): AgentTaskDetail {
    const goal = cleanText(typeof input.goal === 'string' ? input.goal : '', MAX_TEXT)
    if (!goal) throw new Error('任务目标不能为空')
    const now = this.now()
    const task: AgentTask = {
      id: randomUUID(),
      title: cleanText(
        typeof input.title === 'string' && input.title.trim() ? input.title : goal,
        MAX_TITLE
      ),
      goal,
      mode: 'agent',
      driver: 'internal',
      status: 'queued',
      ...(input.scope ? { scope: input.scope } : {}),
      planVersion: 0,
      budget: defaultTaskBudget(),
      modelRef: input.modelRef ?? null,
      role: input.role ?? 'general',
      createdAt: now
    }
    createAgentTask(task)
    return this.detail(task.id)
  }

  /** 启动内部运行时任务；执行器未注册时返回可读错误，不伪进度。 */
  startInternalTask(taskId: string): AgentTaskDetail {
    const record = getAgentTask(asId(taskId, '任务编号'))
    if (!record) throw new Error('任务不存在或已删除')
    if (record.task.driver !== 'internal') throw new Error('仅内部运行时任务可通过此入口执行')
    if (!this.internalRunner) throw new Error('内部运行时尚未接入，无法执行任务')
    this.cancelled.delete(record.task.id)
    this.launchInternal(record.task.id)
    return this.detail(record.task.id)
  }

  // ── 内部实现 ───────────────────────────────────────────────────────────────

  private detail(taskId: string): AgentTaskDetail {
    const record = getAgentTask(taskId)
    if (!record) throw new Error('任务不存在或已删除')
    const approval = [...this.pendingApprovals.values()].find(
      (item) => item.request.taskId === taskId
    )?.request
    return { task: record.task, plan: record.plan, approval: approval ?? null }
  }

  private recordEvent(taskId: string, draft: AgentTaskEventDraft): AgentTaskEvent {
    const sanitized = sanitizePayload(draft.payload) as Record<string, unknown>
    // M135-2：64 位十六进制 SHA-256 哈希可能包含连续数字误命中手机号/身份证正则，统一豁免脱敏。
    if (draft.type === 'approval') {
      const hex64 = /^[a-f0-9]{64}$/i
      if (typeof draft.payload.planHash === 'string' && hex64.test(draft.payload.planHash)) {
        sanitized.planHash = draft.payload.planHash
      }
      if (typeof draft.payload.actionHash === 'string' && hex64.test(draft.payload.actionHash)) {
        sanitized.actionHash = draft.payload.actionHash
      }
      if (typeof draft.payload.previewHash === 'string' && hex64.test(draft.payload.previewHash)) {
        sanitized.previewHash = draft.payload.previewHash
      }
    }
    let event:AgentTaskEvent
    try {
      event = appendAgentTaskEvent(taskId, {
        ...draft,
        ...(draft.stepId ? { stepId: draft.stepId } : {}),
        payload: sanitized
      } as AgentTaskEventDraft)
    } finally {
      if (draft.type === 'finished') this.reflectTask(taskId)
    }
    try {
      const terminalNotice = draft.type==='finished' || draft.type==='approval' || draft.type==='background'
      const background = terminalNotice && getAgentTask(taskId)?.task.backgroundAt!==undefined
      this.broadcastFn({ taskId, event, ...(background && {background:true}) })
    } catch (cause) {
      console.warn('任务事件广播失败', errorMessage(cause))
    }
    return event
  }

  private reflectTask(taskId:string) {
    try {
      const record = getAgentTask(taskId)
      if (!record) return
      const reflection = reflect(record,listAgentTaskEvents(taskId,0,MAX_TASK_EVENTS))
      captureLearning(learningDraft(reflection),prior=>{
        const c = prior.candidate
        const success = reflection.outcome === 'succeeded'
        if (success) c.successes++
        else c.failures++
        c.confidence = confidence(c)
        prior.updatedAt = Date.now()
        prior.revision = randomUUID()
        prior.audit = [...prior.audit.slice(-49),{at:prior.updatedAt,action:success?'推荐后任务成功':'推荐后任务未成功',version:c.version}]
      })
      scheduleAutoLearn(taskId)
    } catch {
      console.warn('任务复盘写入失败，原执行结果保留')
    }
  }

  private launchInternal(taskId: string): void {
    const runner = this.internalRunner
    if (!runner) throw new Error('内部运行时尚未接入，无法执行任务')
    const promise = runner(taskId)
      .catch(() => {
        // 运行时内部已收敛任务状态；这里避免未处理拒绝
      })
      .finally(() => {
        if (this.activeRuns.get(taskId) === promise) this.activeRuns.delete(taskId)
      })
    this.activeRuns.set(taskId, promise)
  }

  private dependentSteps(steps: readonly AgentPlanStep[], stepId: string): AgentPlanStep[] {
    const result: AgentPlanStep[] = []
    const queue = [stepId]
    while (queue.length > 0) {
      const current = queue.shift()!
      for (const step of steps) {
        if (result.includes(step) || step.id === stepId) continue
        if (step.dependsOn.includes(current)) {
          result.push(step)
          queue.push(step.id)
        }
      }
    }
    return result
  }

  private resetStep(taskId: string, planVersion: number, step: AgentPlanStep): void {
    const next: AgentPlanStep = {
      ...step,
      status: 'pending',
      attempts: 0,
      startedAt: undefined,
      finishedAt: undefined,
      summary: undefined,
      error: undefined
    }
    saveAgentStep(taskId, planVersion, next)
    this.recordEvent(taskId, {
      type: 'step_updated',
      stepId: next.id,
      payload: { stepId: next.id, status: next.status, title: next.title, attempts: 0, summary: '已重置，等待重试' }
    })
  }

  private tryAcpCancel(taskId: string): void {
    try {
      this.acpCancelHandler?.(taskId)
    } catch {
      // 会话可能已结束，取消失败不影响任务状态收敛
    }
  }

  private interruptionNotes(taskId: string): string[] {
    const events = listAgentTaskEvents(taskId,0,MAX_TASK_EVENTS)
    const {issues} = reviewAcpEvents(events)
    let receipts = 0
    for (const event of events) {
      if (event.type === 'tool_result' && event.payload.write && event.payload.ok) receipts++
    }
    if (events.length >= MAX_TASK_EVENTS) issues.add('任务记录可能不完整，需人工核对')
    if (receipts) issues.add('已收到 ' + receipts + ' 次变更成功回执，请核对后续业务验证，勿整批重试')
    return [...issues].map(item => truncate(maskSensitive(item),300)).slice(-20)
  }

  private markTaskCancelled(taskId: string, summary: string): AgentTaskRecord | null {
    const record = getAgentTask(taskId)
    if (!record) return null
    if (terminalTask(record.task.status)) return record
    const now = this.now()
    const plan = record.plan
    if (plan) {
      for (const step of plan.steps) {
        if (!openStepStatus(step.status)) continue
        const wasActive = step.status === 'in_progress' || step.status === 'awaiting_approval'
        step.status = 'cancelled'
        step.finishedAt = now
        step.summary = wasActive
          ? '任务已取消；已下发的操作结果可能仍会生效，需人工核对'
          : '任务已取消，未执行'
        saveAgentStep(taskId, record.task.planVersion, step)
        this.recordEvent(taskId, {
          type: 'step_updated',
          stepId: step.id,
          payload: {
            stepId: step.id,
            status: step.status,
            title: step.title,
            summary: step.summary,
            attempts: step.attempts
          }
        })
      }
    }
    const updated = getAgentTask(taskId)
    if (!updated) return null
    const task: AgentTask = {
      ...updated.task,
      status: 'cancelled',
      finishedAt: now,
      result: {
        summary: truncate(maskSensitive(summary), 300),
        unresolved: [...this.interruptionNotes(taskId), ...(updated.plan?.steps ?? [])
          .filter((step) => step.status === 'failed' || step.status === 'blocked')
          .map((step) => `${step.title}（${step.status}）`)],
        evidenceRefs: updated.plan
          ? [...new Set(updated.plan.steps.flatMap((step) => step.evidenceRefs))]
          : [],
        artifactRefs: updated.plan
          ? [...new Set(updated.plan.steps.flatMap((step) => step.artifactRefs))]
          : []
      }
    }
    saveAgentTask(task)
    this.recordEvent(taskId, {
      type: 'finished',
      payload: { status: task.status, summary: task.result?.summary }
    })
    return getAgentTask(taskId)
  }

  private markTaskManualTakeover(taskId: string, reason?: string): void {
    const record = getAgentTask(taskId)
    if (!record || terminalTask(record.task.status)) return
    const now = this.now()
    const plan = record.plan
    const history = listAgentTaskEvents(taskId,0,MAX_TASK_EVENTS)
    let remaining = MAX_TASK_EVENTS - history.length
    if (record.task.driver === 'acp') {
      const resolved = new Set<string>()
      for (const event of history.reverse()) {
        if (remaining <= 1) break
        if (event.type !== 'approval' || resolved.has(event.payload.approvalId)) continue
        resolved.add(event.payload.approvalId)
        if (event.payload.status !== 'requested') continue
        this.recordEvent(taskId, {
          type:'approval', stepId:event.stepId, payload:{...event.payload,status:'expired'}
        })
        remaining--
      }
    }
    if (plan) {
      for (const step of plan.steps) {
        if (!openStepStatus(step.status)) continue
        const pending = step.status === 'pending'
        step.status = 'cancelled'
        step.finishedAt = now
        step.summary = pending ? '未调度，已转人工接管' : '任务中断，请按原回执核对执行状态，勿重放'
        saveAgentStep(taskId, record.task.planVersion, step)
        if (remaining <= 1) continue
        remaining--
        this.recordEvent(taskId, {
          type: 'step_updated',
          stepId: step.id,
          payload: { stepId: step.id, status: step.status, title: step.title, summary: step.summary }
        })
      }
    }
    const updated = getAgentTask(taskId)
    if (!updated) return
    const summary = `已转人工接管${reason ? `：${reason}` : ''}`
    const task: AgentTask = {
      ...updated.task,
      status: 'manual_takeover',
      finishedAt: now,
      result: {
        summary: truncate(maskSensitive(summary), 300),
        unresolved: [...this.interruptionNotes(taskId), ...(updated.plan?.steps ?? [])
          .filter((step) => step.status === 'failed' || step.status === 'blocked')
          .map((step) => `${step.title}（${step.status}）`)],
        evidenceRefs: updated.plan
          ? [...new Set(updated.plan.steps.flatMap((step) => step.evidenceRefs))]
          : [],
        artifactRefs: updated.plan
          ? [...new Set(updated.plan.steps.flatMap((step) => step.artifactRefs))]
          : []
      }
    }
    saveAgentTask(task)
    if (!remaining) return
    this.recordEvent(taskId, {
      type: 'finished',
      payload: { status: task.status, summary: task.result?.summary }
    })
  }

  private async defaultApprovalContext(
    connectionId?: string
  ): Promise<{ env?: Environment; requiresProdConfirm: boolean }> {
    let requireProdConfirm = true
    try {
      const policy = await readGovernancePolicy()
      requireProdConfirm = policy.requireProdConfirm
    } catch {
      requireProdConfirm = true
    }
    let env: Environment | undefined
    if (connectionId) {
      try {
        const connections = await readConnections()
        env = connections.find((item) => item.id === connectionId)?.env
      } catch {
        env = undefined
      }
    }
    return { env, requiresProdConfirm: env === 'prod' && requireProdConfirm }
  }

  private async requestTaskApproval(input: AgentApprovalRequestInput): Promise<AgentApprovalDecision> {
    const record = getAgentTask(input.taskId)
    if (!record) throw new Error('任务不存在或已删除')
    const context = await this.approvalContext(input.connectionId)
    const risk = input.stepRisk === 'high' ? 'high' : classifyApprovalRisk(
      { kind: 'execute', name: input.tool, title: input.title },
      context.env
    )
    const approvalId = randomUUID()
    const now = this.now()
    const expiresAt = now + this.approvalTimeoutMs
    const request: AgentTaskApprovalRequest = {
      id: approvalId,
      taskId: input.taskId,
      stepId: input.stepId,
      planId: input.planId,
      planHash: input.planHash,
      title: cleanText(maskSensitive(input.title), 120),
      kind: 'execute',
      ...(input.detail ? { detail: maskSensitive(input.detail) } : {}),
      risk,
      ...(context.env ? { env: context.env } : {}),
      ...(context.requiresProdConfirm || context.env === 'prod' || risk === 'high' ? { requiresProdConfirm: true } : {}),
      options: [
        { optionId: 'allow_once', name: '允许执行', kind: 'allow_once' },
        { optionId: 'reject_once', name: '拒绝', kind: 'reject_once' }
      ],
      createdAt: now,
      expiresAt
    }
    return new Promise<AgentApprovalDecision>((resolve) => {
      const timer = setTimeout(() => {
        const pending = this.pendingApprovals.get(approvalId)
        if (!pending) return
        this.settleApproval(pending, { approvalId, allowed: false, reason: 'expired' }, 'expired')
      }, this.approvalTimeoutMs)
      timer.unref?.()
      this.pendingApprovals.set(approvalId, { request, resolve, timer })
      this.recordEvent(input.taskId, {
        type: 'approval',
        stepId: input.stepId,
        payload: {
          approvalId,
          stepId: input.stepId,
          title: request.title,
          risk,
          ...(context.env ? { env: context.env } : {}),
          ...(context.requiresProdConfirm ? { requiresProdConfirm: true } : {}),
          ...(request.detail ? { detail: request.detail } : {}),
          planHash: request.planHash,
          status: 'requested'
        }
      })
    })
  }

  private confirmTaskApproval(input: {
    taskId: string
    stepId: string
    approvalId: string
    planHash: string
  }): boolean {
    const resolved = this.resolvedApprovals.get(input.approvalId)
    this.resolvedApprovals.delete(input.approvalId)
    if (!resolved) return false
    if (
      resolved.taskId !== input.taskId ||
      resolved.stepId !== input.stepId ||
      resolved.planHash !== input.planHash
    ) {
      return false
    }
    const record = getAgentTask(input.taskId)
    if (!record) return false
    if ((record.plan?.planHash ?? '') !== input.planHash) return false
    return true
  }

  private settleApproval(
    pending: PendingApproval,
    decision: AgentApprovalDecision,
    status?: 'allowed' | 'denied' | 'expired',
    detail?: string
  ): void {
    const approvalId = pending.request.id
    const existing = this.pendingApprovals.get(approvalId)
    if (!existing) return
    clearTimeout(pending.timer)
    this.pendingApprovals.delete(approvalId)
    const finalStatus =
      status ??
      (decision.allowed ? 'allowed' : decision.reason === 'expired' ? 'expired' : 'denied')
    try {
      this.recordEvent(pending.request.taskId, {
        type: 'approval',
        stepId: pending.request.stepId,
        payload: {
          approvalId,
          stepId: pending.request.stepId,
          title: pending.request.title,
          risk: pending.request.risk,
          ...(pending.request.env ? { env: pending.request.env } : {}),
          ...(pending.request.requiresProdConfirm ? { requiresProdConfirm: true } : {}),
          ...(pending.request.detail ? { detail: pending.request.detail } : {}),
          ...(detail ? { detail: truncate(maskSensitive(detail), 300) } : {}),
          planHash: pending.request.planHash,
          status: finalStatus
        }
      })
    } catch {
      // 事件写入失败不阻断审批结论
    }
    pending.resolve(decision)
  }

  private resolveTaskApprovals(
    taskId: string,
    reason: 'cancelled' | 'manual_takeover'
  ): void {
    for (const pending of [...this.pendingApprovals.values()]) {
      if (pending.request.taskId !== taskId) continue
      this.settleApproval(
        pending,
        { approvalId: pending.request.id, allowed: false, reason },
        'denied',
        reason === 'cancelled' ? '任务已取消' : '已转人工接管'
      )
    }
  }
}

export const agentTaskService = new AgentTaskService()

/** 供测试构造独立服务实例并注入依赖。 */
export function createAgentTaskService(options?: AgentTaskServiceOptions): AgentTaskService {
  return new AgentTaskService(options)
}
