import { containerFacts } from '../domain/container-facts'
import { createHash } from 'node:crypto'
import type {
  DeployEnvVar,
  DeployHealthInput,
  DeployStep,
  DeployStepStatus,
  DockerHealthState
} from '../../shared/api'
import { assertProjectName } from '../connectors/docker.connector'

export const DEPLOY_MAX_COMPOSE_BYTES = 256 * 1024
export const DEPLOY_PREVIEW_TTL_MS = 60_000
export const DEPLOY_DEFAULT_TIMEOUT_MS = 300_000
export const DEPLOY_MIN_TIMEOUT_MS = 30_000
export const DEPLOY_MAX_TIMEOUT_MS = 900_000

export const DEPLOY_HEALTH_DEFAULT_WINDOW_MS = 60_000
export const DEPLOY_HEALTH_MIN_WINDOW_MS = 10_000
export const DEPLOY_HEALTH_MAX_WINDOW_MS = 600_000
export const DEPLOY_HEALTH_DEFAULT_INTERVAL_MS = 3_000
export const DEPLOY_HEALTH_MIN_INTERVAL_MS = 1_000
export const DEPLOY_HEALTH_MAX_INTERVAL_MS = 30_000

const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/
const MAX_ENV_VARS = 100
const MAX_ENV_VALUE_BYTES = 8 * 1024

const CONNECTION_ID = /^[a-zA-Z0-9-]{8,64}$/
const PREVIEW_ID = /^[a-zA-Z0-9-]{8,64}$/

export interface ComposeValidationResult {
  services: string[]
  images: string[]
  ports: string[]
  warnings: string[]
}

function assertEnvValue(key: string, value: unknown): string {
  if (typeof value !== 'string') throw new Error(`环境变量 ${key} 的值必须是字符串`)
  if (/[\u0000\r\n]/.test(value)) {
    throw new Error(`环境变量 ${key} 的值不能包含换行或控制字符`)
  }
  if (Buffer.byteLength(value, 'utf8') > MAX_ENV_VALUE_BYTES) {
    throw new Error(`环境变量 ${key} 的值过长`)
  }
  return value
}

export function assertDeployEnv(env: unknown): DeployEnvVar[] {
  if (!Array.isArray(env)) throw new Error('环境变量必须是数组')
  if (env.length > MAX_ENV_VARS) throw new Error(`环境变量不能超过 ${MAX_ENV_VARS} 个`)

  const seen = new Set<string>()
  return env.map((item, index) => {
    if (!item || typeof item !== 'object') {
      throw new Error(`第 ${index + 1} 个环境变量格式无效`)
    }
    const record = item as { key?: unknown; value?: unknown }
    const key = typeof record.key === 'string' ? record.key.trim() : ''
    if (!ENV_KEY.test(key)) {
      throw new Error(`环境变量键名不合法：${key || `第 ${index + 1} 个`}`)
    }
    if (seen.has(key)) throw new Error(`环境变量键名重复：${key}`)
    seen.add(key)
    return { key, value: assertEnvValue(key, record.value) }
  })
}

/** .env 使用双引号包裹并转义，避免空格、# 与 $ 改变取值。 */
function quoteEnvValue(value: string): string {
  const escaped = value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\$/g, '\\$')
  return `"${escaped}"`
}

export function renderEnvFile(env: DeployEnvVar[]): string {
  if (env.length === 0) return ''
  return `${env.map((item) => `${item.key}=${quoteEnvValue(item.value)}`).join('\n')}\n`
}

export function assertComposeContent(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error('Compose 内容不能为空')
  if (Buffer.byteLength(value, 'utf8') > DEPLOY_MAX_COMPOSE_BYTES) {
    throw new Error('Compose 内容不能超过 256 KB')
  }
  if (value.includes('\u0000')) throw new Error('Compose 内容包含非法字符')
  return value
}

export function assertDeployTimeout(value: unknown): number {
  if (value === undefined || value === null) return DEPLOY_DEFAULT_TIMEOUT_MS
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new Error('部署超时必须是整数毫秒')
  }
  if (value < DEPLOY_MIN_TIMEOUT_MS || value > DEPLOY_MAX_TIMEOUT_MS) {
    throw new Error('部署超时需在 30 秒到 15 分钟之间')
  }
  return value
}

