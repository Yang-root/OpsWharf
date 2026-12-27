import type { Client } from 'ssh2'
import type {
  DockerComposeProject,
  DockerComposeService,
  DockerContainerAction,
  DockerContainerInfo,
  DockerHealthState,
  DockerLogsResult,
  DockerOverview
} from '../../shared/api'
import { posixQuote, startSshScript, type SshScriptHandle } from './ssh.connector'

/** 只读命令统一 8 秒超时；与 044 执行通道共用同一输出上限。 */
export const DOCKER_READ_TIMEOUT_MS = 8_000

/** 与 ssh.connector 的脚本输出上限保持一致，避免两处截断阈值漂移。 */
export const DOCKER_OUTPUT_LIMIT = 256 * 1024

export const DEFAULT_LOG_TAIL = 500
export const MAX_LOG_TAIL = 2_000

/** start/stop/restart 的等待时间：stop 默认包含 10 秒优雅停止期。 */
export const DOCKER_ACTION_TIMEOUT_MS = 30_000

/** 容器 ID 只允许 Docker 自身允许的字符，拒绝路径分隔符与 shell 元字符。 */
const CONTAINER_ID = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/

/** Compose 项目名规则与 spec 一致：小写字母/数字开头，最长 63 个字符。 */
const PROJECT_NAME = /^[a-z0-9][a-z0-9_-]{0,62}$/

const CONTAINER_STATES = new Set([
  'running',
  'exited',
  'paused',
  'restarting',
  'created',
  'dead'
])

export function assertContainerId(value: string): string {
  const text = (value ?? '').trim()
  if (!text) throw new Error('容器 ID 不能为空')
  if (!CONTAINER_ID.test(text)) {
    throw new Error('容器 ID 含非法字符（仅允许字母、数字、下划线、点和短横线）')
  }
  return text
}

export function assertProjectName(value: string): string {
  const text = (value ?? '').trim()
  if (!text) throw new Error('项目名不能为空')
  if (!PROJECT_NAME.test(text)) {
    throw new Error('项目名只能包含小写字母、数字、下划线和短横线，且需以小写字母或数字开头（最长 63 个字符）')
  }
  return text
}

export function normalizeLogTail(tail?: number): number {
  if (tail === undefined) return DEFAULT_LOG_TAIL
  if (!Number.isInteger(tail)) throw new Error('日志行数必须是整数')
  if (tail < 1 || tail > MAX_LOG_TAIL) {
    throw new Error(`日志行数需在 1-${MAX_LOG_TAIL} 之间`)
  }
  return tail
}

/* ------------------------------ 固定命令构造 ------------------------------ */

/** 命令骨架固定，模板字符串是常量，不拼接任何用户输入。 */
export function buildDockerVersionCommand(): string {
  return "docker version --format '{{json .Server.Version}}'"
}

export function buildDockerPsCommand(format?: 'compose-labels'): string {
  // Labels 的逗号拼接文本可能混入标签值里的逗号，拓扑取证只读两个独立标签。
  if (format === 'compose-labels') {
    return `docker ps -a --no-trunc --format '{"ID":{{json .ID}},"State":{{json .State}},"Status":{{json .Status}},"Project":{{json (.Label "com.docker.compose.project")}},"Service":{{json (.Label "com.docker.compose.service")}}}'`
  }
  return "docker ps -a --no-trunc --format '{{json .}}'"
}

/**
 * 容器输出既有 stdout 也有 stderr（容器自身写 stderr 的日志同样重要），
 * 因此固定追加 2>&1 合并后再截断。
 */
export function buildDockerLogsCommand(containerId: string, tail?: number): string {
  const id = assertContainerId(containerId)
  const lines = normalizeLogTail(tail)
  return `docker logs --tail ${lines} --timestamps ${posixQuote(id)} 2>&1`
}

/** 只取恢复判定需要的字段：重启次数、退出码与挂载（用于有状态启发式）。 */
export function buildDockerInspectCommand(containerId: string): string {
  return `docker inspect --format '{{json .}}' ${posixQuote(assertContainerId(containerId))} 2>&1`
}

