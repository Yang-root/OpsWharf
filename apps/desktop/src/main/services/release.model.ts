import { createHmac, timingSafeEqual } from 'node:crypto'
import type {
  DeployEnvVar,
  Environment,
  ReleaseApplicationInput,
  ReleaseBatchGroup,
  ReleaseBatchInput,
  ReleaseFreezeWindow,
  ReleaseFreezeWindowInput,
  ReleaseRegistryConfig,
  ReleaseTicket,
  ReleaseTicketDecisionInput,
  ReleaseTicketInput
} from '../../shared/api'
import { assertProjectName } from '../connectors/docker.connector'
import {
  assertComposeContent,
  assertDeployEnv,
  assertDeployHealth
} from './deploy.model'

const ENVIRONMENTS: Environment[] = ['local', 'test', 'prod']
const ENV_RANK: Record<Environment, number> = { local: 0, test: 1, prod: 2 }
const WEEKDAY_LABEL = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
const ARTIFACT_KEY = /^[A-Z_][A-Z0-9_]{0,63}$/
const IMAGE_TAG = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/
const TAG_PATTERN = /^[A-Za-z0-9_.*?-]{1,100}$/
const REGISTRY_URL = /^[A-Za-z0-9.-]+(?::\d{1,5})?(?:\/[A-Za-z0-9._-]+)*$/
const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/
const WEBHOOK_TOLERANCE_MS = 300_000
const APPROVER_DEFAULT = '本机用户'
const TICKET_VALID_HOURS = { min: 1, max: 168, default: 24 }

export function assertReleaseEnvironment(value: unknown): Environment {
  if (!ENVIRONMENTS.includes(value as Environment)) throw new Error('环境必须是 local / test / prod')
  return value as Environment
}

export function assertArtifactEnvKey(value: unknown): string {
  const key = typeof value === 'string' && value.trim() ? value.trim() : 'IMAGE_TAG'
  if (!ARTIFACT_KEY.test(key)) throw new Error('制品环境变量名无效，只允许大写字母、数字与下划线')
  return key
}

export function assertImageTag(value: unknown): string {
  const tag = typeof value === 'string' ? value.trim() : ''
  if (!IMAGE_TAG.test(tag)) throw new Error('镜像 tag 无效，只允许字母、数字、点、下划线与短横线')
  return tag
}

/** tag 白名单：glob 语法，* 匹配任意长度，? 匹配单个字符。 */
export function assertTagPatterns(value: unknown): string[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) throw new Error('镜像 tag 白名单必须是数组')
  const patterns = [
    ...new Set(
      value
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim())
        .filter(Boolean)
    )
  ]
  if (patterns.length > 20) throw new Error('镜像 tag 白名单最多 20 条')
  for (const pattern of patterns) {
    if (!TAG_PATTERN.test(pattern)) {
      throw new Error(`tag 白名单「${pattern}」无效，只允许字母、数字、点、下划线、短横线与 * ?`)
    }
  }
  return patterns
}

function globToRegExp(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  const body = escaped.replace(/\*/g, '.*').replace(/\?/g, '.')
  return new RegExp(`^${body}$`)
}

export function matchTagPatterns(tag: string, patterns: string[]): boolean {
  if (patterns.length === 0) return true
  return patterns.some((pattern) => globToRegExp(pattern).test(tag))
}

export function assertTagAllowed(tag: string, patterns: string[]): void {
  if (!matchTagPatterns(tag, patterns)) {
    throw new Error(`镜像 tag ${tag} 不在白名单内（${patterns.join('、')}）`)
  }
}

export function assertReleaseRegistry(value: unknown): ReleaseRegistryConfig | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'object') throw new Error('镜像仓库配置无效')
  const item = value as Partial<ReleaseRegistryConfig>
  const url = typeof item.url === 'string' ? item.url.trim() : ''
  if (url.length > 200 || !REGISTRY_URL.test(url)) {
    throw new Error('镜像仓库地址无效，例如 registry.example.com 或 registry.example.com/team')
  }
  const username = typeof item.username === 'string' ? item.username.trim() : ''
  if (username.length > 100) throw new Error('镜像仓库用户名过长')
  return { url, username, pull: item.pull === true }
}