export function assertDeployHealth(value: unknown): DeployHealthInput {
  if (!value || typeof value !== 'object') throw new Error('健康检查配置无效')
  const input = value as Partial<DeployHealthInput>
  if (input.type !== 'compose' && input.type !== 'http') {
    throw new Error('健康检查类型无效')
  }

  let url: string | undefined
  if (input.type === 'http') {
    url = typeof input.url === 'string' ? input.url.trim() : ''
    if (!url) throw new Error('HTTP 健康检查必须填写 URL')
    if (url.length > 2048) throw new Error('健康检查 URL 过长')
    if (/[\u0000\r\n]/.test(url)) throw new Error('健康检查 URL 包含非法字符')
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      throw new Error('健康检查 URL 格式无效')
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('健康检查 URL 只支持 http / https')
    }
  }

  const windowMs =
    input.windowMs === undefined ? DEPLOY_HEALTH_DEFAULT_WINDOW_MS : input.windowMs
  const intervalMs =
    input.intervalMs === undefined ? DEPLOY_HEALTH_DEFAULT_INTERVAL_MS : input.intervalMs

  if (!Number.isInteger(windowMs) || windowMs < DEPLOY_HEALTH_MIN_WINDOW_MS || windowMs > DEPLOY_HEALTH_MAX_WINDOW_MS) {
    throw new Error('健康检查观察窗口需在 10 秒到 10 分钟之间')
  }
  if (
    !Number.isInteger(intervalMs) ||
    intervalMs < DEPLOY_HEALTH_MIN_INTERVAL_MS ||
    intervalMs > DEPLOY_HEALTH_MAX_INTERVAL_MS
  ) {
    throw new Error('健康检查间隔需在 1 到 30 秒之间')
  }
  if (intervalMs > windowMs) throw new Error('健康检查间隔不能大于观察窗口')

  return { type: input.type, ...(url ? { url } : {}), windowMs, intervalMs }
}

/** 哈希覆盖 Compose、环境变量键值、健康检查、超时与连接；环境变量按 key 排序保证稳定。 */
export function deployContentHash(input: {
  targetRevision: string
  connectionId: string
  project: string
  composeContent: string
  env: DeployEnvVar[]
  health: DeployHealthInput
  timeoutMs: number
}): string {
  const env = [...input.env].sort((a, b) => a.key.localeCompare(b.key))
  return createHash('sha256')
    .update(
      JSON.stringify({
        connectionId: input.connectionId,
        targetRevision: input.targetRevision,
        project: input.project,
        composeContent: input.composeContent,
        env,
        health: input.health,
        timeoutMs: input.timeoutMs
      })
    )
    .digest('hex')
}

interface ComposeServiceConfig {
  image?: unknown
  ports?: unknown
  privileged?: unknown
  network_mode?: unknown
  pid?: unknown
  cap_add?: unknown
  volumes?: unknown
}

function portText(port: unknown): string | null {
  if (typeof port === 'string') return port
  if (!port || typeof port !== 'object') return null
  const record = port as { published?: unknown; target?: unknown; protocol?: unknown }
  const published =
    typeof record.published === 'string' || typeof record.published === 'number'
      ? String(record.published)
      : ''
  const target =
    typeof record.target === 'string' || typeof record.target === 'number'
      ? String(record.target)
      : ''
  if (!published && !target) return null
  const protocol = typeof record.protocol === 'string' ? record.protocol : ''
  return `${published || '?'}:${target || '?'}${protocol ? `/${protocol}` : ''}`
}

/** 从 Compose 预览端口字符串中提取宿主机端口；`?:80/tcp` 表示随机端口，不参与冲突判断。 */
export function requestedHostPorts(ports: string[]): string[] {
  const result = new Set<string>()
  for (const item of ports) {
    const head = (item.split('->')[0] ?? '').split('/')[0] ?? ''
    const parts = head.split(':')
    // `host:published:target` 取 published；`published:target` 取第一段
    const candidate = parts.length >= 3 ? (parts[parts.length - 2] ?? '') : (parts[0] ?? '')
    if (/^\d+$/.test(candidate)) result.add(candidate)
  }
  return [...result]
}

/** 从 `docker ps` 的端口文本中提取已占用的宿主机端口。 */
export function usedHostPorts(texts: string[]): string[] {
  const result = new Set<string>()
  for (const text of texts) {
    for (const segment of text.split(',')) {
      const left = (segment.split('->')[0] ?? '').trim()
      const match = left.match(/(\d+)$/)
      if (match) result.add(match[1])
    }
  }
  return [...result]
}

export function findPortConflicts(requested: string[], used: string[]): string[] {
  const usedSet = new Set(used)
  return requested.filter((port) => usedSet.has(port))
}

/** 解析 `df -kP` 最后一行的可用块数（KB）。 */
export function parseDfAvailableKb(stdout: string): number | null {
  const line = stdout.trim().split('\n').filter(Boolean).pop()
  if (!line) return null
  const columns = line.trim().split(/\s+/)
  if (columns.length < 4) return null
  const available = Number(columns[3])
  return Number.isFinite(available) ? available : null
}

