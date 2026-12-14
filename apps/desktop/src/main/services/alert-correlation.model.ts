import type {
  AlertCorrelatedNotification,
  AlertCorrelationEvent,
  AlertCorrelationFaultLink,
  AlertCorrelationPriority,
  AlertCorrelationQueryInput,
  AlertCorrelationReleaseLink,
  AlertCorrelationReport,
  AlertCorrelationSource,
  AlertCorrelationSourceId,
  AlertCorrelationStats,
  AlertNotification,
  AlertSeverity,
  FaultEventDetail,
  ReleaseRecord
} from '../../shared/api'
import { isActiveFaultStatus } from './fault.model'

export const DEFAULT_LOOKBACK_HOURS = 24
export const MIN_LOOKBACK_HOURS = 1
export const MAX_LOOKBACK_HOURS = 168
export const DEFAULT_WINDOW_MINUTES = 30
export const MIN_WINDOW_MINUTES = 5
export const MAX_WINDOW_MINUTES = 240
/** 近期变更回看：告警首次发生前 2 小时内的发布。 */
export const RELEASE_LOOKBACK_MS = 2 * 3_600_000
export const MAX_CORRELATION_EVENTS = 50
export const MAX_EVENT_FAULTS = 5
export const MAX_EVENT_RELEASES = 5

const HOUR_MS = 3_600_000
const TEXT_LIMIT = 320

const SOURCE_LABEL: Record<AlertCorrelationSourceId, string> = {
  notifications: '告警通知',
  fault: '故障事件',
  release: '发布记录'
}

const PRIORITY_RANK: Record<AlertCorrelationPriority, number> = {
  P0: 0,
  P1: 1,
  P2: 2,
  P3: 3
}

export interface NormalizedAlertCorrelationQuery {
  lookbackHours: number
  windowMinutes: number
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  const rounded = Math.trunc(value)
  if (rounded < min) return min
  if (rounded > max) return max
  return rounded
}

export function normalizeAlertCorrelationQuery(
  input: AlertCorrelationQueryInput | undefined
): NormalizedAlertCorrelationQuery {
  return {
    lookbackHours: clampInt(
      input?.lookbackHours,
      DEFAULT_LOOKBACK_HOURS,
      MIN_LOOKBACK_HOURS,
      MAX_LOOKBACK_HOURS
    ),
    windowMinutes: clampInt(
      input?.windowMinutes,
      DEFAULT_WINDOW_MINUTES,
      MIN_WINDOW_MINUTES,
      MAX_WINDOW_MINUTES
    )
  }
}

