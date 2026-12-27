import { describe, expect, it } from 'vitest'
import type {
  AlertNotification,
  FaultEventDetail,
  FaultEventStatus,
  InspectionAnomaly,
  ReleaseObservationResult,
  ReleaseObservationStatus,
  ReleaseRecord,
  ReleaseStatus,
  ScheduledRunConnectionResult,
  ScheduledRunRecord
} from '../../shared/api'
import {
  DEFAULT_HANDOVER_PERIOD_HOURS,
  MAX_HANDOVER_PERIOD_HOURS,
  MIN_HANDOVER_PERIOD_HOURS,
  buildHandoverReport,
  handoverToMarkdown,
  normalizeHandoverPeriod,
  type HandoverBuildInput
} from './handover.model'

const NOW = Date.parse('2026-12-11T12:00:00.000Z')
const HOUR = 3_600_000
const at = (hoursAgo: number): string => new Date(NOW - hoursAgo * HOUR).toISOString()

const CONNECTIONS = [
  { id: 'conn-a', name: '主机 A', type: 'ssh' },
  { id: 'conn-b', name: '主机 B', type: 'ssh' }
]

function connectionItem(
  connectionId: string,
  ok: boolean,
  name = connectionId
): ScheduledRunConnectionResult {
  return {
    connectionId,
    name,
    ok,
    durationMs: 10,
    ...(ok ? {} : { error: 'permission denied' })
  }
}

function anomaly(connectionId: string, containerId = 'c1'): InspectionAnomaly {
  return {
    id: `${connectionId}:${containerId}:unhealthy`,
    connectionId,
    connectionName: connectionId,
    kind: 'container-health',
    severity: 'critical',
    title: `容器 ${containerId} 健康检查未通过`,
    detail: 'unhealthy',
    containerId,
    containerName: containerId
  }
}

function run(input: {
  id: string
  startedAt: string
  items?: ScheduledRunConnectionResult[]
  anomalies?: InspectionAnomaly[]
  status?: ScheduledRunRecord['status']
}): ScheduledRunRecord {
  const items = input.items ?? []
  return {
    id: input.id,
    taskId: 'task-1',
    taskName: '每日巡检',
    templateId: 'container-health',
    templateName: '容器健康巡检',
    trigger: 'schedule',
    status: input.status ?? (items.some((item) => !item.ok) ? 'partial' : 'success'),
    startedAt: input.startedAt,
    finishedAt: input.startedAt,
    durationMs: 100,
    attempts: 1,
    successCount: items.filter((item) => item.ok).length,
    failureCount: items.filter((item) => !item.ok).length,
    items,
    ...(input.anomalies
      ? {
          analysis: {
            status: 'ok' as const,
            summary: '',
            findings: [],
            recommendations: [],
            anomalies: input.anomalies,
            model: null,
            durationMs: 0
          }
        }
      : {})
  }
}

function fault(input: {
  id: string
  status: FaultEventStatus
  createdAt: string
  updatedAt?: string
  severity?: FaultEventDetail['severity']
  connectionId?: string
  title?: string
  handover?: string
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
    title: input.title ?? '容器异常',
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
    handover: input.handover ?? null,
    autoRecovered: false
  }
}

function notification(input: {
  id: string
  createdAt: string
  read?: boolean
  severity?: AlertNotification['severity']
}): AlertNotification {
  return {
    id: input.id,
    ruleId: 'rule-1',
    ruleName: '磁盘告警',
    severity: input.severity ?? 'warning',
    metric: 'diskPercent',
    operator: 'gt',
    threshold: 80,
    value: 91,
    connectionId: 'conn-a',
    connectionName: '主机 A',
    templateId: 'ssh-metrics',
    templateName: '主机指标',
    message: '磁盘使用率 91% 超过阈值 80%',
    createdAt: input.createdAt,
    read: input.read ?? false
  }
}

function observation(
  status: ReleaseObservationStatus,
  message = ''
): ReleaseObservationResult {
  return {
    status,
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
    errorRatePercent: null,
    latencyAvgMs: null,
    latencyMaxMs: null,
    errorLogHits: 0,
    errorLogMatches: [],
    warnings: [],
    recommendation: status === 'failed' ? 'rollback' : 'none',
    message
  }
}

