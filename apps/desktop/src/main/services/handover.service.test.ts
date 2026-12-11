import { describe, expect, it } from 'vitest'
import type {
  AlertNotification,
  FaultEventDetail,
  ReleaseRecord,
  ScheduledRunConnectionResult,
  ScheduledRunRecord
} from '../../shared/api'
import { generateHandoverReport, type HandoverDeps } from './handover.service'

const NOW = Date.parse('2026-12-11T12:00:00.000Z')
const HOUR = 3_600_000
const at = (hoursAgo: number): string => new Date(NOW - hoursAgo * HOUR).toISOString()

function connectionItem(connectionId: string, ok: boolean): ScheduledRunConnectionResult {
  return {
    connectionId,
    name: connectionId,
    ok,
    durationMs: 10,
    ...(ok ? {} : { error: 'permission denied' })
  }
}

function run(id: string, items: ScheduledRunConnectionResult[]): ScheduledRunRecord {
  return {
    id,
    taskId: 'task-1',
    taskName: '每日巡检',
    templateId: 'container-health',
    templateName: '容器健康巡检',
    trigger: 'schedule',
    status: items.some((item) => !item.ok) ? 'partial' : 'success',
    startedAt: at(1),
    finishedAt: at(1),
    durationMs: 10,
    attempts: 1,
    successCount: items.filter((item) => item.ok).length,
    failureCount: items.filter((item) => !item.ok).length,
    items
  }
}

function deps(overrides: Partial<HandoverDeps> = {}): HandoverDeps {
  return {
    listRuns: async () => [],
    listEvents: async () => [] as FaultEventDetail[],
    listNotifications: async () => [] as AlertNotification[],
    listReleases: async () => [] as ReleaseRecord[],
    listConnections: async () => [
      { id: 'conn-a', name: '主机 A', type: 'ssh' },
      { id: 'conn-b', name: '主机 B', type: 'ssh' }
    ],
    now: () => NOW,
    ...overrides
  }
}

describe('generateHandoverReport', () => {
  it('单一来源失败时保留其他来源并标记采集不完整', async () => {
    const report = await generateHandoverReport(
      { periodHours: 24 },
      {
        deps: deps({
          listRuns: async () => [run('cur', [connectionItem('conn-a', false)])],
          listReleases: async () => {
            throw new Error('读取 releases.json 失败')
          }
        })
      }
    )

    expect(report.overall).toBe('incomplete')
    expect(report.sources.find((item) => item.id === 'release')).toMatchObject({
      status: 'failed'
    })
    expect(report.sources.find((item) => item.id === 'release')?.error).toContain(
      '读取 releases.json 失败'
    )
    expect(report.newItems.some((item) => item.connectionId === 'conn-a')).toBe(true)
    expect(report.pendingItems.some((item) => item.id === 'pending:source:release')).toBe(true)
  })

  it('scope 在采集层裁剪，统计与明细一致', async () => {
    const report = await generateHandoverReport(
      { periodHours: 24 },
      {
        deps: deps({
          listRuns: async () => [
            run('cur', [connectionItem('conn-a', false), connectionItem('conn-b', false)])
          ]
        }),
        scope: new Set(['conn-a'])
      }
    )

    expect(report.stats.inspection.connectionFailures).toBe(1)
    expect(report.stats.inspection.runs).toBe(1)
    expect(report.newItems.map((item) => item.connectionId)).toEqual(['conn-a'])
    expect(report.coverage.totalConnections).toBe(1)
  })

  it('scope 外或无连接归属的通知不进入报告', async () => {
    const scoped: AlertNotification = {
      id: 'n1',
      ruleId: 'rule-1',
      ruleName: '磁盘告警',
      severity: 'warning',
      metric: 'diskPercent',
      operator: 'gt',
      threshold: 80,
      value: 91,
      connectionId: 'conn-b',
      connectionName: '主机 B',
      templateId: 'ssh-metrics',
      templateName: '主机指标',
      message: '磁盘告警',
      createdAt: at(1),
      read: false
    }
    const global: AlertNotification = {
      id: 'n2',
      ruleId: 'rule-global',
      ruleName: '模板告警',
      severity: 'warning',
      metric: 'rowCount',
      operator: 'gt',
      threshold: 10,
      value: 20,
      templateId: 'ssh-metrics',
      templateName: '主机指标',
      message: '模板级告警',
      createdAt: at(1),
      read: false
    }

    const report = await generateHandoverReport(
      { periodHours: 24 },
      {
        deps: deps({
          listRuns: async () => [run('cur', [connectionItem('conn-a', true)])],
          listNotifications: async () => [scoped, global]
        }),
        scope: new Set(['conn-a'])
      }
    )

    expect(report.stats.alerts.added).toBe(0)
    expect(report.sources.find((item) => item.id === 'alert')?.status).toBe('empty')
  })

  it('周期参数越界时收敛到上限', async () => {
    const report = await generateHandoverReport(
      { periodHours: 999 },
      { deps: deps({ listRuns: async () => [run('cur', [connectionItem('conn-a', true)])] }) }
    )
    expect(report.periodHours).toBe(168)
  })
})
