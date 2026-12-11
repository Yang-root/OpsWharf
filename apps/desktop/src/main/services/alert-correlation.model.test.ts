import { describe, expect, it } from 'vitest'
import type {
  AlertNotification,
  FaultEventDetail,
  FaultEventStatus,
  ReleaseObservationResult,
  ReleaseRecord,
  ReleaseStatus
} from '../../shared/api'
import {
  DEFAULT_LOOKBACK_HOURS,
  DEFAULT_WINDOW_MINUTES,
  MAX_CORRELATION_EVENTS,
  MAX_LOOKBACK_HOURS,
  MAX_WINDOW_MINUTES,
  MIN_LOOKBACK_HOURS,
  MIN_WINDOW_MINUTES,
  buildAlertCorrelationReport,
  groupAlertNotifications,
  normalizeAlertCorrelationQuery,
  resolveAlertCorrelationPriority,
  type AlertCorrelationBuildInput
} from './alert-correlation.model'

const NOW = Date.parse('2026-12-11T12:00:00.000Z')
const HOUR = 3_600_000
const MINUTE = 60_000
const at = (hoursAgo: number): string => new Date(NOW - hoursAgo * HOUR).toISOString()
const ago = (minutes: number): string => new Date(NOW - minutes * MINUTE).toISOString()

function notification(input: {
  id: string
  createdAt: string
  ruleId?: string
  ruleName?: string
  connectionId?: string | null
  severity?: AlertNotification['severity']
  value?: number
  read?: boolean
}): AlertNotification {
  const connectionId = input.connectionId === undefined ? 'conn-a' : input.connectionId
  return {
    id: input.id,
    ruleId: input.ruleId ?? 'rule-1',
    ruleName: input.ruleName ?? '磁盘告警',
    severity: input.severity ?? 'warning',
    metric: 'diskPercent',
    operator: 'gt',
    threshold: 80,
    value: input.value ?? 91,
    ...(connectionId === null
      ? {}
      : { connectionId, connectionName: connectionId === 'conn-b' ? '主机 B' : '主机 A' }),
    templateId: 'ssh-metrics',
    templateName: '主机指标',
    message: `磁盘使用率 ${input.value ?? 91}% 超过阈值 80%`,
    createdAt: input.createdAt,
    read: input.read ?? false
  }
}

function fault(input: {
  id: string
  status: FaultEventStatus
  createdAt: string
  updatedAt?: string
  connectionId?: string
  severity?: FaultEventDetail['severity']
}): FaultEventDetail {
  const connectionId = input.connectionId ?? 'conn-a'
  return {
    id: input.id,
    connectionId,
    connectionName: connectionId === 'conn-b' ? '主机 B' : '主机 A',
    env: 'test',
    source: 'inspection',
    status: input.status,
    severity: input.severity ?? 'warning',
    title: '容器异常',
    targetContainerId: 'c1',
    targetContainerName: 'web',
    project: 'demo',
    policyId: null,
    createdAt: input.createdAt,
    updatedAt: input.updatedAt ?? input.createdAt,
    conclusion: '',
    evidence: [],
    findings: [],
    timeline: [],
    plan: null,
    verification: {
      windowMs: 0,
      intervalMs: 0,
      attempts: 0,
      lastProbeAt: null,
      result: null,
      detail: ''
    },
    approvalId: null,
    handover: null,
    autoRecovered: false
  }
}

function observationFailed(): ReleaseObservationResult {
  return {
    status: 'failed',
    config: {
      enabled: true,
      windowSec: 300,
      intervalSec: 15,
      httpUrl: '',
      maxErrorRatePercent: 5,
      maxLatencyMs: 2000,
      errorKeywords: []
    },
    startedAt: null,
    finishedAt: null,
    samples: [],
    errorRatePercent: 20,
    latencyAvgMs: null,
    latencyMaxMs: null,
    errorLogHits: 0,
    errorLogMatches: [],
    warnings: [],
    recommendation: 'rollback',
    message: '错误率超阈值'
  }
}

function release(input: {
  id: string
  startedAt: string
  status?: ReleaseStatus
  observation?: ReleaseObservationResult | null
  connectionId?: string
}): ReleaseRecord {
  const connectionId = input.connectionId ?? 'conn-a'
  return {
    id: input.id,
    applicationId: 'app-1',
    applicationName: '订单服务',
    env: 'test',
    connectionId,
    connectionName: connectionId === 'conn-b' ? '主机 B' : '主机 A',
    project: 'demo',
    imageTag: 'v1.0.0',
    deployId: 'deploy-1',
    deployVersion: 1,
    status: input.status ?? 'succeeded',
    healthStatus: 'passed',
    rollbackOf: null,
    promotionOf: null,
    planId: null,
    planBatchIndex: null,
    ticketId: null,
    imageDigests: [],
    observation: input.observation ?? null,
    trigger: 'ui',
    autoRollback: false,
    message: input.status === 'failed' ? '健康检查失败' : '',
    startedAt: input.startedAt,
    finishedAt: input.startedAt
  }
}