export interface DockerContainerInspect {
  restartCount: number | null
  exitCode: number | null
  mounts: string[]
  /** 配置层是否存在 healthcheck；容器退出后 Status 文本不再包含健康信息 */
  hasHealthcheck: boolean
}

/** 解析 docker inspect；字段缺失按 null 处理，不猜测。 */
export function parseDockerInspect(raw: string): DockerContainerInspect {
  let value: unknown
  try {
    value = JSON.parse(raw.trim())
  } catch {
    throw new Error('Docker inspect 输出不是合法 JSON')
  }
  if (!value || typeof value !== 'object') throw new Error('Docker inspect 输出格式无效')
  const record = value as {
    RestartCount?: unknown
    State?: { ExitCode?: unknown; Health?: unknown }
    Mounts?: Array<{ Type?: unknown; Name?: unknown; Source?: unknown; Destination?: unknown }>
  }

  const restartCount = Number.isInteger(record.RestartCount) ? (record.RestartCount as number) : null
  const exitCode = Number.isInteger(record.State?.ExitCode)
    ? (record.State?.ExitCode as number)
    : null
  const mounts = Array.isArray(record.Mounts)
    ? record.Mounts.map((mount) => {
        const type = typeof mount.Type === 'string' ? mount.Type : 'mount'
        const name = typeof mount.Name === 'string' && mount.Name ? `:${mount.Name}` : ''
        const source = typeof mount.Source === 'string' ? mount.Source : ''
        const destination = typeof mount.Destination === 'string' ? mount.Destination : ''
        return `${type}${name}:${source} -> ${destination}`
      })
    : []

  return {
    restartCount,
    exitCode,
    mounts,
    hasHealthcheck: record.State?.Health !== undefined && record.State?.Health !== null
  }
}

export function buildComposeLsCommand(): string {
  return 'docker compose ls --all --format json'
}

const localSocket = 'env -u DOCKER_CONTEXT DOCKER_HOST=unix:///var/run/docker.sock '

export function buildComposePsCommand(project: string, local = false): string {
  return `${local ? localSocket : ''}docker compose -p ${posixQuote(assertProjectName(project))} ps${local ? ' --all' : ''} --format json`
}

export function isDockerContainerAction(value: unknown): value is DockerContainerAction {
  return value === 'start' || value === 'stop' || value === 'restart'
}

/** 只允许 start / stop / restart；动作名来自白名单，不拼接任意子命令。 */
export function buildDockerActionCommand(
  containerId: string,
  action: DockerContainerAction
): string {
  if (!isDockerContainerAction(action)) {
    throw new Error('不支持的容器操作，只允许 start / stop / restart')
  }
  return `docker ${action} ${posixQuote(assertContainerId(containerId))}`
}

export interface ComposeCommandPaths {
  localSocket?: boolean
  pullMissing?: boolean
  project: string
  /** 远程项目目录，作为 --project-directory */
  dir: string
  /** 远程 compose.yaml 绝对路径 */
  file: string
  /** 远程 .env 绝对路径 */
  envFile: string
}

export const COMPOSE_CONFIG_TIMEOUT_MS = 15_000

function assertAbsoluteRemotePath(path: string, label: string): string {
  if (typeof path !== 'string' || !path.startsWith('/')) {
    throw new Error(`${label}必须是绝对路径`)
  }
  if (/[\u0000-\u001f]/.test(path)) throw new Error(`${label}包含控制字符`)
  return path
}

/** Compose 命令骨架固定；项目名与所有路径逐项转义。 */
function composeBase(options: ComposeCommandPaths): string {
  const project = assertProjectName(options.project)
  const dir = assertAbsoluteRemotePath(options.dir, '部署目录')
  const file = assertAbsoluteRemotePath(options.file, 'Compose 文件路径')
  const envFile = assertAbsoluteRemotePath(options.envFile, '环境变量文件路径')
  return `${options.localSocket ? localSocket : ''}docker compose -p ${posixQuote(project)} --project-directory ${posixQuote(dir)} -f ${posixQuote(file)} --env-file ${posixQuote(envFile)}`
}

