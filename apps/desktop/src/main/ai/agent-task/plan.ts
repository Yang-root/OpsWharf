import { createHash, randomUUID } from 'node:crypto'
import type { AgentTaskScope } from '../../../shared/contracts/ai'
import type {
  AgentPlanDiff,
  AgentPlanStep,
  AgentStepRisk,
  AgentTaskPlan
} from '../../../shared/contracts/agent-task'

export const MAX_PLAN_STEPS = 12
export const MAX_STEP_TITLE = 40
export const MAX_STEP_TEXT = 500
export const MAX_PLAN_TEXT = 2000
export const MAX_PLAN_ITEMS = 8
export const MAX_TOOL_HINTS = 5
export const MAX_STEP_ATTEMPTS = 3

/** 计划校验所需的工具元数据；只关心名称与读写属性。 */
export interface PlanToolInfo {
  name: string
  write: boolean
}

export interface PlanValidationInput {
  taskId: string
  version: number
  title: unknown
  goal: unknown
  assumptions?: unknown
  constraints?: unknown
  steps: unknown
  reason?: unknown
  scope?: AgentTaskScope
  id?: string
  now?: number
}

const GENERIC_OUTCOMES = new Set([
  '完成',
  '已完成',
  '成功',
  '已完成部署',
  '完成部署',
  '部署成功',
  '任务完成',
  'done',
  'ok'
])

function fail(message: string): never {
  throw new Error(`计划不合法：${message}`)
}

function text(value: unknown, label: string, min: number, max: number): string {
  if (typeof value !== 'string') fail(`${label}必须是文本`)
  const trimmed = value.trim()
  if (trimmed.length < min) fail(`${label}不能为空`)
  if (trimmed.length > max) fail(`${label}不能超过 ${max} 个字符`)
  return trimmed
}

function textList(value: unknown, label: string): string[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) fail(`${label}必须是数组`)
  if (value.length > MAX_PLAN_ITEMS) fail(`${label}最多 ${MAX_PLAN_ITEMS} 项`)
  const items: string[] = []
  for (const raw of value) {
    if (typeof raw !== 'string') fail(`${label}只能包含文本`)
    const trimmed = raw.trim()
    if (!trimmed) continue
    if (trimmed.length > 200) fail(`${label}单项不能超过 200 个字符`)
    items.push(trimmed)
  }
  return items
}