export function validateReleaseApplication(input: ReleaseApplicationInput): ReleaseApplicationInput {
  if (!input || typeof input !== 'object') throw new Error('应用参数无效')
  const id = typeof input.id === 'string' && input.id.trim() ? input.id.trim() : undefined
  const name = typeof input.name === 'string' ? input.name.trim() : ''
  if (!name || name.length > 60) throw new Error('应用名称不能为空且不超过 60 字')
  const description =
    typeof input.description === 'string' ? input.description.slice(0, 500) : ''
  const connectionId =
    typeof input.connectionId === 'string' ? input.connectionId.trim() : ''
  if (!connectionId) throw new Error('连接 ID 不能为空')
  const registryPassword =
    typeof input.registryPassword === 'string' && input.registryPassword
      ? input.registryPassword
      : undefined
  if (registryPassword && registryPassword.length > 200) throw new Error('镜像仓库密码过长')
  return {
    ...(id ? { id } : {}),
    name,
    description,
    env: assertReleaseEnvironment(input.env),
    connectionId,
    project: assertProjectName(input.project),
    composeContent: assertComposeContent(input.composeContent),
    envVars: assertDeployEnv(input.envVars),
    health: assertDeployHealth(input.health),
    artifactEnvKey: assertArtifactEnvKey(input.artifactEnvKey),
    autoRollback: input.autoRollback === true,
    webhookProd: input.webhookProd === true,
    tagPatterns: assertTagPatterns(input.tagPatterns),
    registry: assertReleaseRegistry(input.registry),
    ...(registryPassword ? { registryPassword } : {}),
    verifyImages: input.verifyImages === true
  }
}

/** 发布时把镜像 tag 合并进环境变量，不修改 Compose 正文。 */
export function mergeImageTag(
  envVars: DeployEnvVar[],
  artifactEnvKey: string,
  imageTag: string
): DeployEnvVar[] {
  const next = envVars.filter((item) => item.key !== artifactEnvKey)
  next.push({ key: artifactEnvKey, value: assertImageTag(imageTag) })
  return next
}

/** 晋升只允许同名应用从低环境升到高环境：local < test < prod。 */
export function isHigherEnvironment(sourceEnv: Environment, targetEnv: Environment): boolean {
  return ENV_RANK[targetEnv] > ENV_RANK[sourceEnv]
}

export function assertPromotionDirection(
  sourceEnv: Environment,
  targetEnv: Environment
): void {
  if (!isHigherEnvironment(sourceEnv, targetEnv)) {
    throw new Error('只能向更高环境晋升（local → test → prod）')
  }
}

function assertClock(value: unknown, label: string): string {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!CLOCK.test(text)) throw new Error(`${label}必须是 HH:mm 格式`)
  return text
}

export function validateFreezeWindow(
  input: ReleaseFreezeWindowInput
): ReleaseFreezeWindowInput {
  if (!input || typeof input !== 'object') throw new Error('冻结窗口参数无效')
  const id = typeof input.id === 'string' && input.id.trim() ? input.id.trim() : undefined
  const weekdays = Array.isArray(input.weekdays)
    ? [...new Set(input.weekdays)].sort((a, b) => a - b)
    : []
  if (weekdays.length === 0) throw new Error('至少选择一个星期')
  if (weekdays.some((day) => !Number.isInteger(day) || day < 0 || day > 6)) {
    throw new Error('星期取值必须是 0–6')
  }
  const startTime = assertClock(input.startTime, '开始时间')
  const endTime = assertClock(input.endTime, '结束时间')
  if (startTime === endTime) throw new Error('开始时间与结束时间不能相同')
  return {
    ...(id ? { id } : {}),
    env: assertReleaseEnvironment(input.env),
    weekdays,
    startTime,
    endTime,
    reason: typeof input.reason === 'string' ? input.reason.trim().slice(0, 100) : '',
    enabled: input.enabled !== false
  }
}

function toMinutes(clock: string): number {
  const [hour, minute] = clock.split(':').map(Number)
  return hour * 60 + minute
}

/** 判断本地时间是否落在窗口内；startTime > endTime 时按跨午夜处理。 */
export function matchFreezeWindow(
  window: Pick<ReleaseFreezeWindow, 'weekdays' | 'startTime' | 'endTime'>,
  at: Date = new Date()
): boolean {
  const start = toMinutes(window.startTime)
  const end = toMinutes(window.endTime)
  const minutes = at.getHours() * 60 + at.getMinutes()
  const day = at.getDay()
  if (start < end) {
    return window.weekdays.includes(day) && minutes >= start && minutes < end
  }
  if (start > end) {
    if (window.weekdays.includes(day) && minutes >= start) return true
    return window.weekdays.includes((day + 6) % 7) && minutes < end
  }
  return false
}