export function buildComposeConfigCommand(options: ComposeCommandPaths): string {
  return `${composeBase(options)} config --format json`
}

export function buildComposeUpCommand(options: ComposeCommandPaths): string {
  return `${composeBase(options)} up -d --no-build --remove-orphans${options.pullMissing ? ' --pull missing' : ''}`
}

/** 预检只解析规范化 JSON；超时或非零退出都直接拒绝部署。 */
export async function runComposeConfig(
  client: Client,
  options: ComposeCommandPaths,
  timeoutMs = COMPOSE_CONFIG_TIMEOUT_MS
): Promise<string> {
  const result = await execDockerCommand(
    client,
    buildComposeConfigCommand(options),
    timeoutMs
  )
  if (result.timedOut) {
    throw new Error(`Compose 配置校验超时（${timeoutMs / 1000} 秒）`)
  }
  if (result.truncated) {
    throw new Error(`Compose 配置输出超过 ${DOCKER_OUTPUT_LIMIT / 1024} KB，已中止校验`)
  }
  if (result.exitCode !== 0) {
    const raw = `${result.stderr}\n${result.stdout}`.trim()
    throw new Error(toFriendlyDockerMessage(raw || 'Compose 配置校验失败'))
  }
  return result.stdout
}

/** 部署命令需要实时输出与取消，直接把执行句柄交给调用方。 */
export function startComposeUp(
  client: Client,
  options: ComposeCommandPaths,
  timeoutMs: number,
  onOutput?: (stream: 'stdout' | 'stderr', chunk: string) => void
): SshScriptHandle {
  return startSshScript(client, {
    command: buildComposeUpCommand(options),
    timeoutMs,
    ...(onOutput ? { onOutput } : {})
  })
}

/* -------------------------------- 错误映射 -------------------------------- */

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  if (
    typeof error === 'object' &&
    error !== null &&
    typeof (error as { message?: unknown }).message === 'string'
  ) {
    return (error as { message: string }).message
  }
  return String(error)
}

/**
 * Docker CLI 的失败大多来自 daemon / 权限 / 版本，直接暴露英文原文对用户没有帮助，
 * 这里统一收敛成可操作的中文提示；无法识别时保留原文并去掉 Error: 前缀。
 */
export function toFriendlyDockerMessage(error: unknown): string {
  const message = messageOf(error)

  if (/permission denied/i.test(message) && /docker/i.test(message)) {
    return '当前用户没有 Docker 权限：请将用户加入 docker 组，或使用有权限的账号'
  }
  if (
    /cannot connect to the docker daemon|is the docker daemon running|daemon is not running/i.test(
      message
    )
  ) {
    return '无法连接 Docker daemon：请确认 Docker 已启动且当前用户有访问权限'
  }
  if (
    /['"]compose['"].*is not a docker command|unknown command ["']?compose|docker-compose.*(not found|no such file)/i.test(
      message
    )
  ) {
    return '目标机未安装 Docker Compose v2（需使用 docker compose）'
  }
  if (/docker:.*(command not found|not found)|executable file not found.*docker/i.test(message)) {
    return '目标机未安装 Docker CLI'
  }
  if (/unknown flag|unknown shorthand flag|flag provided but not defined/i.test(message)) {
    return 'Docker Compose 版本过低，不支持 JSON 输出，请升级到 Compose v2'
  }
  if (/no such container|no such object|container .* does not exist/i.test(message)) {
    return '容器不存在或已被删除，请刷新列表后重试'
  }

  return message.replace(/^Error:\s*/i, '').trim() || 'Docker 命令执行失败'
}

function isComposeUnsupported(message: string): boolean {
  return message.includes('未安装 Docker Compose') || message.includes('Compose 版本过低')
}

/* -------------------------------- 执行封装 -------------------------------- */

interface DockerExecResult {
  stdout: string
  stderr: string
  truncated: boolean
  timedOut: boolean
  exitCode: number | null
}