function normalizeSteps(
  raw: unknown,
  catalog: ReadonlyMap<string, PlanToolInfo>
): AgentPlanStep[] {
  if (!Array.isArray(raw)) fail('steps 必须是数组')
  if (raw.length === 0) fail('计划至少包含 1 个步骤')
  if (raw.length > MAX_PLAN_STEPS) fail(`计划步骤不能超过 ${MAX_PLAN_STEPS} 个`)

  const drafts: AgentPlanStep[] = []
  const ids = new Set<string>()

  raw.forEach((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) fail('步骤格式不正确')
    const input = item as Record<string, unknown>
    let id: string
    if (input.id === undefined || input.id === null || input.id === '') {
      id = `step-${index + 1}`
    } else {
      if (typeof input.id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,31}$/.test(input.id)) {
        fail(`第 ${index + 1} 步的 id 不合法`)
      }
      id = input.id
    }
    if (ids.has(id)) fail(`步骤 id 重复：${id}`)
    ids.add(id)

    const title = text(input.title, `第 ${index + 1} 步标题`, 1, MAX_STEP_TITLE)
    const description = text(input.description, `第 ${index + 1} 步说明`, 1, MAX_STEP_TEXT)
    const expectedOutcome = text(
      input.expectedOutcome,
      `第 ${index + 1} 步预期结果`,
      2,
      MAX_STEP_TEXT
    )
    if (GENERIC_OUTCOMES.has(expectedOutcome.toLowerCase())) {
      fail(`第 ${index + 1} 步预期结果过于笼统，必须可验证`)
    }

    let risk: AgentStepRisk
    if (input.risk === 'read' || input.risk === 'write' || input.risk === 'high') {
      risk = input.risk
    } else {
      fail(`第 ${index + 1} 步风险等级只能是 read/write/high`)
    }

    let approvalRequired: boolean
    if (input.approvalRequired === undefined || input.approvalRequired === null) {
      approvalRequired = risk !== 'read'
    } else if (typeof input.approvalRequired === 'boolean') {
      approvalRequired = input.approvalRequired
    } else {
      fail(`第 ${index + 1} 步 approvalRequired 必须是布尔值`)
    }
    if (risk !== 'read' && !approvalRequired) {
      fail(`第 ${index + 1} 步为写/高危步骤，必须要求审批`)
    }

    if (input.dependsOn !== undefined && input.dependsOn !== null && !Array.isArray(input.dependsOn)) {
      fail(`第 ${index + 1} 步 dependsOn 必须是数组`)
    }
    const dependsOn: string[] = []
    for (const dep of (input.dependsOn as unknown[] | undefined) ?? []) {
      if (typeof dep !== 'string' || !dep) fail(`第 ${index + 1} 步依赖项格式不正确`)
      if (dep === id) fail(`第 ${index + 1} 步不能依赖自身`)
      if (!dependsOn.includes(dep)) dependsOn.push(dep)
    }

    if (input.toolHints !== undefined && input.toolHints !== null && !Array.isArray(input.toolHints)) {
      fail(`第 ${index + 1} 步 toolHints 必须是数组`)
    }
    const hints: string[] = []
    for (const hint of (input.toolHints as unknown[] | undefined) ?? []) {
      if (typeof hint !== 'string' || !hint) fail(`第 ${index + 1} 步工具提示格式不正确`)
      if (!catalog.has(hint)) fail(`第 ${index + 1} 步引用了未注册工具：${hint}`)
      if (!hints.includes(hint)) hints.push(hint)
    }
    if (hints.length > MAX_TOOL_HINTS) fail(`第 ${index + 1} 步工具提示不能超过 ${MAX_TOOL_HINTS} 个`)

    let maxAttempts = 2
    if (input.maxAttempts !== undefined && input.maxAttempts !== null) {
      if (
        typeof input.maxAttempts !== 'number' ||
        !Number.isInteger(input.maxAttempts) ||
        input.maxAttempts < 1 ||
        input.maxAttempts > MAX_STEP_ATTEMPTS
      ) {
        fail(`第 ${index + 1} 步 maxAttempts 必须是 1-${MAX_STEP_ATTEMPTS} 的整数`)
      }
      maxAttempts = input.maxAttempts
    }

    drafts.push({
      id,
      index,
      title,
      description,
      status: 'pending',
      dependsOn,
      toolHints: hints,
      expectedOutcome,
      risk,
      approvalRequired,
      attempts: 0,
      maxAttempts,
      evidenceRefs: [],
      artifactRefs: []
    })
  })

  for (const step of drafts) {
    for (const dep of step.dependsOn) {
      if (!ids.has(dep)) fail(`步骤 ${step.id} 依赖了不存在的步骤：${dep}`)
    }
  }
  assertAcyclic(drafts)
  return drafts
}

function assertAcyclic(steps: readonly AgentPlanStep[]): void {
  const byId = new Map(steps.map((step) => [step.id, step]))
  const state = new Map<string, 0 | 1 | 2>()
  const visit = (id: string, path: string[]): void => {
    const current = state.get(id) ?? 0
    if (current === 2) return
    if (current === 1) fail(`步骤依赖存在环：${[...path, id].join(' → ')}`)
    state.set(id, 1)
    const step = byId.get(id)
    for (const dep of step?.dependsOn ?? []) visit(dep, [...path, id])
    state.set(id, 2)
  }
  for (const step of steps) visit(step.id, [])
}