/** 解析 `compose config --format json` 的规范化结果，提取预览信息与风险提示。 */
export function parseComposeConfig(raw: string): ComposeValidationResult {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('无法解析 Compose 配置输出，请确认 Compose v2 可用')
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('无法解析 Compose 配置输出，请确认 Compose v2 可用')
  }

  const services = (parsed as { services?: unknown }).services
  if (!services || typeof services !== 'object' || Array.isArray(services)) {
    throw new Error('Compose 未定义任何服务')
  }
  const entries = Object.entries(services as Record<string, unknown>)
  if (entries.length === 0) throw new Error('Compose 未定义任何服务')

  const images = new Set<string>()
  const ports = new Set<string>()
  const warnings = new Set<string>()

  for (const [name, rawService] of entries) {
    if (!rawService || typeof rawService !== 'object') continue
    const service = rawService as ComposeServiceConfig

    if (typeof service.image === 'string' && service.image.trim()) {
      images.add(service.image.trim())
    }
    if (Array.isArray(service.ports)) {
      for (const port of service.ports) {
        const text = portText(port)
        if (text) ports.add(text)
      }
    }

    if (service.privileged === true) warnings.add(`服务 ${name} 使用 privileged`)
    if (service.network_mode === 'host') warnings.add(`服务 ${name} 使用 host 网络`)
    if (service.pid === 'host') warnings.add(`服务 ${name} 使用 host PID`)
    if (Array.isArray(service.cap_add) && service.cap_add.length > 0) {
      warnings.add(`服务 ${name} 添加了额外 capability`)
    }
    if (Array.isArray(service.volumes)) {
      const mountsSocket = service.volumes.some((volume) => {
        const text =
          typeof volume === 'string'
            ? volume
            : volume && typeof volume === 'object'
              ? JSON.stringify(volume)
              : ''
        return text.includes('/var/run/docker.sock')
      })
      if (mountsSocket) warnings.add(`服务 ${name} 挂载了 Docker socket`)
    }
  }

  return { services: entries.map(([name]) => name), images: [...images], ports: [...ports], warnings: [...warnings] }
}

export function buildDeploySteps(): DeployStep[] {
  return [
    { id: 'precheck', label: '预检', status: 'pending', startedAt: null, finishedAt: null, detail: '' },
    { id: 'upload', label: '上传配置', status: 'pending', startedAt: null, finishedAt: null, detail: '' },
    { id: 'deploy', label: '部署', status: 'pending', startedAt: null, finishedAt: null, detail: '' },
    { id: 'health', label: '健康检查', status: 'pending', startedAt: null, finishedAt: null, detail: '' },
    { id: 'result', label: '结果', status: 'pending', startedAt: null, finishedAt: null, detail: '' }
  ]
}

export function updateDeployStep(
  steps: DeployStep[],
  id: string,
  status: DeployStepStatus,
  at: string,
  detail?: string
): DeployStep[] {
  return steps.map((step) => {
    if (step.id !== id) return step
    return {
      ...step,
      status,
      detail: detail ?? step.detail,
      startedAt: status === 'running' && !step.startedAt ? at : step.startedAt,
      finishedAt: status === 'running' || status === 'pending' ? step.finishedAt : at
    }
  })
}

export function skipPendingSteps(
  steps: DeployStep[],
  at: string,
  detail = '前序步骤失败，已跳过'
): DeployStep[] {
  return steps.map((step) =>
    step.status === 'pending' ? { ...step, status: 'skipped', detail, finishedAt: at } : step
  )
}

function assertDeploySegments(connectionId: string, project: string): {
  connectionId: string
  project: string
} {
  if (!CONNECTION_ID.test(connectionId)) throw new Error('连接 ID 非法')
  return { connectionId, project: assertProjectName(project) }
}

export function deployRelativeDir(
  connectionId: string,
  project: string,
  version: number
): string {
  const segment = assertDeploySegments(connectionId, project)
  if (!Number.isInteger(version) || version < 1 || version > 99_999) {
    throw new Error('部署版本号非法')
  }
  return `.opswharf/deploy/${segment.connectionId}/${segment.project}/v${version}`
}

/** 预览文件放在独立临时目录，避免与正式版本目录混用。 */
export function deployPreviewRelativeDir(
  connectionId: string,
  project: string,
  previewId: string
): string {
  const segment = assertDeploySegments(connectionId, project)
  if (!PREVIEW_ID.test(previewId)) throw new Error('预览标识非法')
  return `.opswharf/deploy/${segment.connectionId}/${segment.project}/.preview-${previewId}`
}