/** 复用 044 的独立 exec 通道：超时、取消与 256 KB 截断逻辑只维护一份。 */
function execDockerCommand(
  client: Client,
  command: string,
  timeoutMs = DOCKER_READ_TIMEOUT_MS
): Promise<DockerExecResult> {
  return startSshScript(client, {
    command,
    timeoutMs
  }).done
}

async function runReadCommand(client: Client, command: string): Promise<string> {
  const result = await execDockerCommand(client, command)
  if (result.timedOut) {
    throw new Error(`Docker 命令执行超时（${DOCKER_READ_TIMEOUT_MS / 1000} 秒）`)
  }
  if (result.exitCode !== 0) {
    const raw = `${result.stderr}\n${result.stdout}`.trim()
    throw new Error(toFriendlyDockerMessage(raw || 'Docker 命令执行失败'))
  }
  if (result.truncated) {
    throw new Error(`Docker 输出超过 ${DOCKER_OUTPUT_LIMIT / 1024} KB 被截断，无法完整解析`)
  }
  return result.stdout
}

/* -------------------------------- JSON 解析 -------------------------------- */

function text(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return ''
}

function parseJsonLines(raw: string, errorMessage: string): Record<string, unknown>[] {
  const records: Record<string, unknown>[] = []
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      throw new Error(errorMessage)
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(errorMessage)
    }
    records.push(parsed as Record<string, unknown>)
  }
  return records
}

/**
 * Compose 不同版本可能输出 JSON 数组，也可能逐行输出对象；
 * 两种都接受，未知格式直接报错，不静默猜测。
 */
function parseJsonArrayOrLines(raw: string, errorMessage: string): Record<string, unknown>[] {
  const trimmed = raw.trim()
  if (!trimmed) return []
  if (!trimmed.startsWith('[')) return parseJsonLines(trimmed, errorMessage)

  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    throw new Error(errorMessage)
  }
  if (!Array.isArray(parsed)) throw new Error(errorMessage)
  return parsed.map((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(errorMessage)
    return item as Record<string, unknown>
  })
}

function parseLabels(raw: string): Record<string, string> {
  const labels: Record<string, string> = {}
  for (const pair of raw.split(',')) {
    const index = pair.indexOf('=')
    if (index <= 0) continue
    const key = pair.slice(0, index).trim()
    if (!key) continue
    labels[key] = pair.slice(index + 1)
  }
  return labels
}

/** Docker 的 Status 文本是健康状态的唯一来源；unhealthy 必须先于 healthy 判断。 */
export function healthFromStatus(status: string): DockerHealthState {
  const value = status.toLowerCase()
  if (/\bunhealthy\b/.test(value)) return 'unhealthy'
  if (/\bstarting\b/.test(value)) return 'starting'
  if (/\bhealthy\b/.test(value)) return 'healthy'
  return 'none'
}

function normalizeState(raw: string): DockerContainerInfo['state'] {
  const value = raw.trim().toLowerCase()
  return (CONTAINER_STATES.has(value) ? value : 'created') as DockerContainerInfo['state']
}

export function parseDockerVersion(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) throw new Error('无法读取 Docker 版本：目标机返回为空')

  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    throw new Error('无法解析 Docker 版本输出，请确认 Docker 版本不低于 19.03')
  }
  if (typeof parsed !== 'string' || !parsed.trim()) {
    throw new Error('无法解析 Docker 版本输出，请确认 Docker 版本不低于 19.03')
  }
  return parsed.trim()
}