export function findActiveFreezeWindow(
  windows: ReleaseFreezeWindow[],
  env: Environment,
  at: Date = new Date()
): ReleaseFreezeWindow | null {
  return (
    windows.find(
      (window) => window.enabled && window.env === env && matchFreezeWindow(window, at)
    ) ?? null
  )
}

export function describeFreezeWindow(
  window: Pick<ReleaseFreezeWindow, 'weekdays' | 'startTime' | 'endTime' | 'reason'>
): string {
  const days = window.weekdays.map((day) => WEEKDAY_LABEL[day]).join('、')
  const overnight = toMinutes(window.startTime) > toMinutes(window.endTime)
  const range = overnight
    ? `${window.startTime}-次日 ${window.endTime}`
    : `${window.startTime}-${window.endTime}`
  return `${days} ${range}${window.reason ? `（${window.reason}）` : ''}`
}

export function assertWebhookPort(value: unknown): number {
  const port = typeof value === 'number' ? value : Number(value)
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error('Webhook 端口必须是 1024–65535 的整数')
  }
  return port
}

/* ----------------------------- 审批工单 ----------------------------- */

export interface ValidatedTicketInput {
  applicationId: string
  imageTag: string
  reason: string
  requester: string
  validHours: number
}

export function validateReleaseTicketInput(input: ReleaseTicketInput): ValidatedTicketInput {
  if (!input || typeof input !== 'object') throw new Error('工单参数无效')
  const applicationId =
    typeof input.applicationId === 'string' ? input.applicationId.trim() : ''
  if (!applicationId) throw new Error('工单必须关联发布应用')
  const reason = typeof input.reason === 'string' ? input.reason.trim() : ''
  if (!reason) throw new Error('工单原因不能为空')
  if (reason.length > 500) throw new Error('工单原因不能超过 500 字')
  const requester =
    typeof input.requester === 'string' && input.requester.trim()
      ? input.requester.trim().slice(0, 60)
      : APPROVER_DEFAULT
  const rawHours = typeof input.validHours === 'number' ? input.validHours : TICKET_VALID_HOURS.default
  if (
    !Number.isInteger(rawHours) ||
    rawHours < TICKET_VALID_HOURS.min ||
    rawHours > TICKET_VALID_HOURS.max
  ) {
    throw new Error('工单有效期必须是 1–168 小时的整数')
  }
  return {
    applicationId,
    imageTag: assertImageTag(input.imageTag),
    reason,
    requester,
    validHours: rawHours
  }
}

export function validateTicketDecision(
  input: ReleaseTicketDecisionInput
): { ticketId: string; approver: string; note: string } {
  if (!input || typeof input !== 'object') throw new Error('审批参数无效')
  const ticketId = typeof input.ticketId === 'string' ? input.ticketId.trim() : ''
  if (!ticketId) throw new Error('工单 ID 不能为空')
  const approver =
    typeof input.approver === 'string' && input.approver.trim()
      ? input.approver.trim().slice(0, 60)
      : APPROVER_DEFAULT
  const note = typeof input.note === 'string' ? input.note.trim().slice(0, 500) : ''
  return { ticketId, approver, note }
}

/** 读取时的惰性过期：approved 且已超过 expiresAt 视为 expired。 */
export function effectiveTicketStatus(
  ticket: ReleaseTicket,
  now: number = Date.now()
): ReleaseTicket['status'] {
  if (ticket.status !== 'approved') return ticket.status
  if (!ticket.expiresAt) return 'expired'
  return new Date(ticket.expiresAt).getTime() <= now ? 'expired' : 'approved'
}

/** 生产发布前校验工单：应用、镜像 tag、状态与有效期必须全部匹配。 */
export function assertTicketUsable(
  ticket: ReleaseTicket | null,
  applicationId: string,
  imageTag: string,
  now: number = Date.now()
): asserts ticket is ReleaseTicket {
  if (!ticket) throw new Error('生产发布必须关联已通过的审批工单')
  if (ticket.applicationId !== applicationId) throw new Error('工单与目标应用不一致')
  if (ticket.imageTag !== imageTag) throw new Error('工单与发布镜像 tag 不一致')
  const status = effectiveTicketStatus(ticket, now)
  if (status === 'pending') throw new Error('工单尚未审批通过')
  if (status === 'rejected') throw new Error('工单已被驳回')
  if (status === 'cancelled') throw new Error('工单已撤回')
  if (status === 'used') throw new Error('工单已被使用')
  if (status === 'expired') throw new Error('工单已过期')
}

/* ----------------------------- 批量发布 ----------------------------- */