function canonicalScope(scope?: AgentTaskScope): unknown {
  if (!scope) return null
  const targets = [...(scope.targets ?? [])]
    .map((target) => ({ id: target.id, updatedAt: target.updatedAt }))
    .sort((left, right) => left.id.localeCompare(right.id))
  const incident = scope.incident
  return {
    targets,
    incident: incident
      ? {
          connectionId: incident.connectionId,
          incidentId: incident.incidentId,
          version: incident.version,
          topologyId: incident.topologyId ?? null,
          topologyRevision: incident.topologyRevision ?? null
        }
      : null
  }
}

function canonicalSteps(steps: readonly AgentPlanStep[]): unknown {
  return steps.map((step) => ({
    id: step.id,
    index: step.index,
    title: step.title,
    description: step.description,
    dependsOn: [...step.dependsOn].sort(),
    toolHints: [...step.toolHints].sort(),
    expectedOutcome: step.expectedOutcome,
    risk: step.risk,
    approvalRequired: step.approvalRequired
  }))
}

/** 审批绑定的计划哈希：覆盖版本、结构与任务范围；状态/时间为运行期字段不参与。 */
export function computePlanHash(
  plan: Pick<AgentTaskPlan, 'taskId' | 'version' | 'steps'>,
  scope?: AgentTaskScope
): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        taskId: plan.taskId,
        version: plan.version,
        scope: canonicalScope(scope),
        steps: canonicalSteps(plan.steps)
      })
    )
    .digest('hex')
}

/** 校验模型或内部生成的计划；任何不合法都直接拒绝，不写入半成品计划。 */
export function validatePlan(
  input: PlanValidationInput,
  catalog: readonly PlanToolInfo[]
): AgentTaskPlan {
  if (!input || typeof input !== 'object') fail('计划格式不正确')
  if (typeof input.taskId !== 'string' || !input.taskId) fail('缺少任务编号')
  if (!Number.isInteger(input.version) || input.version < 1) fail('计划版本必须是正整数')
  const title = text(input.title, '计划标题', 1, 200)
  const goal = text(input.goal, '计划目标', 1, MAX_PLAN_TEXT)
  const toolMap = new Map(catalog.map((tool) => [tool.name, tool]))
  const steps = normalizeSteps(input.steps, toolMap)
  const assumptions = textList(input.assumptions, '假设条件')
  const constraints = textList(input.constraints, '约束条件')
  const reason =
    input.reason === undefined || input.reason === null ? undefined : text(input.reason, '变更原因', 1, 200)
  const now = input.now ?? Date.now()
  const plan: AgentTaskPlan = {
    id: input.id ?? randomUUID(),
    taskId: input.taskId,
    version: input.version,
    title,
    goal,
    mode: 'agent',
    assumptions,
    constraints,
    steps,
    planHash: '',
    ...(reason ? { reason } : {}),
    createdAt: now,
    updatedAt: now
  }
  plan.planHash = computePlanHash(plan, input.scope)
  return plan
}

/** 两版计划差异，用于版本事件与界面提示。 */
export function diffPlans(previous: AgentTaskPlan | null, next: AgentTaskPlan): AgentPlanDiff {
  if (!previous) return { added: next.steps.map((step) => step.id), removed: [], changed: [] }
  const before = new Map(previous.steps.map((step) => [step.id, step]))
  const nextIds = new Set(next.steps.map((step) => step.id))
  const added = next.steps.filter((step) => !before.has(step.id)).map((step) => step.id)
  const removed = previous.steps.filter((step) => !nextIds.has(step.id)).map((step) => step.id)
  const changed = next.steps
    .filter((step) => {
      const old = before.get(step.id)
      if (!old) return false
      return (
        old.title !== step.title ||
        old.description !== step.description ||
        old.expectedOutcome !== step.expectedOutcome ||
        old.risk !== step.risk ||
        old.approvalRequired !== step.approvalRequired ||
        JSON.stringify([...old.dependsOn].sort()) !== JSON.stringify([...step.dependsOn].sort()) ||
        JSON.stringify([...old.toolHints].sort()) !== JSON.stringify([...step.toolHints].sort())
      )
    })
    .map((step) => step.id)
  return { added, removed, changed }
}