export function parseDockerContainers(raw: string, format?: 'compose-labels'): DockerContainerInfo[] {
  const records = parseJsonLines(
    raw,
    '无法解析 Docker 容器列表输出，请确认 Docker 版本不低于 19.03'
  )

  return records.map((record) => {
    const id = text(record.ID) || text(record.Id)
    if (!id) throw new Error('Docker 容器列表缺少容器 ID，无法解析')

    // 仅接受原始字符串，不裁剪空白、转换类型或回退到 Labels。
    const labels = format === 'compose-labels' ? {
      'com.docker.compose.project': typeof record.Project === 'string' ? record.Project : '',
      'com.docker.compose.service': typeof record.Service === 'string' ? record.Service : ''
    } : parseLabels(text(record.Labels))
    const status = text(record.Status)

    return {
      id,
      name: text(record.Names) || text(record.Name) || id.slice(0, 12),
      image: text(record.Image),
      state: normalizeState(text(record.State)),
      status,
      ports: text(record.Ports),
      project: labels['com.docker.compose.project'] ?? '',
      service: labels['com.docker.compose.service'] ?? '',
      health: healthFromStatus(status),
      createdAt: text(record.CreatedAt)
    }
  })
}

export function parseComposeProjects(raw: string): DockerComposeProject[] {
  const records = parseJsonArrayOrLines(
    raw,
    '无法解析 Docker Compose 项目列表，请确认 Compose v2 可用'
  )

  return records.map((record) => {
    const name = text(record.Name) || text(record.name)
    if (!name) throw new Error('Docker Compose 项目列表缺少项目名，无法解析')
    return {
      name,
      status: text(record.Status) || text(record.status),
      services: []
    }
  })
}

/**
 * compose ps 可能按副本返回多行；健康检查需要逐副本判定，
 * 因此先保留原始记录（含退出码），再给界面提供聚合视图。
 */
export interface ComposePsRecord {
  service: string
  image: string
  state: string
  health: DockerHealthState
  exitCode: number | null
}

function parseExitCode(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value)
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) return Number(value.trim())
  return null
}

export function parseComposePsRecords(raw: string): ComposePsRecord[] {
  const records = parseJsonArrayOrLines(
    raw,
    '无法解析 Docker Compose 服务列表，请确认 Compose v2 可用'
  )

  return records.map((record) => {
    const service =
      text(record.Service) ||
      text(record.service) ||
      text(record.Name) ||
      text(record.name)
    if (!service) throw new Error('Docker Compose 服务列表缺少服务名，无法解析')

    return {
      service,
      image: text(record.Image) || text(record.image),
      state: text(record.State).toLowerCase() || text(record.Status).toLowerCase(),
      health: healthFromStatus(
        text(record.Health) || text(record.health) || text(record.Status)
      ),
      exitCode: parseExitCode(record.ExitCode ?? record.exitCode)
    }
  })
}

/** 同一 service 的多个副本聚合成一个条目，健康状态取最严重值。 */
export function parseComposeServices(raw: string): DockerComposeService[] {
  const records = parseComposePsRecords(raw)
  const order: string[] = []
  const grouped = new Map<
    string,
    { image: string; states: string[]; healths: DockerHealthState[] }
  >()

  for (const record of records) {
    let entry = grouped.get(record.service)
    if (!entry) {
      entry = { image: '', states: [], healths: [] }
      grouped.set(record.service, entry)
      order.push(record.service)
    }

    if (!entry.image && record.image) entry.image = record.image
    entry.states.push(record.state)
    entry.healths.push(record.health)
  }

  return order.map((name) => {
    const entry = grouped.get(name)!
    const state = entry.states.find((item) => item === 'running') ?? entry.states.find(Boolean) ?? ''
    const health = entry.healths.includes('unhealthy')
      ? 'unhealthy'
      : entry.healths.includes('starting')
        ? 'starting'
        : entry.healths.includes('healthy')
          ? 'healthy'
          : 'none'
    return { name, image: entry.image, state, health }
  })
}

function aggregateServices(containers: DockerContainerInfo[]): DockerComposeService[] {
  const order: string[] = []
  const grouped = new Map<
    string,
    { image: string; states: string[]; healths: DockerHealthState[] }
  >()

  for (const container of containers) {
    if (!container.service) continue
    let entry = grouped.get(container.service)
    if (!entry) {
      entry = { image: '', states: [], healths: [] }
      grouped.set(container.service, entry)
      order.push(container.service)
    }
    if (!entry.image && container.image) entry.image = container.image
    entry.states.push(container.state)
    entry.healths.push(container.health)
  }

  return order.map((name) => {
    const entry = grouped.get(name)!
    const state = entry.states.includes('running') ? 'running' : (entry.states[0] ?? '')
    const health = entry.healths.includes('unhealthy')
      ? 'unhealthy'
      : entry.healths.includes('starting')
        ? 'starting'
        : entry.healths.includes('healthy')
          ? 'healthy'
          : 'none'
    return { name, image: entry.image, state, health }
  })
}

