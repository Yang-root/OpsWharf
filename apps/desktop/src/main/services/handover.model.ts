import type {
  AlertNotification,
  FaultEventDetail,
  FaultEventStatus,
  FaultSeverity,
  HandoverAlertStats,
  HandoverCoverage,
  HandoverFaultStats,
  HandoverInspectionStats,
  HandoverItem,
  HandoverItemKind,
  HandoverOverall,
  HandoverPendingItem,
  HandoverReleaseStats,
  HandoverReport,
  HandoverSourceId,
  HandoverSourceSummary,
  HandoverStats,
  ReleaseRecord,
  ScheduledRunRecord
} from '../../shared/api'

export const DEFAULT_HANDOVER_PERIOD_HOURS = 24
export const MIN_HANDOVER_PERIOD_HOURS = 1
export const MAX_HANDOVER_PERIOD_HOURS = 168

export const MAX_HANDOVER_NEW_ITEMS = 50
export const MAX_HANDOVER_ONGOING_ITEMS = 50
export const MAX_HANDOVER_RESOLVED_ITEMS = 30
export const MAX_HANDOVER_PENDING_ITEMS = 40
export const MAX_HANDOVER_UNCOVERED = 20

const HOUR_MS = 3_600_000
const TEXT_LIMIT = 500
const TITLE_LIMIT = 160
const EVIDENCE_LIMIT = 320

const SEVERITY_RANK: Record<FaultSeverity, number> = {
  info: 0,
  warning: 1,
  critical: 2
}

const SOURCE_LABEL: Record<HandoverSourceId, string> = {
  inspection: '定时巡检',
  fault: '故障事件',
  alert: '告警通知',
  release: '发布与观察'
}

const FAULT_STATUS_LABEL: Record<FaultEventStatus, string> = {
  open: '待处理',
  diagnosing: '诊断中',
  'waiting-confirm': '等待确认',
  recovering: '恢复中',
  verifying: '验证中',
  recovered: '已恢复',
  failed: '处理失败',
  stopped: '已停止',
  interrupted: '已中断'
}

const ACTIVE_FAULT_STATUSES: ReadonlySet<FaultEventStatus> = new Set<FaultEventStatus>([
  'open',
  'diagnosing',
  'waiting-confirm',
  'recovering',
  'verifying',
  'interrupted'
])

interface Candidate {
  id: string
  kind: HandoverItemKind
  severity: FaultSeverity
  title: string
  detail: string
  source: HandoverSourceId
  evidence: string
  occurredAt: string
  connectionId?: string
  connectionName?: string
  eventId?: string
  repeat: number
}

interface PreviousCandidate {
  occurredAt: string
  title: string
  kind: HandoverItemKind
  connectionId: string
  connectionName: string
}

interface BuildWindows {
  now: number
  start: number
  end: number
  previousStart: number
  previousEnd: number
}

export interface HandoverBuildInput {
  now: number
  periodHours: number
  runs: ScheduledRunRecord[]
  events: FaultEventDetail[]
  notifications: AlertNotification[]
  releases: ReleaseRecord[]
  connections: { id: string; name: string; type?: string }[]
  /** 采集失败的来源与错误摘要；失败来源整体结论为 incomplete */
  sourceErrors?: Partial<Record<HandoverSourceId, string>>
  collectedAt?: string
}

/** 周期参数归一：非法值回退默认，超出范围时收敛到边界。 */
export function normalizeHandoverPeriod(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_HANDOVER_PERIOD_HOURS
  }
  const rounded = Math.trunc(value)
  if (rounded < MIN_HANDOVER_PERIOD_HOURS) return MIN_HANDOVER_PERIOD_HOURS
  if (rounded > MAX_HANDOVER_PERIOD_HOURS) return MAX_HANDOVER_PERIOD_HOURS
  return rounded
}

function timeOf(iso: string | null | undefined): number {
  if (!iso) return Number.NaN
  return Date.parse(iso)
}

function inWindow(iso: string | null | undefined, from: number, to: number): boolean {
  const time = timeOf(iso)
  return Number.isFinite(time) && time >= from && time <= to
}