function build(overrides: Partial<AlertCorrelationBuildInput> = {}) {
  return buildAlertCorrelationReport({
    now: NOW,
    lookbackHours: 24,
    windowMinutes: 30,
    notifications: [],
    faultEvents: [],
    releases: [],
    ...overrides
  })
}

describe('normalizeAlertCorrelationQuery', () => {
  it('缺省与越界参数收敛到允许范围', () => {
    expect(normalizeAlertCorrelationQuery(undefined)).toEqual({
      lookbackHours: DEFAULT_LOOKBACK_HOURS,
      windowMinutes: DEFAULT_WINDOW_MINUTES
    })
    expect(normalizeAlertCorrelationQuery({ lookbackHours: 0, windowMinutes: 1 })).toEqual({
      lookbackHours: MIN_LOOKBACK_HOURS,
      windowMinutes: MIN_WINDOW_MINUTES
    })
    expect(normalizeAlertCorrelationQuery({ lookbackHours: 10_000, windowMinutes: 10_000 })).toEqual({
      lookbackHours: MAX_LOOKBACK_HOURS,
      windowMinutes: MAX_WINDOW_MINUTES
    })
  })
})

describe('groupAlertNotifications', () => {
  it('同规则同目标在窗口内合并，超出窗口另起一组', () => {
    const groups = groupAlertNotifications(
      [
        notification({ id: 'n1', createdAt: ago(50) }),
        notification({ id: 'n2', createdAt: ago(40) }),
        notification({ id: 'n3', createdAt: ago(5) })
      ],
      30
    )
    expect(groups.map((group) => group.map((item) => item.id))).toEqual([['n1', 'n2'], ['n3']])
  })

  it('不同规则或不同连接不合并', () => {
    const groups = groupAlertNotifications(
      [
        notification({ id: 'n1', createdAt: ago(10) }),
        notification({ id: 'n2', createdAt: ago(10), ruleId: 'rule-2' }),
        notification({ id: 'n3', createdAt: ago(10), connectionId: 'conn-b' })
      ],
      30
    )
    expect(groups).toHaveLength(3)
  })
})

describe('resolveAlertCorrelationPriority', () => {
  it('按级别、重复与关联结果给出 P0–P3', () => {
    const base = { count: 1, activeFaults: 0, failedReleases: 0, faults: 0, releases: 0 }
    expect(resolveAlertCorrelationPriority({ ...base, severity: 'warning' })).toBe('P3')
    expect(resolveAlertCorrelationPriority({ ...base, severity: 'warning', count: 3 })).toBe('P2')
    expect(resolveAlertCorrelationPriority({ ...base, severity: 'warning', releases: 1 })).toBe('P2')
    expect(resolveAlertCorrelationPriority({ ...base, severity: 'critical' })).toBe('P1')
    expect(resolveAlertCorrelationPriority({ ...base, severity: 'critical', activeFaults: 1 })).toBe(
      'P0'
    )
    expect(resolveAlertCorrelationPriority({ ...base, severity: 'critical', failedReleases: 1 })).toBe(
      'P0'
    )
  })
})

