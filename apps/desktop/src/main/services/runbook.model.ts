import type {
  RunbookDefinition,
  RunbookInput,
  RunbookParameter,
  RunbookStep,
  RunbookToolId
} from '../../shared/api'
import { assertLogLines, assertPort, assertServiceAction, assertServiceUnit } from './service.model'

interface ToolSpec {
  kind: 'read' | 'write'
  allowed: Record<string, 'string' | 'number' | 'boolean'>
}

export const RUNBOOK_TOOL_SPECS: Record<RunbookToolId, ToolSpec> = {
  'service.status': {
    kind: 'read',
    allowed: { unit: 'string', backend: 'string', pattern: 'string', port: 'number' }
  },
  'service.logs': {
    kind: 'read',
    allowed: { unit: 'string', lines: 'number', file: 'string' }
  },
  'service.action': {
    kind: 'write',
    allowed: { unit: 'string', action: 'string' }
  },
  'ssh.metrics': { kind: 'read', allowed: {} },
  'docker.ps': { kind: 'read', allowed: {} }
}

const PARAM_NAME = /^[A-Za-z][A-Za-z0-9_]{0,31}$/
const TOOL_IDS = Object.keys(RUNBOOK_TOOL_SPECS) as RunbookToolId[]

function assertText(value: unknown, label: string, max = 200): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${label}不能为空`)
  if (value.length > max) throw new Error(`${label}过长`)
  return value.trim()
}

export function isRunbookTool(value: unknown): value is RunbookToolId {
  return typeof value === 'string' && TOOL_IDS.includes(value as RunbookToolId)
}

export function validateRunbookInput(input: RunbookInput): RunbookInput {
  if (!input || typeof input !== 'object') throw new Error('手册参数无效')
  const name = assertText(input.name, '手册名称', 80)
  const description = typeof input.description === 'string' ? input.description.slice(0, 500) : ''
  if (!Array.isArray(input.parameters)) throw new Error('参数定义必须是数组')
  if (!Array.isArray(input.steps) || input.steps.length === 0) throw new Error('至少需要一个步骤')

  if (input.parameters.length > 32 || input.steps.length + (input.verification?.length ?? 0) + (input.recovery?.length ?? 0) > 50) {
    throw new Error('最多允许 32 个参数、50 个步骤')
  }
  const parameters = input.parameters.map(validateParameter)
  const names = new Set<string>()
  for (const param of parameters) {
    if (names.has(param.name)) throw new Error(`参数名重复：${param.name}`)
    names.add(param.name)
  }

  const stepIds = new Set<string>()
  const steps = input.steps.map((step) => validateStep(step, stepIds))
  const verification = (input.verification ?? []).map((step) => validateStep(step, stepIds))
  const recovery = (input.recovery ?? []).map((step) => validateStep(step, stepIds))

  return {
    ...(input.id ? { id: assertText(input.id, '手册 ID', 80) } : {}),
    name,
    description,
    parameters,
    steps,
    ...(verification.length > 0 ? { verification } : {}),
    ...(recovery.length > 0 ? { recovery } : {})
  }
}

function validateParameter(value: RunbookParameter): RunbookParameter {
  if (!value || typeof value !== 'object') throw new Error('参数定义无效')
  if (!PARAM_NAME.test(value.name)) throw new Error(`参数名无效：${value.name}`)
  const label = assertText(value.label, '参数标签', 80)
  if (value.type !== 'string' && value.type !== 'number' && value.type !== 'boolean') {
    throw new Error(`参数类型无效：${value.name}`)
  }
  if (value.default !== undefined && typeof value.default !== value.type) {
    throw new Error(`参数默认值类型不匹配：${value.name}`)
  }
  return {
    name: value.name,
    label,
    type: value.type,
    required: Boolean(value.required),
    ...(value.default !== undefined ? { default: value.default } : {}),
    ...(value.description ? { description: String(value.description).slice(0, 200) } : {})
  }
}

function validateStep(value: RunbookStep, ids: Set<string>): RunbookStep {
  if (!value || typeof value !== 'object') throw new Error('步骤定义无效')
  const id = assertText(value.id, '步骤 ID', 80)
  if (ids.has(id)) throw new Error(`步骤 ID 重复：${id}`)
  ids.add(id)
  if (!isRunbookTool(value.tool)) throw new Error(`未注册的工具：${String(value.tool)}`)
  const title = assertText(value.title, '步骤标题', 120)
  if (!value.params || typeof value.params !== 'object' || Array.isArray(value.params)) {
    throw new Error(`步骤参数无效：${id}`)
  }

  const spec = RUNBOOK_TOOL_SPECS[value.tool]
  for (const [key, raw] of Object.entries(value.params)) {
    if (!Object.hasOwn(spec.allowed, key)) throw new Error(`工具 ${value.tool} 不支持参数：${key}`)
    if (raw === null || raw === undefined) continue
    if (typeof raw === 'string' && raw.includes('{{')) continue
    if (typeof raw !== spec.allowed[key]) {
      throw new Error(`参数 ${key} 类型应为 ${spec.allowed[key]}`)
    }
  }
  if (value.timeoutMs !== undefined) {
    if (!Number.isInteger(value.timeoutMs) || value.timeoutMs < 1000 || value.timeoutMs > 120_000) {
      throw new Error('步骤超时需在 1–120 秒之间')
    }
  }
  return {
    id,
    title,
    tool: value.tool,
    params: value.params,
    ...(value.timeoutMs ? { timeoutMs: value.timeoutMs } : {})
  }
}

export function resolveStepValues(
  values: Record<string, unknown>,
  parameters: RunbookParameter[]
): Record<string, string | number | boolean> {
  const result: Record<string, string | number | boolean> = {}
  for (const parameter of parameters) {
    const raw = values[parameter.name] ?? parameter.default
    if (raw === undefined || raw === '') {
      if (parameter.required) throw new Error(`缺少参数：${parameter.label}`)
      continue
    }
    if (parameter.type === 'number') {
      const number = Number(raw)
      if (!Number.isFinite(number)) throw new Error(`参数 ${parameter.label} 应为数字`)
      result[parameter.name] = number
    } else if (parameter.type === 'boolean') {
      result[parameter.name] = raw === true || raw === 'true' || raw === 1 || raw === '1'
    } else {
      result[parameter.name] = String(raw)
    }
  }
  return result
}

export function resolveTemplate(value: unknown, values: Record<string, unknown>): unknown {
  if (typeof value !== 'string') return value
  const full = value.match(/^\{\{([A-Za-z][A-Za-z0-9_]*)\}\}$/)
  if (full) {
    const resolved = values[full[1]]
    if (resolved === undefined || resolved === '') throw new Error(`参数未提供：${full[1]}`)
    return resolved
  }
  return value.replace(/\{\{([A-Za-z][A-Za-z0-9_]*)\}\}/g, (_match, name: string) => {
    const resolved = values[name]
    if (resolved === undefined || resolved === '') throw new Error(`参数未提供：${name}`)
    return String(resolved)
  })
}

export function resolveStepParams(
  step: RunbookStep,
  values: Record<string, unknown>
): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  for (const [key, raw] of Object.entries(step.params)) {
    result[key] = resolveTemplate(raw, values)
  }
  return result
}

/** 运行时在参数解析后做工具级校验，模板值也绕不过白名单。 */
export function validateResolvedStepParams(
  tool: RunbookToolId,
  params: Record<string, unknown>
): Record<string, unknown> {
  const spec = RUNBOOK_TOOL_SPECS[tool]
  for (const key of Object.keys(params)) {
    if (!Object.hasOwn(spec.allowed, key)) throw new Error(`工具 ${tool} 不支持参数：${key}`)
  }
  if (tool === 'service.status' || tool === 'service.logs' || tool === 'service.action') {
    params.unit = assertServiceUnit(params.unit)
  }
  if (tool === 'service.logs' && params.lines !== undefined) {
    params.lines = assertLogLines(params.lines)
  }
  if (tool === 'service.status' && params.port !== undefined) {
    params.port = assertPort(params.port)
  }
  if (tool === 'service.action') {
    params.action = assertServiceAction(params.action)
  }
  return params
}

const BUILTIN_TIME = '2026-12-11T00:00:00.000Z'

export const BUILTIN_RUNBOOKS: RunbookDefinition[] = [
  {
    id: 'builtin-service-health',
    name: '服务健康检查',
    version: 1,
    description: '读取 systemd 服务状态与最近 100 行 journal，用于日常巡检与故障初筛。',
    parameters: [
      { name: 'unit', label: '服务单元', type: 'string', required: true, default: 'sshd.service' }
    ],
    steps: [
      {
        id: 'status',
        title: '查询服务状态',
        tool: 'service.status',
        params: { unit: '{{unit}}' }
      },
      {
        id: 'logs',
        title: '读取最近日志',
        tool: 'service.logs',
        params: { unit: '{{unit}}', lines: 100 }
      }
    ],
    builtin: true,
    createdAt: BUILTIN_TIME,
    updatedAt: BUILTIN_TIME
  },
  {
    id: 'builtin-host-resources',
    name: '主机资源巡检',
    version: 1,
    description: '读取负载、CPU、内存、磁盘与网络累计指标，快速判断主机资源压力。',
    parameters: [],
    steps: [{ id: 'metrics', title: '读取主机指标', tool: 'ssh.metrics', params: {} }],
    builtin: true,
    createdAt: BUILTIN_TIME,
    updatedAt: BUILTIN_TIME
  },
  {
    id: 'builtin-container-health',
    name: '容器健康巡检',
    version: 1,
    description: '读取 Docker 容器列表、健康状态与 Compose 项目，识别未运行或不健康容器。',
    parameters: [],
    steps: [{ id: 'containers', title: '读取容器列表', tool: 'docker.ps', params: {} }],
    builtin: true,
    createdAt: BUILTIN_TIME,
    updatedAt: BUILTIN_TIME
  }
]