function timeOf(iso: string | null | undefined): number {
  if (!iso) return Number.NaN
  return Date.parse(iso)
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function clip(text: string, limit = TEXT_LIMIT): string {
  const value = text.replace(/\s+/g, ' ').trim()
  return value.length > limit ? `${value.slice(0, limit)}…` : value
}

/**
 * 窗口切分聚合：同规则同目标内相邻通知间隔超过 windowMinutes 时另起事件，
 * 保证后续新告警不会被并入旧事件；不同规则与不同连接永不合并。
 */
export function groupAlertNotifications(
  notifications: AlertNotification[],
  windowMinutes: number
): AlertNotification[][] {
  const windowMs = windowMinutes * 60_000
  const sorted = [...notifications].sort(
    (a, b) => timeOf(a.createdAt) - timeOf(b.createdAt)
  )
  const buckets = new Map<string, AlertNotification[][]>()

  for (const item of sorted) {
    const target = item.connectionId ?? item.templateId
    const key = `${item.ruleId}:${target}`
    const groups = buckets.get(key) ?? []
    const current = groups[groups.length - 1]
    const previous = current?.[current.length - 1]
    if (current && previous && timeOf(item.createdAt) - timeOf(previous.createdAt) <= windowMs) {
      current.push(item)
      continue
    }
    groups.push([item])
    buckets.set(key, groups)
  }

  return [...buckets.values()].flat()
}

export interface AlertPriorityInput {
  severity: AlertSeverity
  count: number
  activeFaults: number
  failedReleases: number
  faults: number
  releases: number
}

/** 优先级由告警级别、重复次数与关联结果确定性推导。 */
export function resolveAlertCorrelationPriority(
  input: AlertPriorityInput
): AlertCorrelationPriority {
  const hasActiveFault = input.activeFaults > 0
  const hasFailedRelease = input.failedReleases > 0
  if (input.severity === 'critical' && (hasActiveFault || hasFailedRelease)) return 'P0'
  if (input.severity === 'critical' || hasActiveFault || hasFailedRelease) return 'P1'
  if (input.count >= 3 || input.faults > 0 || input.releases > 0) return 'P2'
  return 'P3'
}

function toFaultLink(event: FaultEventDetail): AlertCorrelationFaultLink {
  return {
    id: event.id,
    title: event.title,
    status: event.status,
    severity: event.severity,
    connectionId: event.connectionId,
    connectionName: event.connectionName,
    createdAt: event.createdAt,
    updatedAt: event.updatedAt
  }
}

function releaseFailed(record: ReleaseRecord): boolean {
  return record.status === 'failed' || record.observation?.status === 'failed'
}

function toReleaseLink(record: ReleaseRecord): AlertCorrelationReleaseLink {
  return {
    id: record.id,
    applicationName: record.applicationName,
    imageTag: record.imageTag,
    env: record.env,
    status: record.status,
    startedAt: record.startedAt,
    finishedAt: record.finishedAt,
    message: clip(record.message || '', 200),
    failed: releaseFailed(record)
  }
}

function faultMatches(
  event: FaultEventDetail,
  connectionId: string | undefined,
  from: number,
  to: number
): boolean {
  if (!connectionId || event.connectionId !== connectionId) return false
  if (isActiveFaultStatus(event.status)) return true
  const created = timeOf(event.createdAt)
  const updated = timeOf(event.updatedAt)
  if (!Number.isFinite(created) || !Number.isFinite(updated)) return false
  return created <= to && updated >= from
}

function releaseMatches(record: ReleaseRecord, connectionId: string | undefined, from: number, to: number): boolean {
  if (!connectionId || record.connectionId !== connectionId) return false
  const started = timeOf(record.startedAt)
  if (!Number.isFinite(started)) return false
  return started >= from - RELEASE_LOOKBACK_MS && started <= to
}

function buildImpact(
  event: Pick<AlertCorrelationEvent, 'connectionName' | 'count' | 'faults' | 'releases'>,
  windowMinutes: number,
  activeFaults: number,
  failedReleases: number
): string {
  const parts: string[] = []
  parts.push(
    event.connectionName
      ? `影响连接「${event.connectionName}」`
      : '规则作用于任务级指标，未绑定具体连接'
  )
  parts.push(
    event.count > 1 ? `同一目标 ${windowMinutes} 分钟内重复 ${event.count} 次` : '单条告警'
  )
  if (activeFaults > 0) {
    parts.push(`关联 ${activeFaults} 个未结束故障`)
  } else if (event.faults.length > 0) {
    parts.push(`关联 ${event.faults.length} 个已结束故障事件（可能相关）`)
  }
  if (event.releases.length > 0) {
    parts.push(
      `近期 ${event.releases.length} 次发布${failedReleases > 0 ? `（${failedReleases} 次失败）` : '（无失败）'}`
    )
  }
  return `${parts.join('；')}。`
}

function buildNotes(input: {
  count: number
  connectionId: string | undefined
  windowMinutes: number
  faults: AlertCorrelationFaultLink[]
  activeFaults: number
  releases: AlertCorrelationReleaseLink[]
  independent: boolean
}): string[] {
  const notes: string[] = []
  if (input.count > 1) {
    notes.push(
      `${input.count} 条同规则同目标告警在 ${input.windowMinutes} 分钟窗口内合并，原始告警全部保留`
    )
  }
  if (!input.connectionId) notes.push('未绑定连接，无法关联故障事件与发布记录')
  if (input.activeFaults > 0) notes.push(`同连接存在 ${input.activeFaults} 个未结束故障，可能为同一故障`)
  if (input.releases.length > 0) notes.push('近期存在发布变更，仅作为相关性证据，不推断因果')
  if (input.independent) notes.push('无重复且无关联，作为独立告警保留')
  return notes.slice(0, 4)
}

export interface AlertCorrelationBuildInput {
  now: number
  lookbackHours: number
  windowMinutes: number
  notifications: AlertNotification[]
  faultEvents: FaultEventDetail[]
  releases: ReleaseRecord[]
  /** 采集失败的来源与错误摘要 */
  sourceErrors?: Partial<Record<AlertCorrelationSourceId, string>>
  collectedAt?: string
}

function buildSources(
  input: AlertCorrelationBuildInput,
  counts: { notifications: number }
): AlertCorrelationSource[] {
  const errors = input.sourceErrors ?? {}
  const activeFaults = input.faultEvents.filter((event) => isActiveFaultStatus(event.status)).length
  const failedReleases = input.releases.filter(releaseFailed).length
  const make = (
    id: AlertCorrelationSourceId,
    status: AlertCorrelationSource['status'],
    detail: string
  ): AlertCorrelationSource => ({
    id,
    label: SOURCE_LABEL[id],
    status,
    detail,
    ...(errors[id] ? { error: clip(errors[id] ?? '', 300) } : {})
  })

  return (['notifications', 'fault', 'release'] as AlertCorrelationSourceId[]).map((id) => {
    if (errors[id]) return make(id, 'failed', '采集失败')
    if (id === 'notifications') {
      return counts.notifications === 0
        ? make(id, 'empty', `回看 ${input.lookbackHours} 小时内没有告警通知`)
        : make(id, 'ok', `回看 ${input.lookbackHours} 小时内 ${counts.notifications} 条通知`)
    }
    if (id === 'fault') {
      if (input.faultEvents.length === 0) return make(id, 'empty', '没有故障事件记录')
      return make(id, 'ok', `共 ${input.faultEvents.length} 个故障事件，其中 ${activeFaults} 个未结束`)
    }
    if (input.releases.length === 0) return make(id, 'empty', '没有发布记录')
    return make(id, 'ok', `共 ${input.releases.length} 条发布记录，其中 ${failedReleases} 条失败`)
  })
}

function buildHeadline(
  input: AlertCorrelationBuildInput,
  stats: AlertCorrelationStats,
  sources: AlertCorrelationSource[]
): string {
  const failed = sources.filter((item) => item.status === 'failed')
  if (failed.some((item) => item.id === 'notifications')) {
    return '告警通知读取失败，无法判断是否存在告警；不能视为无告警'
  }
  if (stats.notifications === 0) {
    return failed.length > 0
      ? `回看窗口内没有告警通知，但${failed.map((item) => item.label).join('、')}采集失败，结论不完整`
      : `回看 ${input.lookbackHours} 小时内没有告警通知，未执行聚合`
  }
  if (failed.length > 0) {
    return `已聚合 ${stats.events} 个告警事件，但${failed
      .map((item) => item.label)
      .join('、')}采集失败，影响与优先级可能不完整`
  }
  return `回看 ${input.lookbackHours} 小时内 ${stats.notifications} 条告警合并为 ${stats.events} 个事件，其中独立告警 ${stats.independent} 个、需立即处理 ${stats.p0} 个`
}

/** 聚合通知并关联同连接的故障事件与近期发布；纯函数，便于测试。 */
export function buildAlertCorrelationReport(
  input: AlertCorrelationBuildInput
): AlertCorrelationReport {
  const lookbackHours = clampInt(input.lookbackHours, DEFAULT_LOOKBACK_HOURS, MIN_LOOKBACK_HOURS, MAX_LOOKBACK_HOURS)
  const windowMinutes = clampInt(
    input.windowMinutes,
    DEFAULT_WINDOW_MINUTES,
    MIN_WINDOW_MINUTES,
    MAX_WINDOW_MINUTES
  )
  const start = input.now - lookbackHours * HOUR_MS
  const windowMs = windowMinutes * 60_000
  const collectedAt = input.collectedAt ?? new Date(input.now).toISOString()

  const scopedNotifications = input.notifications.filter((item) => {
    const time = timeOf(item.createdAt)
    return Number.isFinite(time) && time >= start && time <= input.now
  })

  const events: AlertCorrelationEvent[] = []
  let activeFaultIds = new Set<string>()
  let failedReleaseIds = new Set<string>()

  for (const group of groupAlertNotifications(scopedNotifications, windowMinutes)) {
    const sorted = [...group].sort((a, b) => timeOf(a.createdAt) - timeOf(b.createdAt))
    const first = sorted[0]
    const latest = sorted[sorted.length - 1]
    const firstAt = timeOf(first.createdAt)
    const lastAt = timeOf(latest.createdAt)
    const connectionId = sorted.find((item) => item.connectionId)?.connectionId
    const connectionName = sorted.find((item) => item.connectionName)?.connectionName
    const taskName = sorted.find((item) => item.taskName)?.taskName

    const faults = connectionId
      ? input.faultEvents
          .filter((event) => faultMatches(event, connectionId, firstAt - windowMs, lastAt + windowMs))
          .sort(
            (a, b) =>
              Number(isActiveFaultStatus(b.status)) - Number(isActiveFaultStatus(a.status)) ||
              timeOf(b.updatedAt) - timeOf(a.updatedAt)
          )
      : []
    const releases = connectionId
      ? input.releases
          .filter((record) => releaseMatches(record, connectionId, firstAt, lastAt))
          .sort((a, b) => timeOf(b.startedAt) - timeOf(a.startedAt))
      : []

    const faultLinks = faults.slice(0, MAX_EVENT_FAULTS).map(toFaultLink)
    const releaseLinks = releases.slice(0, MAX_EVENT_RELEASES).map(toReleaseLink)
    const activeFaults = faults.filter((event) => isActiveFaultStatus(event.status)).length
    const failedReleases = releases.filter(releaseFailed).length
    for (const event of faults) {
      if (isActiveFaultStatus(event.status)) activeFaultIds.add(event.id)
    }
    for (const record of releases) {
      if (releaseFailed(record)) failedReleaseIds.add(record.id)
    }

    const priority = resolveAlertCorrelationPriority({
      severity: latest.severity,
      count: sorted.length,
      activeFaults,
      failedReleases,
      faults: faults.length,
      releases: releases.length
    })
    const independent = sorted.length === 1 && faults.length === 0 && releases.length === 0

    const notifications: AlertCorrelatedNotification[] = sorted.map((item) => ({
      id: item.id,
      createdAt: item.createdAt,
      value: item.value,
      message: clip(item.message, 200),
      read: item.read
    }))

    const event: AlertCorrelationEvent = {
      id: `alert-event:${latest.ruleId}:${connectionId ?? latest.templateId}:${first.id}`,
      ruleId: latest.ruleId,
      ruleName: latest.ruleName,
      severity: latest.severity,
      priority,
      metric: latest.metric,
      operator: latest.operator,
      threshold: latest.threshold,
      ...(connectionId ? { connectionId } : {}),
      ...(connectionName ? { connectionName } : {}),
      ...(taskName ? { taskName } : {}),
      templateName: latest.templateName,
      message: clip(latest.message, 300),
      count: sorted.length,
      firstAt: first.createdAt,
      lastAt: latest.createdAt,
      notifications,
      faults: faultLinks,
      releases: releaseLinks,
      impact: buildImpact(
        {
          connectionName,
          count: sorted.length,
          faults: faultLinks,
          releases: releaseLinks
        },
        windowMinutes,
        activeFaults,
        failedReleases
      ),
      independent,
      notes: buildNotes({
        count: sorted.length,
        connectionId,
        windowMinutes,
        faults: faultLinks,
        activeFaults,
        releases: releaseLinks,
        independent
      })
    }
    events.push(event)
  }

  events.sort((a, b) => {
    const rank = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]
    if (rank !== 0) return rank
    return timeOf(b.lastAt) - timeOf(a.lastAt)
  })

  const allEvents = events
  const stats: AlertCorrelationStats = {
    notifications: scopedNotifications.length,
    events: allEvents.length,
    deduped: Math.max(0, scopedNotifications.length - allEvents.length),
    independent: allEvents.filter((item) => item.independent).length,
    correlated: allEvents.filter((item) => !item.independent).length,
    critical: allEvents.filter((item) => item.severity === 'critical').length,
    p0: allEvents.filter((item) => item.priority === 'P0').length,
    activeFaults: activeFaultIds.size,
    failedReleases: failedReleaseIds.size
  }
  const sources = buildSources(input, { notifications: stats.notifications })

  return {
    generatedAt: collectedAt,
    lookbackHours,
    windowMinutes,
    headline: buildHeadline(input, stats, sources),
    sources,
    events: allEvents.slice(0, MAX_CORRELATION_EVENTS),
    stats,
    truncated: allEvents.length > MAX_CORRELATION_EVENTS
  }
}

/** 供服务层复用的错误摘要格式化。 */
export function alertCorrelationErrorMessage(error: unknown): string {
  return clip(errorMessage(error), 300)
}