describe('buildAlertCorrelationReport', () => {
  it('重复告警聚合成一个事件并保留全部原始通知', () => {
    const report = build({
      notifications: [
        notification({ id: 'n1', createdAt: ago(40), value: 85, read: true }),
        notification({ id: 'n2', createdAt: ago(35), value: 91 }),
        notification({ id: 'n3', createdAt: ago(30), value: 95 })
      ]
    })

    expect(report.events).toHaveLength(1)
    const event = report.events[0]
    expect(event.count).toBe(3)
    expect(event.notifications.map((item) => item.id)).toEqual(['n1', 'n2', 'n3'])
    expect(event.notifications.map((item) => item.value)).toEqual([85, 91, 95])
    expect(event.message).toContain('95')
    expect(event.independent).toBe(false)
    expect(report.stats).toMatchObject({
      notifications: 3,
      events: 1,
      deduped: 2,
      independent: 0,
      correlated: 1
    })
    expect(report.headline).toContain('3 条告警合并为 1 个事件')
  })

  it('窗口外与不同规则的新告警分别成为独立事件', () => {
    const report = build({
      notifications: [
        notification({ id: 'n1', createdAt: ago(120) }),
        notification({ id: 'n2', createdAt: ago(10) }),
        notification({ id: 'n3', createdAt: ago(10), ruleId: 'rule-2', ruleName: '内存告警' })
      ]
    })

    expect(report.events).toHaveLength(3)
    expect(report.events.every((item) => item.independent)).toBe(true)
    expect(report.stats.independent).toBe(3)
    expect(report.stats.deduped).toBe(0)
  })

  it('关联同连接未结束故障与近期发布，并提升优先级', () => {
    const report = build({
      notifications: [
        notification({ id: 'n1', createdAt: ago(20), severity: 'critical' }),
        notification({ id: 'n2', createdAt: ago(15), severity: 'critical' })
      ],
      faultEvents: [
        fault({ id: 'f1', status: 'diagnosing', createdAt: ago(60), updatedAt: ago(5) }),
        fault({ id: 'f2', status: 'recovered', createdAt: ago(90), updatedAt: ago(70) }),
        fault({ id: 'f3', status: 'open', createdAt: ago(60), connectionId: 'conn-b' })
      ],
      releases: [
        release({ id: 'r1', startedAt: ago(45), status: 'failed' }),
        release({ id: 'r2', startedAt: ago(400) })
      ]
    })

    const event = report.events[0]
    expect(event.priority).toBe('P0')
    expect(event.faults.map((item) => item.id)).toEqual(['f1'])
    expect(event.releases.map((item) => item.id)).toEqual(['r1'])
    expect(event.releases[0].failed).toBe(true)
    expect(event.impact).toContain('关联 1 个未结束故障')
    expect(event.impact).toContain('1 次失败')
    expect(report.stats).toMatchObject({ activeFaults: 1, failedReleases: 1, p0: 1 })
  })

  it('发布后观察失败也计入失败发布', () => {
    const report = build({
      notifications: [notification({ id: 'n1', createdAt: ago(10), severity: 'critical' })],
      releases: [release({ id: 'r1', startedAt: ago(30), observation: observationFailed() })]
    })

    expect(report.events[0].priority).toBe('P0')
    expect(report.stats.failedReleases).toBe(1)
  })

  it('未绑定连接的通知不关联资源并显式说明', () => {
    const report = build({
      notifications: [notification({ id: 'n1', createdAt: ago(10), connectionId: null })],
      faultEvents: [fault({ id: 'f1', status: 'open', createdAt: ago(20) })],
      releases: [release({ id: 'r1', startedAt: ago(20) })]
    })

    const event = report.events[0]
    expect(event.connectionId).toBeUndefined()
    expect(event.faults).toHaveLength(0)
    expect(event.releases).toHaveLength(0)
    expect(event.notes.join('')).toContain('未绑定连接')
    expect(event.independent).toBe(true)
  })

  it('回看窗口外的通知不参与分析', () => {
    const report = build({
      notifications: [
        notification({ id: 'old', createdAt: at(30) }),
        notification({ id: 'new', createdAt: ago(5) })
      ]
    })

    expect(report.stats.notifications).toBe(1)
    expect(report.events[0].notifications.map((item) => item.id)).toEqual(['new'])
  })

  it('通知读取失败时结论为无法判断，不表述为无告警', () => {
    const report = build({ sourceErrors: { notifications: '读取 notifications.json 失败' } })

    expect(report.sources.find((item) => item.id === 'notifications')).toMatchObject({
      status: 'failed'
    })
    expect(report.headline).toContain('无法判断是否存在告警')
    expect(report.headline).not.toContain('没有告警通知')
  })

  it('故障或发布读取失败时标注关联不完整', () => {
    const report = build({
      notifications: [notification({ id: 'n1', createdAt: ago(5), severity: 'critical' })],
      sourceErrors: { fault: '读取 fault-events.json 失败' }
    })

    expect(report.headline).toContain('故障事件采集失败')
    expect(report.sources.find((item) => item.id === 'fault')?.status).toBe('failed')
  })

  it('没有通知时明确说明未执行聚合', () => {
    const report = build()

    expect(report.events).toHaveLength(0)
    expect(report.stats.notifications).toBe(0)
    expect(report.headline).toContain('没有告警通知')
    expect(report.sources.find((item) => item.id === 'notifications')?.status).toBe('empty')
  })

  it('事件按优先级排序并受上限约束', () => {
    const notifications = Array.from({ length: MAX_CORRELATION_EVENTS + 5 }, (_, index) =>
      notification({
        id: `n${index}`,
        createdAt: ago(60 + index),
        ruleId: `rule-${index}`,
        severity: index === MAX_CORRELATION_EVENTS + 4 ? 'critical' : 'warning'
      })
    )
    const report = build({ notifications })

    expect(report.events).toHaveLength(MAX_CORRELATION_EVENTS)
    expect(report.truncated).toBe(true)
    expect(report.stats.events).toBe(MAX_CORRELATION_EVENTS + 5)
    expect(report.events[0].severity).toBe('critical')
  })
})