function clip(text: string, limit: number): string {
  const value = text.replace(/\s+/g, ' ').trim()
  return value.length > limit ? `${value.slice(0, limit)}…` : value
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function maxSeverity(a: FaultSeverity, b: FaultSeverity): FaultSeverity {
  return SEVERITY_RANK[a] >= SEVERITY_RANK[b] ? a : b
}

function compareSeverity(a: FaultSeverity, b: FaultSeverity): number {
  return SEVERITY_RANK[b] - SEVERITY_RANK[a]
}

function compareTimeDesc(a: string, b: string): number {
  const left = timeOf(a)
  const right = timeOf(b)
  if (!Number.isFinite(left) && !Number.isFinite(right)) return 0
  if (!Number.isFinite(left)) return 1
  if (!Number.isFinite(right)) return -1
  return right - left
}

function upsertCandidate(map: Map<string, Candidate>, candidate: Candidate): void {
  const existing = map.get(candidate.id)
  if (!existing) {
    map.set(candidate.id, candidate)
    return
  }
  const candidateNewer = compareTimeDesc(candidate.occurredAt, existing.occurredAt) <= 0
  const base = candidateNewer ? candidate : existing
  const detail = base.detail || (candidateNewer ? existing.detail : candidate.detail)
  map.set(candidate.id, {
    ...base,
    detail,
    severity: maxSeverity(existing.severity, candidate.severity),
    repeat: existing.repeat + 1
  })
}

function toItem(candidate: Candidate, state: HandoverItem['state'], previousOccurredAt?: string): HandoverItem {
  const evidence =
    candidate.repeat > 1
      ? `${candidate.evidence}（本周期 ${candidate.repeat} 次）`
      : candidate.evidence
  return {
    id: candidate.id,
    kind: candidate.kind,
    state,
    severity: candidate.severity,
    title: clip(candidate.title, TITLE_LIMIT),
    detail: clip(candidate.detail, TEXT_LIMIT),
    source: candidate.source,
    evidence: clip(evidence, EVIDENCE_LIMIT),
    occurredAt: candidate.occurredAt,
    ...(previousOccurredAt ? { previousOccurredAt } : {}),
    ...(candidate.connectionId ? { connectionId: candidate.connectionId } : {}),
    ...(candidate.connectionName ? { connectionName: candidate.connectionName } : {}),
    ...(candidate.eventId ? { eventId: candidate.eventId } : {})
  }
}

function sortItems(items: HandoverItem[]): HandoverItem[] {
  return [...items].sort(
    (a, b) => compareSeverity(a.severity, b.severity) || compareTimeDesc(a.occurredAt, b.occurredAt)
  )
}

function sortPending(items: HandoverPendingItem[]): HandoverPendingItem[] {
  return [...items].sort(
    (a, b) =>
      compareSeverity(a.severity, b.severity) || (b.ageMinutes ?? 0) - (a.ageMinutes ?? 0)
  )
}

interface InspectionCollection {
  current: Map<string, Candidate>
  previous: Map<string, PreviousCandidate>
  successByConnection: Map<string, string>
  attemptedConnections: Set<string>
  stats: HandoverInspectionStats
}

function runCandidates(run: ScheduledRunRecord): Candidate[] {
  const items: Candidate[] = []
  for (const item of run.items) {
    if (item.ok) continue
    items.push({
      id: `inspection-failed:${item.connectionId}`,
      kind: 'inspection-failure',
      severity: 'warning',
      title: `连接「${item.name}」巡检失败`,
      detail: item.error ?? '巡检执行失败，未获取到数据',
      source: 'inspection',
      evidence: `定时任务「${run.taskName}」· ${run.startedAt}`,
      occurredAt: run.startedAt,
      connectionId: item.connectionId,
      connectionName: item.name,
      repeat: 1
    })
  }

  for (const anomaly of run.analysis?.anomalies ?? []) {
    // 连接失败已由连接级条目覆盖，避免同一问题出现两次
    if (anomaly.kind === 'connection-failed') continue
    const target = anomaly.containerId ?? anomaly.id
    items.push({
      id: `inspection-anomaly:${anomaly.connectionId}:${target}`,
      kind: 'inspection-anomaly',
      severity: anomaly.severity,
      title: anomaly.title,
      detail: anomaly.detail,
      source: 'inspection',
      evidence: `定时任务「${run.taskName}」· ${run.startedAt} · 确定性识别`,
      occurredAt: run.startedAt,
      connectionId: anomaly.connectionId,
      connectionName: anomaly.connectionName,
      repeat: 1
    })
  }

  if (run.items.length === 0 && run.status !== 'success') {
    items.push({
      id: `inspection-run:${run.id}`,
      kind: 'inspection-failure',
      severity: 'warning',
      title: `巡检任务「${run.taskName}」未完成`,
      detail: run.message ?? `运行状态：${run.status}`,
      source: 'inspection',
      evidence: `运行记录 ${run.id} · ${run.startedAt}`,
      occurredAt: run.startedAt,
      repeat: 1
    })
  }

  return items
}

function collectInspection(
  runs: ScheduledRunRecord[],
  windows: BuildWindows
): InspectionCollection {
  const current = new Map<string, Candidate>()
  const previous = new Map<string, PreviousCandidate>()
  const successByConnection = new Map<string, string>()
  const attemptedConnections = new Set<string>()

  const currentRuns = runs.filter((run) => inWindow(run.startedAt, windows.start, windows.end))
  const previousRuns = runs.filter((run) =>
    inWindow(run.startedAt, windows.previousStart, windows.previousEnd)
  )

  for (const run of currentRuns) {
    for (const item of run.items) {
      attemptedConnections.add(item.connectionId)
      if (!item.ok) continue
      const existing = successByConnection.get(item.connectionId)
      if (!existing || compareTimeDesc(existing, run.startedAt) > 0) {
        successByConnection.set(item.connectionId, run.startedAt)
      }
    }
    for (const candidate of runCandidates(run)) {
      upsertCandidate(current, candidate)
    }
  }

  for (const run of previousRuns) {
    for (const candidate of runCandidates(run)) {
      const existing = previous.get(candidate.id)
      const occurredAt = existing && timeOf(existing.occurredAt) <= timeOf(candidate.occurredAt)
        ? existing.occurredAt
        : candidate.occurredAt
      previous.set(candidate.id, {
        occurredAt,
        title: candidate.title,
        kind: candidate.kind,
        connectionId: candidate.connectionId ?? '',
        connectionName: candidate.connectionName ?? ''
      })
    }
  }

  const failedRuns = (items: ScheduledRunRecord[]): number =>
    items.filter((run) => run.status === 'failed' || run.status === 'partial').length

  const stats: HandoverInspectionStats = {
    runs: currentRuns.length,
    failedRuns: failedRuns(currentRuns),
    connectionFailures: [...current.values()].filter((item) => item.kind === 'inspection-failure')
      .length,
    anomalies: [...current.values()].filter((item) => item.kind === 'inspection-anomaly').length,
    previousRuns: previousRuns.length,
    previousFailedRuns: failedRuns(previousRuns),
    previousConnectionFailures: [...previous.values()].filter(
      (item) => item.kind === 'inspection-failure'
    ).length,
    previousAnomalies: [...previous.values()].filter((item) => item.kind === 'inspection-anomaly')
      .length
  }

  return { current, previous, successByConnection, attemptedConnections, stats }
}

function collectFaults(
  events: FaultEventDetail[],
  windows: BuildWindows
): {
  fresh: Map<string, Candidate>
  ongoing: Map<string, Candidate>
  resolved: Map<string, Candidate>
  active: FaultEventDetail[]
  stats: HandoverFaultStats
} {
  const fresh = new Map<string, Candidate>()
  const ongoing = new Map<string, Candidate>()
  const resolved = new Map<string, Candidate>()
  const active: FaultEventDetail[] = []
  let added = 0
  let recovered = 0
  let previousAdded = 0

  for (const event of events) {
    const createdInCurrent = inWindow(event.createdAt, windows.start, windows.end)
    const updatedInCurrent = inWindow(event.updatedAt, windows.start, windows.end)
    if (createdInCurrent) added += 1
    if (inWindow(event.createdAt, windows.previousStart, windows.previousEnd)) previousAdded += 1

    if (ACTIVE_FAULT_STATUSES.has(event.status)) {
      active.push(event)
      const candidate: Candidate = {
        id: `fault:${event.id}`,
        kind: 'fault-event',
        severity: event.severity,
        title: `未结束故障：${event.title}`,
        detail: `状态：${FAULT_STATUS_LABEL[event.status]}${event.handover ? `；${event.handover}` : ''}`,
        source: 'fault',
        evidence: `故障事件 ${event.id} · 更新于 ${event.updatedAt}`,
        occurredAt: event.createdAt,
        connectionId: event.connectionId,
        connectionName: event.connectionName,
        eventId: event.id,
        repeat: 1
      }
      upsertCandidate(createdInCurrent ? fresh : ongoing, candidate)
      continue
    }

    if (event.status === 'recovered' && updatedInCurrent) {
      recovered += 1
      upsertCandidate(resolved, {
        id: `fault:${event.id}`,
        kind: 'fault-event',
        severity: 'info',
        title: `故障已恢复：${event.title}`,
        detail: event.verification.detail || event.conclusion || '验证通过，事件已恢复',
        source: 'fault',
        evidence: `故障事件 ${event.id} · 更新于 ${event.updatedAt}`,
        occurredAt: event.updatedAt,
        connectionId: event.connectionId,
        connectionName: event.connectionName,
        eventId: event.id,
        repeat: 1
      })
      continue
    }

    if ((event.status === 'failed' || event.status === 'stopped') && (createdInCurrent || updatedInCurrent)) {
      upsertCandidate(fresh, {
        id: `fault:${event.id}`,
        kind: 'fault-event',
        severity: event.severity === 'info' ? 'warning' : event.severity,
        title: `故障处理未完成：${event.title}`,
        detail: `状态：${FAULT_STATUS_LABEL[event.status]}${event.handover ? `；${event.handover}` : ''}`,
        source: 'fault',
        evidence: `故障事件 ${event.id} · 更新于 ${event.updatedAt}`,
        occurredAt: event.updatedAt,
        connectionId: event.connectionId,
        connectionName: event.connectionName,
        eventId: event.id,
        repeat: 1
      })
    }
  }

  return {
    fresh,
    ongoing,
    resolved,
    active,
    stats: { added, recovered, open: active.length, previousAdded }
  }
}

interface AlertGroup {
  key: string
  ruleName: string
  severity: FaultSeverity
  message: string
  count: number
  latestAt: string
  earliestAt: string
  connectionId?: string
  connectionName?: string
}

function groupAlerts(notifications: AlertNotification[]): Map<string, AlertGroup> {
  const groups = new Map<string, AlertGroup>()
  for (const item of notifications) {
    const target = item.connectionId ?? item.templateId
    const key = `alert:${item.ruleId}:${target}`
    const existing = groups.get(key)
    if (!existing) {
      groups.set(key, {
        key,
        ruleName: item.ruleName,
        severity: item.severity,
        message: item.message,
        count: 1,
        latestAt: item.createdAt,
        earliestAt: item.createdAt,
        ...(item.connectionId ? { connectionId: item.connectionId } : {}),
        ...(item.connectionName ? { connectionName: item.connectionName } : {})
      })
      continue
    }
    existing.count += 1
    existing.severity = maxSeverity(existing.severity, item.severity)
    if (compareTimeDesc(item.createdAt, existing.latestAt) <= 0) {
      existing.latestAt = item.createdAt
      existing.message = item.message
    }
    if (compareTimeDesc(item.createdAt, existing.earliestAt) > 0) {
      existing.earliestAt = item.createdAt
    }
  }
  return groups
}

function collectAlerts(
  notifications: AlertNotification[],
  windows: BuildWindows
): {
  current: Map<string, Candidate>
  previous: Map<string, string>
  unread: AlertNotification[]
  stats: HandoverAlertStats
} {
  const currentNotifications = notifications.filter((item) =>
    inWindow(item.createdAt, windows.start, windows.end)
  )
  const previousNotifications = notifications.filter((item) =>
    inWindow(item.createdAt, windows.previousStart, windows.previousEnd)
  )
  const current = new Map<string, Candidate>()
  for (const [key, group] of groupAlerts(currentNotifications)) {
    current.set(key, {
      id: key,
      kind: 'alert',
      severity: group.severity,
      title: `告警：${group.ruleName}`,
      detail: `${group.message}${group.count > 1 ? `（本周期 ${group.count} 条）` : ''}`,
      source: 'alert',
      evidence: `告警规则 ${group.key.split(':')[1] ?? '—'} · 最近 ${group.latestAt}`,
      occurredAt: group.latestAt,
      ...(group.connectionId ? { connectionId: group.connectionId } : {}),
      ...(group.connectionName ? { connectionName: group.connectionName } : {}),
      repeat: group.count
    })
  }

  const previous = new Map<string, string>()
  for (const [key, group] of groupAlerts(previousNotifications)) {
    previous.set(key, group.earliestAt)
  }

  return {
    current,
    previous,
    unread: notifications.filter((item) => !item.read),
    stats: {
      added: currentNotifications.length,
      unread: notifications.filter((item) => !item.read).length,
      previousAdded: previousNotifications.length
    }
  }
}

function collectReleases(
  releases: ReleaseRecord[],
  windows: BuildWindows,
  now: number
): {
  fresh: Map<string, Candidate>
  pending: HandoverPendingItem[]
  stats: HandoverReleaseStats
} {
  const current = releases.filter((record) => inWindow(record.startedAt, windows.start, windows.end))
  const previous = releases.filter((record) =>
    inWindow(record.startedAt, windows.previousStart, windows.previousEnd)
  )
  const fresh = new Map<string, Candidate>()
  const pending: HandoverPendingItem[] = []
  let failed = 0
  let observationFailed = 0

  for (const record of current) {
    const observation = record.observation ?? null
    const label = `${record.applicationName} ${record.imageTag}（${record.connectionName}）`
    const evidence = `发布记录 ${record.id} · ${record.env} · ${record.startedAt}`
    if (record.status === 'failed') {
      failed += 1
      upsertCandidate(fresh, {
        id: `release:${record.id}`,
        kind: 'release',
        severity: 'critical',
        title: `发布失败：${record.applicationName}`,
        detail: record.message || '发布执行失败，请查看发布记录',
        source: 'release',
        evidence,
        occurredAt: record.finishedAt ?? record.startedAt,
        connectionId: record.connectionId,
        connectionName: record.connectionName,
        repeat: 1
      })
    }
    if (observation?.status === 'failed') {
      observationFailed += 1
      upsertCandidate(fresh, {
        id: `release-observation:${record.id}`,
        kind: 'release',
        severity: 'critical',
        title: `发布后观察未通过：${record.applicationName}`,
        detail: `${observation.message || '观察未达标'}；建议：${
          observation.recommendation === 'rollback'
            ? '回滚'
            : observation.recommendation === 'manual'
              ? '转人工确认'
              : '无'
        }`,
        source: 'release',
        evidence,
        occurredAt: observation.finishedAt ?? record.finishedAt ?? record.startedAt,
        connectionId: record.connectionId,
        connectionName: record.connectionName,
        repeat: 1
      })
    } else if (observation?.status === 'interrupted') {
      observationFailed += 1
      upsertCandidate(fresh, {
        id: `release-observation:${record.id}`,
        kind: 'release',
        severity: 'warning',
        title: `发布观察中断：${record.applicationName}`,
        detail: observation.message || '观察过程中断，结果未知，需要人工确认',
        source: 'release',
        evidence,
        occurredAt: observation.finishedAt ?? record.finishedAt ?? record.startedAt,
        connectionId: record.connectionId,
        connectionName: record.connectionName,
        repeat: 1
      })
    }

    if (record.status === 'running' || observation?.status === 'running') {
      pending.push({
        id: `pending:release:${record.id}`,
        severity: 'info',
        title: `发布进行中：${record.applicationName}`,
        detail: `${label} · ${record.status === 'running' ? '正在发布' : '正在观察'}`,
        source: 'release',
        connectionId: record.connectionId,
        connectionName: record.connectionName,
        ...(ageMinutes(record.startedAt, now) !== undefined
          ? { ageMinutes: ageMinutes(record.startedAt, now) }
          : {})
      })
    }
  }

  return {
    fresh,
    pending,
    stats: {
      total: current.length,
      failed,
      observationFailed,
      previousTotal: previous.length
    }
  }
}

function ageMinutes(iso: string | null | undefined, now: number): number | undefined {
  const time = timeOf(iso)
  if (!Number.isFinite(time)) return undefined
  return Math.max(0, Math.floor((now - time) / 60_000))
}

function buildCoverage(
  connections: { id: string; name: string }[],
  attempted: Set<string>
): HandoverCoverage {
  const uncovered = connections
    .filter((item) => !attempted.has(item.id))
    .map((item) => item.name)
    .slice(0, MAX_HANDOVER_UNCOVERED)
  return {
    totalConnections: connections.length,
    inspectedConnections: connections.filter((item) => attempted.has(item.id)).length,
    uncovered
  }
}

function buildSources(
  input: HandoverBuildInput,
  counts: {
    currentRuns: number
    previousRuns: number
    events: number
    notifications: number
    releases: number
    faults: HandoverFaultStats
    alerts: HandoverAlertStats
    releaseStats: HandoverReleaseStats
  },
  collectedAt: string
): HandoverSourceSummary[] {
  const errors = input.sourceErrors ?? {}
  const make = (
    id: HandoverSourceId,
    status: HandoverSourceSummary['status'],
    detail: string
  ): HandoverSourceSummary => ({
    id,
    label: SOURCE_LABEL[id],
    status,
    detail,
    collectedAt,
    ...(errors[id] ? { error: clip(errors[id] ?? '', 300) } : {})
  })

  return (['inspection', 'fault', 'alert', 'release'] as HandoverSourceId[]).map((id) => {
    if (errors[id]) return make(id, 'failed', '采集失败')
    if (id === 'inspection') {
      const total = counts.currentRuns + counts.previousRuns
      return make(
        id,
        total === 0 ? 'empty' : 'ok',
        total === 0
          ? '本周期与上一周期均无定时巡检运行记录'
          : `本周期 ${counts.currentRuns} 次运行 / 上一周期 ${counts.previousRuns} 次`
      )
    }
    if (id === 'fault') {
      if (counts.events === 0) return make(id, 'empty', '没有故障事件记录')
      return make(
        id,
        'ok',
        `本周期新增 ${counts.faults.added} / 未结束 ${counts.faults.open} / 已恢复 ${counts.faults.recovered}`
      )
    }
    if (id === 'alert') {
      if (counts.notifications === 0) return make(id, 'empty', '没有告警通知记录')
      return make(id, 'ok', `本周期 ${counts.alerts.added} 条 / 未读 ${counts.alerts.unread} 条`)
    }
    if (counts.releases === 0) return make(id, 'empty', '没有发布记录')
    return make(
      id,
      'ok',
      `本周期 ${counts.releaseStats.total} 次发布 / 失败 ${counts.releaseStats.failed} / 观察异常 ${counts.releaseStats.observationFailed}`
    )
  })
}

function overallOf(
  sources: HandoverSourceSummary[],
  items: HandoverItem[],
  pending: HandoverPendingItem[],
  evidenceCount: number
): { overall: HandoverOverall; headline: string } {
  const failedSources = sources.filter((item) => item.status === 'failed')
  if (failedSources.length > 0) {
    return {
      overall: 'incomplete',
      headline: `采集不完整，不能判定为正常：${failedSources
        .map((item) => item.label)
        .join('、')}采集失败`
    }
  }
  if (evidenceCount === 0) {
    return {
      overall: 'incomplete',
      headline: '本周期与上一周期均无可用数据，数据不足，不能判定为正常'
    }
  }

  const severities = [...items.map((item) => item.severity), ...pending.map((item) => item.severity)]
  if (severities.includes('critical')) {
    return {
      overall: 'critical',
      headline: `发现 ${severities.filter((item) => item === 'critical').length} 项严重问题，需立即处理`
    }
  }
  if (severities.includes('warning')) {
    return {
      overall: 'attention',
      headline: `发现 ${severities.filter((item) => item === 'warning').length} 项需要关注的问题`
    }
  }
  const emptySources = sources.filter((item) => item.status === 'empty')
  return {
    overall: 'normal',
    headline:
      emptySources.length > 0
        ? `本周期未发现新增或持续异常；${emptySources
            .map((item) => item.label)
            .join('、')}无数据，结论仅基于可用记录`
        : '本周期未发现新增或持续异常，四类数据源采集正常'
  }
}

/** 聚合四类只读数据，生成交接班报告；纯函数，便于测试。 */
export function buildHandoverReport(input: HandoverBuildInput): HandoverReport {
  const periodHours = normalizeHandoverPeriod(input.periodHours)
  const now = input.now
  const windows: BuildWindows = {
    now,
    end: now,
    start: now - periodHours * HOUR_MS,
    previousStart: now - periodHours * HOUR_MS * 2,
    previousEnd: now - periodHours * HOUR_MS
  }
  const collectedAt = input.collectedAt ?? new Date(now).toISOString()

  const inspection = collectInspection(input.runs, windows)
  const faults = collectFaults(input.events, windows)
  const alerts = collectAlerts(input.notifications, windows)
  const releases = collectReleases(input.releases, windows, now)

  const newItems: HandoverItem[] = []
  const ongoingItems: HandoverItem[] = []
  const resolvedItems: HandoverItem[] = []
  const unconfirmedInspection: { id: string; previous: PreviousCandidate }[] = []

  for (const [id, candidate] of inspection.current) {
    const previous = inspection.previous.get(id)
    if (previous) {
      ongoingItems.push(toItem(candidate, 'ongoing', previous.occurredAt))
    } else {
      newItems.push(toItem(candidate, 'new'))
    }
  }
  for (const [id, previous] of inspection.previous) {
    if (inspection.current.has(id)) continue
    if (!previous.connectionId) continue
    const successAt = inspection.successByConnection.get(previous.connectionId)
    if (!successAt) {
      // 上一周期有问题、本周期没有成功巡检结果：既不能算持续，也不能算恢复
      unconfirmedInspection.push({ id, previous })
      continue
    }
    const detail =
      previous.kind === 'inspection-failure'
        ? '上一周期巡检失败，本周期同一连接已出现成功巡检'
        : '上一周期发现的异常在本周期成功巡检中未再出现'
    resolvedItems.push({
      id: `resolved:${id}`,
      kind: previous.kind,
      state: 'resolved',
      severity: 'info',
      title: previous.kind === 'inspection-failure' ? '巡检失败已恢复' : '异常已消失',
      detail,
      source: 'inspection',
      evidence: `本周期成功巡检 · ${successAt}`,
      occurredAt: successAt,
      connectionId: previous.connectionId,
      connectionName: previous.connectionName
    })
  }

  for (const candidate of faults.fresh.values()) newItems.push(toItem(candidate, 'new'))
  for (const candidate of faults.ongoing.values()) {
    ongoingItems.push(toItem(candidate, 'ongoing', candidate.occurredAt))
  }
  for (const candidate of faults.resolved.values()) resolvedItems.push(toItem(candidate, 'resolved'))

  for (const [key, candidate] of alerts.current) {
    const previousAt = alerts.previous.get(key)
    if (previousAt) {
      ongoingItems.push(toItem(candidate, 'ongoing', previousAt))
    } else {
      newItems.push(toItem(candidate, 'new'))
    }
  }

  for (const candidate of releases.fresh.values()) newItems.push(toItem(candidate, 'new'))

  const pending: HandoverPendingItem[] = [...releases.pending]
  const pendingKeys = new Set(pending.map((item) => item.id))
  const addPending = (item: HandoverPendingItem): void => {
    if (pendingKeys.has(item.id)) return
    pendingKeys.add(item.id)
    pending.push(item)
  }

  for (const event of faults.active) {
    const age = ageMinutes(event.createdAt, now)
    addPending({
      id: `pending:fault:${event.id}`,
      severity: event.severity,
      title: `未结束故障：${event.title}`,
      detail: `状态：${FAULT_STATUS_LABEL[event.status]}${event.handover ? `；${event.handover}` : ''}`,
      source: 'fault',
      connectionId: event.connectionId,
      connectionName: event.connectionName,
      ...(age !== undefined ? { ageMinutes: age } : {})
    })
  }

  for (const item of [...newItems, ...ongoingItems]) {
    if (item.source !== 'inspection' || item.severity === 'info') continue
    addPending({
      id: `pending:${item.id}`,
      severity: item.severity,
      title: item.title,
      detail: item.detail,
      source: item.source,
      ...(item.connectionId ? { connectionId: item.connectionId } : {}),
      ...(item.connectionName ? { connectionName: item.connectionName } : {}),
      ...(ageMinutes(item.occurredAt, now) !== undefined
        ? { ageMinutes: ageMinutes(item.occurredAt, now) }
        : {})
    })
  }

  for (const { id, previous } of unconfirmedInspection) {
    addPending({
      id: `pending:unconfirmed:${id}`,
      severity: 'warning',
      title: `未能确认恢复：${previous.title}`,
      detail: '上一周期存在该问题，本周期没有成功巡检结果，不能判定已恢复',
      source: 'inspection',
      connectionId: previous.connectionId,
      connectionName: previous.connectionName
    })
  }

  if (alerts.unread.length > 0) {
    const severity = alerts.unread.reduce<FaultSeverity>(
      (current, item) => maxSeverity(current, item.severity),
      'info'
    )
    addPending({
      id: 'pending:alert-unread',
      severity,
      title: `有 ${alerts.unread.length} 条未读告警通知`,
      detail: '请在「告警与通知」中确认处理状态',
      source: 'alert',
      ...(ageMinutes(alerts.unread[0]?.createdAt, now) !== undefined
        ? { ageMinutes: ageMinutes(alerts.unread[0]?.createdAt, now) }
        : {})
    })
  }

  const failedSourceIds = (Object.keys(input.sourceErrors ?? {}) as HandoverSourceId[]).filter(
    (id) => Boolean(input.sourceErrors?.[id])
  )
  for (const id of failedSourceIds) {
    addPending({
      id: `pending:source:${id}`,
      severity: 'warning',
      title: `数据源采集失败：${SOURCE_LABEL[id]}`,
      detail: clip(input.sourceErrors?.[id] ?? '', 300),
      source: id
    })
  }

  const sortedNew = sortItems(newItems).slice(0, MAX_HANDOVER_NEW_ITEMS)
  const sortedOngoing = sortItems(ongoingItems).slice(0, MAX_HANDOVER_ONGOING_ITEMS)
  const sortedResolved = sortItems(resolvedItems).slice(0, MAX_HANDOVER_RESOLVED_ITEMS)
  const sortedPending = sortPending(pending).slice(0, MAX_HANDOVER_PENDING_ITEMS)

  const sources = buildSources(
    input,
    {
      currentRuns: inspection.stats.runs,
      previousRuns: inspection.stats.previousRuns,
      events: input.events.length,
      notifications: input.notifications.length,
      releases: input.releases.length,
      faults: faults.stats,
      alerts: alerts.stats,
      releaseStats: releases.stats
    },
    collectedAt
  )

  const stats: HandoverStats = {
    inspection: inspection.stats,
    faults: faults.stats,
    alerts: alerts.stats,
    releases: releases.stats
  }

  const coverage = buildCoverage(input.connections, inspection.attemptedConnections)
  const evidenceCount =
    inspection.stats.runs +
    inspection.stats.previousRuns +
    input.events.length +
    input.notifications.length +
    input.releases.length
  const { overall, headline } = overallOf(
    sources,
    [...sortedNew, ...sortedOngoing],
    sortedPending,
    evidenceCount
  )

  return {
    generatedAt: collectedAt,
    periodHours,
    periodStart: new Date(windows.start).toISOString(),
    periodEnd: new Date(windows.end).toISOString(),
    previousStart: new Date(windows.previousStart).toISOString(),
    previousEnd: new Date(windows.previousEnd).toISOString(),
    overall,
    headline,
    sources,
    stats,
    coverage,
    newItems: sortedNew,
    ongoingItems: sortedOngoing,
    resolvedItems: sortedResolved,
    pendingItems: sortedPending
  }
}

const OVERALL_LABEL: Record<HandoverOverall, string> = {
  normal: '正常',
  attention: '需要关注',
  critical: '严重',
  incomplete: '采集不完整'
}

const SOURCE_STATUS_LABEL: Record<HandoverSourceSummary['status'], string> = {
  ok: '已采集',
  empty: '无数据',
  failed: '采集失败'
}

const SEVERITY_LABEL: Record<FaultSeverity, string> = {
  info: '提示',
  warning: '警告',
  critical: '严重'
}

function mdCell(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>')
}

function mdItems(title: string, items: HandoverItem[]): string[] {
  const lines = [`## ${title}（${items.length}）`, '']
  if (items.length === 0) {
    lines.push('无', '')
    return lines
  }
  for (const item of items) {
    lines.push(
      `- **[${SEVERITY_LABEL[item.severity]}] ${mdCell(item.title)}**：${mdCell(item.detail)}`,
      `  - 证据：${mdCell(item.evidence)}`,
      `  - 来源：${SOURCE_LABEL[item.source]} · 时间：${item.occurredAt}${
        item.previousOccurredAt ? ` · 上一周期首次：${item.previousOccurredAt}` : ''
      }`
    )
  }
  lines.push('')
  return lines
}

/** 导出用 Markdown；与界面同源，采集失败不得写成正常。 */
export function handoverToMarkdown(report: HandoverReport): string {
  const graph = report.graphEvidence
  const lines: string[] = [
    `# 交接班报告（${new Date(report.generatedAt).toLocaleString()}）`,
    '',
    `- 结论：**${OVERALL_LABEL[report.overall]}**`,
    `- 摘要：${report.headline}`,
    `- 周期：过去 ${report.periodHours} 小时（${report.periodStart} ~ ${report.periodEnd}）`,
    `- 对比周期：${report.previousStart} ~ ${report.previousEnd}`,
    '',
    ...(graph ? ['## Kubernetes 图谱证据', '', '采集时间 ' + new Date(graph.observedAt).toISOString(),
      '', '    ' + graph.summary.replace(/[\r\n]/g,' ').slice(0,3600), ''] : []),
    '## 数据源',
    '',
    '| 来源 | 状态 | 说明 | 采集时间 |',
    '|---|---|---|---|',
    ...report.sources.map(
      (item) =>
        `| ${item.label} | ${SOURCE_STATUS_LABEL[item.status]} | ${mdCell(
          item.error ? `${item.detail}：${item.error}` : item.detail
        )} | ${item.collectedAt} |`
    ),
    '',
    '## 周期对比',
    '',
    '| 指标 | 本周期 | 上一周期 |',
    '|---|---|---|',
    `| 巡检运行次数 | ${report.stats.inspection.runs} | ${report.stats.inspection.previousRuns} |`,
    `| 巡检失败运行 | ${report.stats.inspection.failedRuns} | ${report.stats.inspection.previousFailedRuns} |`,
    `| 连接级巡检失败 | ${report.stats.inspection.connectionFailures} | ${report.stats.inspection.previousConnectionFailures} |`,
    `| 巡检异常 | ${report.stats.inspection.anomalies} | ${report.stats.inspection.previousAnomalies} |`,
    `| 新增故障事件 | ${report.stats.faults.added} | ${report.stats.faults.previousAdded} |`,
    `| 未结束故障 | ${report.stats.faults.open} | — |`,
    `| 已恢复故障 | ${report.stats.faults.recovered} | — |`,
    `| 告警通知 | ${report.stats.alerts.added} | ${report.stats.alerts.previousAdded} |`,
    `| 未读告警 | ${report.stats.alerts.unread} | — |`,
    `| 发布次数 | ${report.stats.releases.total} | ${report.stats.releases.previousTotal} |`,
    `| 发布失败 | ${report.stats.releases.failed} | — |`,
    `| 观察失败或中断 | ${report.stats.releases.observationFailed} | — |`,
    '',
    '## 巡检覆盖',
    '',
    `- 连接总数：${report.coverage.totalConnections}`,
    `- 本周期已巡检：${report.coverage.inspectedConnections}`,
    `- 未覆盖：${report.coverage.uncovered.length > 0 ? report.coverage.uncovered.join('、') : '无'}`,
    '',
    ...mdItems('新增异常', report.newItems),
    ...mdItems('遗留问题', report.ongoingItems),
    ...mdItems('已恢复', report.resolvedItems)
  ]

  lines.push(`## 待处理项（${report.pendingItems.length}）`, '')
  if (report.pendingItems.length === 0) {
    lines.push('无', '')
  } else {
    for (const item of report.pendingItems) {
      lines.push(
        `- **[${SEVERITY_LABEL[item.severity]}] ${mdCell(item.title)}**：${mdCell(item.detail)}`,
        `  - 来源：${SOURCE_LABEL[item.source]}${
          item.connectionName ? ` · 连接：${item.connectionName}` : ''
        }${item.ageMinutes !== undefined ? ` · 已持续 ${item.ageMinutes} 分钟` : ''}`
      )
    }
    lines.push('')
  }

  lines.push(
    '---',
    '',
    '本报告由本地只读记录聚合生成，不执行巡检、诊断、恢复或发布；采集失败与数据不足均不等同于正常。'
  )
  return `${lines.join('\n').trimEnd()}\n`
}

/** 供服务层复用的错误摘要格式化。 */
export function handoverErrorMessage(error: unknown): string {
  return clip(errorMessage(error), 300)
}
