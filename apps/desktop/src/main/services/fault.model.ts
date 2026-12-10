import { createHash } from 'node:crypto'
import type {
  FaultEventDetail,
  FaultEventStatus,
  FaultEventSummary,
  FaultEvidenceItem,
  FaultFinding,
  FaultPolicy,
  FaultPolicyHealth,
  FaultPolicyInput,
  FaultPolicyTarget,
  FaultSeverity,
  FaultTimelineStep,
  SshMetrics
} from '../../shared/api'
import { assertContainerId } from '../connectors/docker.connector'

/** 恢复预览有效期。 */
export const FAULT_PREVIEW_TTL_MS = 60_000
/** 事件最多保留 200 条。 */
export const FAULT_EVENT_MAX = 200
/** 每个策略最多声明 20 个容器。 */
export const FAULT_POLICY_MAX_TARGETS = 20

export const FAULT_INTERVAL_MIN_SEC = 30
export const FAULT_INTERVAL_MAX_SEC = 3600
export const FAULT_THRESHOLD_MIN = 1
export const FAULT_THRESHOLD_MAX = 10
export const FAULT_WINDOW_MIN_SEC = 10
export const FAULT_WINDOW_MAX_SEC = 600
export const FAULT_POLL_MIN_SEC = 1
export const FAULT_POLL_MAX_SEC = 30
export const FAULT_COOLDOWN_MIN_MIN = 1
export const FAULT_COOLDOWN_MAX_MIN = 1440
export const FAULT_MAX_PER_DAY_MIN = 1
export const FAULT_MAX_PER_DAY_MAX = 10

/** 疑似有状态镜像：默认禁止预授权自动恢复。 */
const STATEFUL_IMAGE = /(mysql|mariadb|postgres|redis|mongo|elasticsearch|rabbitmq|kafka|zookeeper)/i

const CONNECTION_ID = /^[a-zA-Z0-9-]{8,64}$/

/** 持久化策略比对外契约多一个计数日期，用于按自然日重置次数。 */
export interface StoredFaultPolicy extends FaultPolicy {
  counterDate: string
}

export interface FaultRuleInput {
  container: {
    state: string
    status: string
    restartCount: number | null
    exitCode: number | null
  }
  metrics: SshMetrics | null
  /** 磁盘可用字节；null 表示未采集到 */
  diskFreeBytes: number | null
  /** 磁盘使用率 0-100；null 表示未采集到 */
  diskUsePercent: number | null
  recentDeploys: number
  hasHealthSignal: boolean
  evidenceFailures: number
  /** 存在挂载或镜像疑似有状态 */
  stateful?: boolean
  evidenceIds: {
    container: string
    logs: string
    metrics: string
    deploy: string
  }
}

export interface FaultRuleResult {
  findings: FaultFinding[]
  conclusion: string
  severity: FaultSeverity
}

const TERMINAL_STATUSES: readonly FaultEventStatus[] = [
  'recovered',
  'failed',
  'stopped',
  'interrupted'
]

const ACTIVE_STATUSES: readonly FaultEventStatus[] = [
  'open',
  'diagnosing',
  'waiting-confirm',
  'recovering',
  'verifying'
]

export function isTerminalFaultStatus(status: FaultEventStatus): boolean {
  return TERMINAL_STATUSES.includes(status)
}

export function isActiveFaultStatus(status: FaultEventStatus): boolean {
  return ACTIVE_STATUSES.includes(status)
}

const TRANSITIONS: Record<FaultEventStatus, readonly FaultEventStatus[]> = {
  open: ['diagnosing', 'stopped', 'interrupted'],
  diagnosing: ['waiting-confirm', 'recovering', 'failed', 'stopped', 'interrupted'],
  'waiting-confirm': ['recovering', 'stopped', 'interrupted'],
  recovering: ['verifying', 'failed', 'stopped', 'interrupted'],
  verifying: ['recovered', 'failed', 'stopped', 'interrupted'],
  recovered: [],
  failed: [],
  stopped: [],
  interrupted: []
}

/** 状态只能按既定方向迁移；终态不可再变。 */
export function assertFaultTransition(from: FaultEventStatus, to: FaultEventStatus): void {
  if (!TRANSITIONS[from].includes(to)) {
    throw new Error(`故障事件状态不能从 ${from} 变更为 ${to}`)
  }
}

function positiveInt(value: unknown, min: number, max: number, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new Error(`${label}必须是整数`)
  }
  if (value < min || value > max) {
    throw new Error(`${label}需在 ${min}-${max} 之间`)
  }
  return value
}