function release(input: {
  id: string
  startedAt: string
  status?: ReleaseStatus
  observation?: ReleaseObservationResult | null
  connectionId?: string
}): ReleaseRecord {
  return {
    id: input.id,
    applicationId: 'app-1',
    applicationName: '订单服务',
    env: 'test',
    connectionId: input.connectionId ?? 'conn-a',
    connectionName: '主机 A',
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

function build(overrides: Partial<HandoverBuildInput> = {}) {
  return buildHandoverReport({
    now: NOW,
    periodHours: 24,
    runs: [],
    events: [],
    notifications: [],
    releases: [],
    connections: CONNECTIONS,
    ...overrides
  })
}

describe('normalizeHandoverPeriod', () => {
  it('非法值回退默认，越界收敛到 1–168', () => {
    expect(normalizeHandoverPeriod(undefined)).toBe(DEFAULT_HANDOVER_PERIOD_HOURS)
    expect(normalizeHandoverPeriod(Number.NaN)).toBe(DEFAULT_HANDOVER_PERIOD_HOURS)
    expect(normalizeHandoverPeriod(0)).toBe(MIN_HANDOVER_PERIOD_HOURS)
    expect(normalizeHandoverPeriod(999)).toBe(MAX_HANDOVER_PERIOD_HOURS)
    expect(normalizeHandoverPeriod(12.7)).toBe(12)
  })
})

describe('buildHandoverReport', () => {
  it('跨期重复的巡检失败标记为持续，仅本周期出现的标记为新增', () => {
    const report = build({
      runs: [
        run({
          id: 'cur',
          startedAt: at(1),
          items: [connectionItem('conn-a', false), connectionItem('conn-b', false)]
        }),
        run({ id: 'prev', startedAt: at(25), items: [connectionItem('conn-a', false)] })
      ]
    })

    expect(report.ongoingItems.map((item) => item.id)).toContain('inspection-failed:conn-a')
    expect(
      report.ongoingItems.find((item) => item.id === 'inspection-failed:conn-a')?.previousOccurredAt
    ).toBe(at(25))
    expect(report.newItems.map((item) => item.id)).toContain('inspection-failed:conn-b')
    expect(report.stats.inspection.connectionFailures).toBe(2)
    expect(report.stats.inspection.previousConnectionFailures).toBe(1)
    expect(report.overall).toBe('attention')
    expect(report.headline).toContain('需要关注')
  })

  it('只有本周期成功巡检才把上一周期失败标记为已恢复', () => {
    const report = build({
      runs: [
        run({ id: 'cur', startedAt: at(1), items: [connectionItem('conn-a', true)] }),
        run({ id: 'prev', startedAt: at(25), items: [connectionItem('conn-a', false)] })
      ]
    })

    const resolved = report.resolvedItems.find((item) => item.connectionId === 'conn-a')
    expect(resolved?.title).toBe('巡检失败已恢复')
    expect(report.pendingItems.some((item) => item.id.startsWith('pending:unconfirmed'))).toBe(
      false
    )
  })

  it('上一周期失败但本周期没有成功结果时进入待处理，不判定恢复', () => {
    const report = build({
      runs: [run({ id: 'prev', startedAt: at(25), items: [connectionItem('conn-a', false)] })]
    })

    expect(report.resolvedItems).toHaveLength(0)
    expect(report.pendingItems.some((item) => item.title.includes('未能确认恢复'))).toBe(true)
    expect(report.overall).toBe('attention')
  })

  it('容器异常按连接与容器聚合，成功后标记已恢复', () => {
    const current = build({
      runs: [
        run({
          id: 'cur',
          startedAt: at(1),
          items: [connectionItem('conn-a', true)],
          anomalies: [anomaly('conn-a')]
        })
      ]
    })
    expect(current.newItems.some((item) => item.kind === 'inspection-anomaly')).toBe(true)
    expect(current.overall).toBe('critical')

    const resolved = build({
      runs: [
        run({ id: 'cur', startedAt: at(1), items: [connectionItem('conn-a', true)] }),
        run({
          id: 'prev',
          startedAt: at(25),
          items: [connectionItem('conn-a', true)],
          anomalies: [anomaly('conn-a')]
        })
      ]
    })
    expect(resolved.resolvedItems.some((item) => item.kind === 'inspection-anomaly')).toBe(true)
  })

  it('未结束故障区分本周期新增与跨期持续，恢复事件进入已恢复', () => {
    const report = build({
      runs: [run({ id: 'cur', startedAt: at(1), items: [connectionItem('conn-a', true)] })],
      events: [
        fault({ id: 'f-new', status: 'open', createdAt: at(2), severity: 'critical' }),
        fault({ id: 'f-old', status: 'diagnosing', createdAt: at(40) }),
        fault({ id: 'f-ok', status: 'recovered', createdAt: at(3), updatedAt: at(1) })
      ]
    })

    expect(report.newItems.some((item) => item.eventId === 'f-new')).toBe(true)
    expect(report.ongoingItems.some((item) => item.eventId === 'f-old')).toBe(true)
    expect(report.resolvedItems.some((item) => item.eventId === 'f-ok')).toBe(true)
    expect(report.pendingItems.filter((item) => item.source === 'fault')).toHaveLength(2)
    expect(report.overall).toBe('critical')
  })

  it('重复告警按规则与目标聚合，未读告警进入待处理', () => {
    const report = build({
      runs: [run({ id: 'cur', startedAt: at(1), items: [connectionItem('conn-a', true)] })],
      notifications: [
        notification({ id: 'n1', createdAt: at(3) }),
        notification({ id: 'n2', createdAt: at(2), severity: 'critical' }),
        notification({ id: 'n0', createdAt: at(30), read: true })
      ]
    })

    const ongoing = report.ongoingItems.filter((item) => item.kind === 'alert')
    expect(ongoing).toHaveLength(1)
    expect(ongoing[0].evidence).toContain('本周期 2 次')
    expect(report.pendingItems.find((item) => item.id === 'pending:alert-unread')).toBeDefined()
    expect(report.pendingItems.find((item) => item.id === 'pending:alert-unread')?.title).toContain(
      '2 条'
    )
  })

  it('发布失败、观察失败与进行中观察分别归类', () => {
    const report = build({
      runs: [run({ id: 'cur', startedAt: at(1), items: [connectionItem('conn-a', true)] })],
      releases: [
        release({ id: 'rel-1', startedAt: at(2), status: 'failed' }),
        release({ id: 'rel-2', startedAt: at(3), observation: observation('failed', '错误率超限') }),
        release({ id: 'rel-3', startedAt: at(4), status: 'running', observation: observation('running') })
      ]
    })

    expect(report.newItems.filter((item) => item.kind === 'release')).toHaveLength(2)
    expect(report.pendingItems.some((item) => item.id === 'pending:release:rel-3')).toBe(true)
    expect(report.stats.releases.observationFailed).toBe(1)
  })

  it('任一来源采集失败时整体为采集不完整', () => {
    const report = build({
      runs: [run({ id: 'cur', startedAt: at(1), items: [connectionItem('conn-a', true)] })],
      sourceErrors: { release: '读取 releases.json 失败' }
    })

    expect(report.overall).toBe('incomplete')
    expect(report.headline).toContain('采集不完整')
    expect(report.sources.find((item) => item.id === 'release')).toMatchObject({
      status: 'failed',
      error: '读取 releases.json 失败'
    })
    expect(report.pendingItems.some((item) => item.id === 'pending:source:release')).toBe(true)
  })

  it('没有任何数据时不判定为正常', () => {
    const report = build()
    expect(report.overall).toBe('incomplete')
    expect(report.headline).toContain('数据不足')
  })

  it('仅有成功巡检且无异常时为正常', () => {
    const report = build({
      runs: [run({ id: 'cur', startedAt: at(1), items: [connectionItem('conn-a', true)] })]
    })
    expect(report.overall).toBe('normal')
    expect(report.newItems).toHaveLength(0)
    expect(report.ongoingItems).toHaveLength(0)
    expect(report.coverage).toMatchObject({ totalConnections: 2, inspectedConnections: 1 })
    expect(report.coverage.uncovered).toEqual(['主机 B'])
  })

  it('部分来源无数据时保持正常结论但明确数据缺口', () => {
    const report = build({
      runs: [run({ id: 'cur', startedAt: at(1), items: [connectionItem('conn-a', true)] })]
    })
    expect(report.overall).toBe('normal')
    expect(report.headline).toContain('无数据')
    expect(report.headline).not.toContain('四类数据源采集正常')
  })

  it('Markdown 包含来源、对比、分区与只读声明', () => {
    const report = build({
      runs: [run({ id: 'cur', startedAt: at(1), items: [connectionItem('conn-a', false)] })]
    })
    const markdown = handoverToMarkdown(report)
    expect(markdown).not.toContain('图谱证据')
    const withGraph = handoverToMarkdown({...report,graphEvidence:{
      clusterId:'c',nodeId:'n',observedAt:0,summary:'{"clusterId":"c","nodeId":"n"}'
    }})
    expect(withGraph).toContain('## Kubernetes 图谱证据')
    expect(withGraph).toContain('"nodeId":"n"')
    expect(markdown).toContain('## 数据源')
    expect(markdown).toContain('## 周期对比')
    expect(markdown).toContain('## 新增异常')
    expect(markdown).toContain('## 待处理项')
    expect(markdown).toContain('采集失败与数据不足均不等同于正常')
  })
})