export interface ValidatedBatchInput {
  name: string
  items: { applicationId: string; imageTag: string; ticketId: string | null }[]
  batchMode: ReleaseBatchInput['batchMode']
  batchCount: number
  batchPercent: number
  intervalMs: number
  stopOnFailure: boolean
}

export function validateReleaseBatchInput(input: ReleaseBatchInput): ValidatedBatchInput {
  if (!input || typeof input !== 'object') throw new Error('批量发布参数无效')
  const name = typeof input.name === 'string' ? input.name.trim() : ''
  if (!name || name.length > 60) throw new Error('计划名称不能为空且不超过 60 字')
  if (!Array.isArray(input.items) || input.items.length === 0) {
    throw new Error('批量发布至少需要一个应用')
  }
  if (input.items.length > 20) throw new Error('批量发布最多 20 个应用')
  const seen = new Set<string>()
  const items = input.items.map((raw, index) => {
    if (!raw || typeof raw !== 'object') throw new Error(`第 ${index + 1} 项参数无效`)
    const applicationId =
      typeof raw.applicationId === 'string' ? raw.applicationId.trim() : ''
    if (!applicationId) throw new Error(`第 ${index + 1} 项缺少应用`)
    if (seen.has(applicationId)) throw new Error('批量发布中应用不能重复')
    seen.add(applicationId)
    const ticketId =
      typeof raw.ticketId === 'string' && raw.ticketId.trim() ? raw.ticketId.trim() : null
    return { applicationId, imageTag: assertImageTag(raw.imageTag), ticketId }
  })
  const batchMode = input.batchMode === 'percent' ? 'percent' : 'count'
  const batchCount = Number(input.batchCount)
  if (!Number.isInteger(batchCount) || batchCount < 1 || batchCount > 10) {
    throw new Error('批次数必须是 1–10 的整数')
  }
  const batchPercent = Number(input.batchPercent)
  if (!Number.isInteger(batchPercent) || batchPercent < 10 || batchPercent > 100) {
    throw new Error('批次百分比必须是 10–100 的整数')
  }
  const intervalMs = Number(input.intervalMs)
  if (!Number.isInteger(intervalMs) || intervalMs < 0 || intervalMs > 600_000) {
    throw new Error('批次间隔必须是 0–600000 毫秒')
  }
  return {
    name,
    items,
    batchMode,
    batchCount,
    batchPercent,
    intervalMs,
    stopOnFailure: input.stopOnFailure !== false
  }
}

/** 批次分组：count 按数量均分，percent 按百分比向上取整。 */
export function calculateReleaseBatches(
  total: number,
  mode: ReleaseBatchInput['batchMode'],
  batchCount: number,
  batchPercent: number
): ReleaseBatchGroup[] {
  if (total <= 0) return []
  const size =
    mode === 'percent'
      ? Math.max(1, Math.ceil((total * batchPercent) / 100))
      : Math.max(1, Math.ceil(total / Math.max(1, Math.min(batchCount, total))))
  const groups: ReleaseBatchGroup[] = []
  let cursor = 0
  while (cursor < total) {
    const indexes: number[] = []
    for (let i = cursor; i < Math.min(cursor + size, total); i += 1) indexes.push(i)
    groups.push({ index: groups.length + 1, itemIndexes: indexes })
    cursor += size
  }
  return groups
}

/* ----------------------------- Webhook HMAC ----------------------------- */

export function assertHmacSecret(value: unknown): string {
  const secret = typeof value === 'string' ? value : ''
  if (secret.length < 16 || secret.length > 128) {
    throw new Error('HMAC 密钥长度必须是 16–128 个字符')
  }
  return secret
}

export function buildWebhookSignature(
  secret: string,
  timestamp: string,
  payload: string
): string {
  return `sha256=${createHmac('sha256', secret).update(`${timestamp}.${payload}`).digest('hex')}`
}

/** 校验签名与时间戳；时间戳允许 ±5 分钟偏差，防重放。 */
export function verifyWebhookSignature(
  secret: string,
  timestamp: string,
  payload: string,
  signature: string,
  now: number = Date.now()
): boolean {
  if (!secret || !timestamp || !signature) return false
  if (!/^\d{1,12}$/.test(timestamp)) return false
  const at = Number(timestamp) * 1000
  if (Math.abs(now - at) > WEBHOOK_TOLERANCE_MS) return false
  const expected = buildWebhookSignature(secret, timestamp, payload)
  const providedBuffer = Buffer.from(signature)
  const expectedBuffer = Buffer.from(expected)
  if (providedBuffer.length !== expectedBuffer.length) return false
  return timingSafeEqual(providedBuffer, expectedBuffer)
}