function assertBoolean(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') throw new Error(`${label}必须是布尔值`)
  return value
}

export function assertFaultHealth(value: unknown): FaultPolicyHealth {
  if (!value || typeof value !== 'object') throw new Error('健康观察配置无效')
  const input = value as Partial<FaultPolicyHealth>
  if (input.type !== 'compose' && input.type !== 'http') {
    throw new Error('健康观察类型无效')
  }

  let url: string | undefined
  if (input.type === 'http') {
    url = typeof input.url === 'string' ? input.url.trim() : ''
    if (!url) throw new Error('HTTP 健康观察必须填写 URL')
    if (url.length > 2048 || /[\u0000\r\n]/.test(url)) throw new Error('健康观察 URL 无效')
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      throw new Error('健康观察 URL 格式无效')
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('健康观察 URL 仅支持 http / https')
    }
  }

  return {
    type: input.type,
    ...(url ? { url } : {}),
    intervalSec: positiveInt(
      input.intervalSec,
      FAULT_INTERVAL_MIN_SEC,
      FAULT_INTERVAL_MAX_SEC,
      '观察间隔'
    ),
    failureThreshold: positiveInt(
      input.failureThreshold,
      FAULT_THRESHOLD_MIN,
      FAULT_THRESHOLD_MAX,
      '连续失败阈值'
    ),
    windowSec: positiveInt(
      input.windowSec,
      FAULT_WINDOW_MIN_SEC,
      FAULT_WINDOW_MAX_SEC,
      '验证观察窗口'
    ),
    pollSec: positiveInt(input.pollSec, FAULT_POLL_MIN_SEC, FAULT_POLL_MAX_SEC, '验证轮询间隔')
  }
}

export function assertFaultPolicyTargets(value: unknown): FaultPolicyTarget[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error('至少选择一个容器')
  }
  if (value.length > FAULT_POLICY_MAX_TARGETS) {
    throw new Error(`目标容器不能超过 ${FAULT_POLICY_MAX_TARGETS} 个`)
  }

  const seen = new Set<string>()
  return value.map((item, index) => {
    if (!item || typeof item !== 'object') throw new Error(`第 ${index + 1} 个目标容器无效`)
    const record = item as { containerId?: unknown; containerName?: unknown }
    const containerId = assertContainerId(
      typeof record.containerId === 'string' ? record.containerId : ''
    )
    const containerName = typeof record.containerName === 'string' ? record.containerName.trim() : ''
    if (!containerName || containerName.length > 128) {
      throw new Error(`第 ${index + 1} 个目标容器名称无效`)
    }
    if (seen.has(containerId)) throw new Error(`目标容器重复：${containerName}`)
    seen.add(containerId)
    return { containerId, containerName }
  })
}

export interface NormalizedFaultPolicyInput {
  connectionId: string
  enabled: boolean
  targets: FaultPolicyTarget[]
  health: FaultPolicyHealth
  autoRecover: boolean
  cooldownMin: number
  maxPerDay: number
  confirmedName: string
}

export function assertFaultPolicyInput(input: FaultPolicyInput): NormalizedFaultPolicyInput {
  const connectionId = typeof input.connectionId === 'string' ? input.connectionId.trim() : ''
  if (!CONNECTION_ID.test(connectionId)) throw new Error('连接 ID 无效')

  return {
    connectionId,
    enabled: assertBoolean(input.enabled, '启用状态'),
    targets: assertFaultPolicyTargets(input.targets),
    health: assertFaultHealth(input.health),
    autoRecover: assertBoolean(input.autoRecover, '自动恢复开关'),
    cooldownMin: positiveInt(
      input.cooldownMin,
      FAULT_COOLDOWN_MIN_MIN,
      FAULT_COOLDOWN_MAX_MIN,
      '冷却时间'
    ),
    maxPerDay: positiveInt(
      input.maxPerDay,
      FAULT_MAX_PER_DAY_MIN,
      FAULT_MAX_PER_DAY_MAX,
      '每日上限'
    ),
    confirmedName: typeof input.confirmedName === 'string' ? input.confirmedName.trim() : ''
  }
}

function localDay(now: Date): string {
  const year = now.getFullYear()
  const month = `${now.getMonth() + 1}`.padStart(2, '0')
  const day = `${now.getDate()}`.padStart(2, '0')
  return `${year}-${month}-${day}`
}

/** 跨自然日时先把计数归零。 */
export function normalizePolicyCounter(
  policy: StoredFaultPolicy,
  now = new Date()
): StoredFaultPolicy {
  const day = localDay(now)
  if (policy.counterDate === day) return policy
  return { ...policy, counterDate: day, usedToday: 0 }
}