/** Compose CLI 不可用时，仅按容器标签还原项目与服务，作为降级视图。 */
export function deriveComposeProjects(containers: DockerContainerInfo[]): DockerComposeProject[] {
  const order: string[] = []
  const grouped = new Map<string, DockerContainerInfo[]>()

  for (const container of containers) {
    if (!container.project) continue
    const items = grouped.get(container.project)
    if (items) {
      items.push(container)
    } else {
      grouped.set(container.project, [container])
      order.push(container.project)
    }
  }

  return order.map((name) => {
    const items = grouped.get(name)!
    const running = items.filter((item) => item.state === 'running').length
    return {
      name,
      status: `${running}/${items.length} 运行中`,
      services: aggregateServices(items)
    }
  })
}

/* -------------------------------- 只读接口 -------------------------------- */

export async function probeDockerDaemon(client: Client, local = false): Promise<string> {
  return parseDockerVersion(await runReadCommand(client, (local ? localSocket : '') + buildDockerVersionCommand()))
}

export async function listDockerContainers(client: Client): Promise<DockerContainerInfo[]> {
  return parseDockerContainers(await runReadCommand(client, buildDockerPsCommand()))
}

export async function listLocalDockerContainers(client: Client): Promise<DockerContainerInfo[]> {
  return parseDockerContainers(await runReadCommand(client, localSocket + buildDockerPsCommand()))
}

export async function listTopologyContainers(client: Client): Promise<DockerContainerInfo[]> {
  return parseDockerContainers(await runReadCommand(client, buildDockerPsCommand('compose-labels')), 'compose-labels')
}

export async function listDockerComposeServices(
  client: Client,
  project: string
): Promise<DockerComposeService[]> {
  return parseComposeServices(await runReadCommand(client, buildComposePsCommand(project)))
}

/** 健康检查需要逐容器退出码，不能使用聚合后的服务视图。 */
export async function listDockerComposePsRecords(
  client: Client,
  project: string,
  local = false
): Promise<ComposePsRecord[]> {
  return parseComposePsRecords(await runReadCommand(client, buildComposePsCommand(project, local)))
}

export function buildHttpHealthCommand(url: string): string {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Error('健康检查 URL 格式无效')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('健康检查 URL 只支持 http / https')
  }
  return `curl -fsS --max-time 5 --output /dev/null --write-out '%{http_code}' ${posixQuote(url)}`
}

/** curl 以 -f 运行时 4xx/5xx 会非零退出，但 write-out 仍会输出状态码。 */
export async function probeHttpHealth(client: Client, url: string): Promise<number | null> {
  const result = await execDockerCommand(client, buildHttpHealthCommand(url), 7_000)
  if (result.timedOut) return null
  const code = Number(result.stdout.trim())
  return Number.isInteger(code) && code >= 100 && code <= 599 ? code : null
}

/** 观察窗口使用：同一请求同时返回状态码与耗时（秒转毫秒）。 */
export function buildHttpTimedProbeCommand(url: string): string {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Error('观察探针 URL 格式无效')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('观察探针 URL 只支持 http / https')
  }
  return `curl -sS --max-time 5 --output /dev/null --write-out '%{http_code} %{time_total}' ${posixQuote(url)} 2>/dev/null`
}

export async function probeHttpHealthTimed(
  client: Client,
  url: string
): Promise<{ status: number | null; latencyMs: number | null }> {
  const result = await execDockerCommand(client, buildHttpTimedProbeCommand(url), 7_000)
  if (result.timedOut) return { status: null, latencyMs: null }
  const [codeText, timeText] = result.stdout.trim().split(/\s+/)
  const code = Number(codeText)
  const seconds = Number(timeText)
  return {
    status: Number.isInteger(code) && code >= 100 && code <= 599 ? code : null,
    latencyMs: Number.isFinite(seconds) ? Math.round(seconds * 1000) : null
  }
}

