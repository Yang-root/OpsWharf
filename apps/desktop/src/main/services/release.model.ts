import type {
  DeployEnvVar,
  Environment,
  ReleaseApplicationInput,
  ReleaseFreezeWindow,
  ReleaseFreezeWindowInput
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
const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/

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
    webhookProd: input.webhookProd === true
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