/**
 * realpath 之后必须与预期路径完全一致；这样可以拦截 `.opswharf`
 * 或项目目录被预置为符号链接、把文件写到受管目录之外的情况。
 */
export function assertResolvedDeployPath(home: string, relative: string, resolved: string): void {
  if (!home.startsWith('/')) throw new Error('远程 home 路径非法')
  const root = home.replace(/\/+$/, '')
  const expected = `${root}/${relative}`
  if (resolved !== expected) {
    throw new Error('远程部署目录解析异常（可能包含符号链接），已拒绝写入')
  }
}

export function nextDeployVersion(existing: readonly number[]): number {
  let max = 0
  for (const value of existing) {
    if (Number.isInteger(value) && value > max) max = value
  }
  return max + 1
}

/* -------------------------------- 健康检查 -------------------------------- */

export interface ComposeHealthService {
  service: string
  state: string
  health: DockerHealthState
  exitCode: number | null
}

export interface HealthEvaluation {
  ok: boolean
  detail: string
}

/**
 * running 或 exited(0) 视为正常；starting 继续轮询；unhealthy 与其他退出码判定失败。
 * 没有容器（例如项目刚被清理）同样视为未通过。
 */
export function evaluateComposeHealth(services: ComposeHealthService[]): HealthEvaluation {
  if (services.length === 0) return { ok: false, detail: '未发现 Compose 服务容器' }

  const starting: string[] = []
  for (const service of services) {
    if (service.health === 'unhealthy') {
      return { ok: false, detail: `服务 ${service.service} 健康状态为 unhealthy` }
    }
    if (service.health === 'starting') {
      starting.push(`${service.service} 健康检查启动中`)
      continue
    }
    const facts = containerFacts(service)
    if (facts.running || facts.completed) continue

    const exit = service.exitCode === null ? '' : `（退出码 ${service.exitCode}）`
    return {
      ok: false,
      detail: `服务 ${service.service} 状态为 ${service.state || '未知'}${exit}`
    }
  }

  if (starting.length > 0) return { ok: false, detail: starting.join('；') }
  return { ok: true, detail: `${services.length} 个服务容器状态正常` }
}

export function evaluateHttpHealth(statusCode: number | null): HealthEvaluation {
  if (statusCode === null) return { ok: false, detail: 'HTTP 探针无响应' }
  return {
    ok: statusCode >= 200 && statusCode < 400,
    detail: `HTTP ${statusCode}`
  }
}

/** Agent 部署面向常驻服务，不将已退出的一次性容器视作持续运行。 */
export function evaluateAgentServices(services: ComposeHealthService[], expected: string[]): HealthEvaluation {
  if (!expected.length || expected.some(name => !services.some(row => row.service === name))) {
    return { ok: false, detail: '未获取全部预期服务的容器状态' }
  }
  const health = evaluateComposeHealth(services)
  if (health.ok && services.some(row => row.state !== 'running')) {
    return { ok: false, detail: '存在未持续运行的服务容器' }
  }
  return health
}

export interface HealthPollOptions {
  windowMs: number
  intervalMs: number
}

export interface HealthPollDeps {
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  shouldStop?: () => boolean
}

export interface HealthPollResult {
  passed: boolean
  detail: string
  attempts: number
  cancelled: boolean
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * 在观察窗口内按间隔轮询，窗口结束仍未通过即失败。
 * 依赖可注入，单测无需等待真实时间。
 */
export async function pollHealth(
  probe: () => Promise<HealthEvaluation>,
  options: HealthPollOptions,
  deps: HealthPollDeps = {}
): Promise<HealthPollResult> {
  const now = deps.now ?? Date.now
  const sleep = deps.sleep ?? defaultSleep
  const deadline = now() + options.windowMs
  let attempts = 0
  let detail = '健康检查未通过'

  for (;;) {
    if (deps.shouldStop?.()) {
      return { passed: false, detail: '部署已取消', attempts, cancelled: true }
    }

    attempts += 1
    try {
      const result = await probe()
      detail = result.detail
      if (result.ok) return { passed: true, detail, attempts, cancelled: false }
    } catch (error) {
      detail = error instanceof Error ? error.message : String(error)
    }

    if (deps.shouldStop?.()) {
      return { passed: false, detail: '部署已取消', attempts, cancelled: true }
    }
    const remaining = deadline - now()
    if (remaining <= 0) return { passed: false, detail, attempts, cancelled: false }
    await sleep(Math.min(options.intervalMs, remaining))
  }
}