export function faultPolicyRemainingToday(policy: StoredFaultPolicy, now = new Date()): number {
  const normalized = normalizePolicyCounter(policy, now)
  return Math.max(0, normalized.maxPerDay - normalized.usedToday)
}

export function faultCooldownUntil(
  policy: StoredFaultPolicy,
  now = new Date()
): Date | null {
  if (!policy.lastTriggeredAt) return null
  const last = Date.parse(policy.lastTriggeredAt)
  if (!Number.isFinite(last)) return null
  const until = last + policy.cooldownMin * 60_000
  return until > now.getTime() ? new Date(until) : null
}

/** 记录一次实际执行：累加当日次数并刷新触发时间。 */
export function markPolicyTriggered(
  policy: StoredFaultPolicy,
  now = new Date()
): StoredFaultPolicy {
  const normalized = normalizePolicyCounter(policy, now)
  return {
    ...normalized,
    usedToday: normalized.usedToday + 1,
    lastTriggeredAt: now.toISOString()
  }
}

/** 刷新元数据（名称 / 环境）但仍保留计数与触发时间。 */
export function withPolicyMeta(
  policy: StoredFaultPolicy,
  meta: { connectionName: string; env: FaultPolicy['env'] }
): StoredFaultPolicy {
  return {
    ...policy,
    connectionName: meta.connectionName,
    env: meta.env
  }
}

export function looksStatefulImage(image: string): boolean {
  return STATEFUL_IMAGE.test(image)
}

/** 自动恢复必须只作用于策略声明过的容器。 */
export function policyAllowsAutoRecover(
  policy: StoredFaultPolicy,
  containerId: string,
  env: FaultPolicy['env']
): boolean {
  if (!policy.enabled || !policy.autoRecover) return false
  if (env === 'prod' && !policy.prodAutoConfirmedAt) return false
  return policy.targets.some((target) => target.containerId === containerId)
}

/** 证据哈希：连接、目标、证据内容与目标动作任一变化都会让旧预览失效。 */
export function computeFaultEvidenceHash(
  event: Pick<FaultEventDetail, 'connectionId' | 'targetContainerId' | 'evidence'>,
  plan: { action: 'restart'; containerId: string; containerName: string } | null
): string {
  const payload = JSON.stringify({
    connectionId: event.connectionId,
    containerId: event.targetContainerId,
    action: plan?.action ?? null,
    planContainerId: plan?.containerId ?? null,
    planContainerName: plan?.containerName ?? null,
    evidence: [...event.evidence]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((item) => ({
        id: item.id,
        status: item.status,
        summary: item.summary,
        detail: item.detail ?? ''
      }))
  })
  return createHash('sha256').update(payload).digest('hex')
}

export function toFaultEventSummary(detail: FaultEventDetail): FaultEventSummary {
  const {
    conclusion: _conclusion,
    evidence: _evidence,
    findings: _findings,
    timeline: _timeline,
    plan: _plan,
    verification: _verification,
    approvalId: _approvalId,
    handover: _handover,
    autoRecovered: _autoRecovered,
    ...summary
  } = detail
  return summary
}

export function appendFaultTimeline(
  timeline: FaultTimelineStep[],
  step: FaultTimelineStep
): FaultTimelineStep[] {
  const index = timeline.findIndex((item) => item.id === step.id)
  if (index < 0) return [...timeline, step]
  return timeline.map((item) => (item.id === step.id ? step : item))
}

/** 直接覆盖已有步骤；不存在时追加。 */
export function upsertFaultTimeline(
  timeline: FaultTimelineStep[],
  id: string,
  patch: Partial<Omit<FaultTimelineStep, 'id'>>
): FaultTimelineStep[] {
  return appendFaultTimeline(timeline, {
    id,
    label: patch.label ?? id,
    status: patch.status ?? 'pending',
    startedAt: patch.startedAt ?? null,
    finishedAt: patch.finishedAt ?? null,
    detail: patch.detail ?? ''
  })
}

/** 采集失败或权限不足不能当作正常，单独形成证据缺口。 */
export function evidenceFailureCount(evidence: FaultEvidenceItem[]): number {
  return evidence.filter((item) => item.status === 'failed' || item.status === 'denied').length
}