/**
 * Compose ps 在部分版本不回显镜像，用同一项目的容器列表补齐，避免界面出现空镜像。
 */
export async function listDockerComposeProjects(
  client: Client,
  containers: DockerContainerInfo[] = []
): Promise<DockerComposeProject[]> {
  const projects = parseComposeProjects(await runReadCommand(client, buildComposeLsCommand()))

  for (const project of projects) {
    project.services = await listDockerComposeServices(client, project.name)
    for (const service of project.services) {
      if (service.image) continue
      const matched = containers.find(
        (container) => container.project === project.name && container.service === service.name
      )
      if (matched?.image) service.image = matched.image
    }
  }

  return projects
}

export async function readDockerContainerLogs(
  client: Client,
  containerId: string,
  tail?: number
): Promise<DockerLogsResult> {
  const result = await execDockerCommand(client, buildDockerLogsCommand(containerId, tail))
  if (result.timedOut) {
    throw new Error(`读取容器日志超时（${DOCKER_READ_TIMEOUT_MS / 1000} 秒）`)
  }

  const output = `${result.stdout}${result.stderr}`
  if (result.exitCode !== 0) {
    throw new Error(toFriendlyDockerMessage(output.trim() || '读取容器日志失败'))
  }

  return { text: output, truncated: result.truncated }
}

/** 读取容器重启次数、退出码与挂载；失败时由调用方记录证据缺口。 */
export async function inspectDockerContainer(
  client: Client,
  containerId: string
): Promise<DockerContainerInspect> {
  const result = await execDockerCommand(client, buildDockerInspectCommand(containerId))
  if (result.timedOut) {
    throw new Error(`读取容器详情超时（${DOCKER_READ_TIMEOUT_MS / 1000} 秒）`)
  }
  const output = result.stdout.trim() || result.stderr.trim()
  if (result.exitCode !== 0) {
    throw new Error(toFriendlyDockerMessage(output || '读取容器详情失败'))
  }
  return parseDockerInspect(result.stdout)
}

/** 执行受控容器动作；超时不宣称成功，提示可能仍在目标机执行。 */
export async function runDockerContainerAction(
  client: Client,
  containerId: string,
  action: DockerContainerAction
): Promise<void> {
  const result = await execDockerCommand(
    client,
    buildDockerActionCommand(containerId, action),
    DOCKER_ACTION_TIMEOUT_MS
  )
  if (result.timedOut) {
    throw new Error(
      `容器操作超时（${DOCKER_ACTION_TIMEOUT_MS / 1000} 秒）：命令可能仍在目标机执行，请人工核对容器状态`
    )
  }
  if (result.exitCode !== 0) {
    const raw = `${result.stdout}\n${result.stderr}`.trim()
    throw new Error(toFriendlyDockerMessage(raw || '容器操作失败'))
  }
}

/**
 * 概览：daemon 探测 + 容器 + Compose 项目。Compose 输出格式不兼容时
 * 退回容器标签推断并附带警告，保证只读浏览仍可用。
 */
export async function readDockerOverview(client: Client): Promise<DockerOverview> {
  // 版本与容器列表互不依赖，并行打开两个 exec 通道，避免串行超时叠加。
  const [version, containers] = await Promise.all([
    probeDockerDaemon(client),
    listDockerContainers(client)
  ])
  const warnings: string[] = []

  let projects: DockerComposeProject[]
  try {
    projects = await listDockerComposeProjects(client, containers)
  } catch (error) {
    const message = messageOf(error)
    if (!isComposeUnsupported(message)) throw error
    projects = deriveComposeProjects(containers)
    warnings.push('Docker Compose 版本不支持 JSON 输出，项目列表已按容器标签推断')
  }

  return warnings.length > 0
    ? { version, containers, projects, warnings }
    : { version, containers, projects }
}