/** 确定性判定：只基于已采集证据，不依赖模型。 */
export function evaluateFaultFindings(input: FaultRuleInput): FaultRuleResult {
  const findings: FaultFinding[] = []
  const { container, metrics, evidenceIds } = input

  if (container.state !== 'running') {
    findings.push({
      id: 'container-not-running',
      severity: 'critical',
      kind: 'confirmed',
      title: '服务未运行',
      detail: `容器当前状态为 ${container.state}（${container.status || '无状态描述'}）`,
      evidenceIds: [evidenceIds.container]
    })
  }

  if ((container.restartCount ?? 0) >= 3 || (container.exitCode ?? 0) !== 0) {
    findings.push({
      id: 'container-unstable',
      severity: 'warning',
      kind: 'confirmed',
      title: '容器异常退出或反复重启',
      detail: `重启次数 ${container.restartCount ?? '未知'}，退出码 ${container.exitCode ?? '未知'}`,
      evidenceIds: [evidenceIds.container, evidenceIds.logs]
    })
  }

  if (
    metrics &&
    metrics.memoryTotal !== null &&
    metrics.memoryTotal > 0 &&
    metrics.memoryUsed !== null
  ) {
    const ratio = metrics.memoryUsed / metrics.memoryTotal
    if (ratio < 0.1) {
      findings.push({
        id: 'memory-pressure',
        severity: 'warning',
        kind: 'suspected',
        title: '内存可用偏低',
        detail: `已用 ${Math.round(ratio * 100)}%，可能影响服务稳定性`,
        evidenceIds: [evidenceIds.metrics]
      })
    }
  }

  if (input.diskFreeBytes !== null && input.diskFreeBytes < 1024 * 1024 * 1024) {
    findings.push({
      id: 'disk-low',
      severity: 'warning',
      kind: 'confirmed',
      title: '磁盘可用空间不足',
      detail: `可用 ${Math.round(input.diskFreeBytes / 1024 / 1024)} MB，低于 1 GB`,
      evidenceIds: [evidenceIds.metrics]
    })
  } else if (input.diskUsePercent !== null && input.diskUsePercent > 90) {
    findings.push({
      id: 'disk-high-usage',
      severity: 'warning',
      kind: 'confirmed',
      title: '磁盘使用率过高',
      detail: `使用率 ${Math.round(input.diskUsePercent)}%，超过 90%`,
      evidenceIds: [evidenceIds.metrics]
    })
  }

  if (input.recentDeploys > 0) {
    findings.push({
      id: 'recent-deploy',
      severity: 'info',
      kind: 'suspected',
      title: '近期存在部署变更',
      detail: `同项目近 30 分钟有 ${input.recentDeploys} 次部署记录，可能与故障相关`,
      evidenceIds: [evidenceIds.deploy]
    })
  }

  if (!input.hasHealthSignal) {
    findings.push({
      id: 'missing-health-signal',
      severity: 'warning',
      kind: 'pending',
      title: '缺少健康信号',
      detail: '容器没有 healthcheck 且未配置 HTTP 探针，无法自动判断服务是否恢复',
      evidenceIds: [evidenceIds.container]
    })
  }

  if (input.evidenceFailures > 0) {
    findings.push({
      id: 'evidence-gap',
      severity: 'warning',
      kind: 'pending',
      title: '存在证据缺口',
      detail: `${input.evidenceFailures} 项证据采集失败或权限不足，不能据此判定服务正常`,
      evidenceIds: [evidenceIds.container]
    })
  }

  if (input.stateful) {
    findings.push({
      id: 'stateful-risk',
      severity: 'warning',
      kind: 'suspected',
      title: '疑似有状态服务',
      detail: '容器存在挂载或镜像疑似有状态，禁止预授权自动恢复，手动恢复需确认风险',
      evidenceIds: [evidenceIds.container]
    })
  }

  const severity: FaultSeverity = findings.some((item) => item.severity === 'critical')
    ? 'critical'
    : findings.some((item) => item.severity === 'warning')
      ? 'warning'
      : 'info'

  const confirmed = findings.filter((item) => item.kind === 'confirmed')
  const conclusion =
    confirmed.length > 0
      ? `发现 ${confirmed.length} 项已确认异常：${confirmed.map((item) => item.title).join('、')}`
      : findings.length > 0
        ? '未发现已确认异常，存在需要进一步验证的信号'
        : '未发现异常信号'

  return { findings, conclusion, severity }
}

/** 事件列表排序：进行中优先，其次按更新时间倒序。 */
export function sortFaultEvents<T extends { status: FaultEventStatus; updatedAt: string }>(
  events: T[]
): T[] {
  return [...events].sort((a, b) => {
    const activeDiff = Number(isActiveFaultStatus(b.status)) - Number(isActiveFaultStatus(a.status))
    if (activeDiff !== 0) return activeDiff
    return b.updatedAt.localeCompare(a.updatedAt)
  })
}
