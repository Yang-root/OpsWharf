import { describe, expect, it } from 'vitest'
import type { AlertNotification, FaultEventDetail, ReleaseRecord } from '../../shared/api'
import { analyzeAlertCorrelations, type AlertCorrelationDeps } from './alert-correlation.service'

const NOW = Date.parse('2026-12-11T12:00:00.000Z')
const MINUTE = 60_000
const ago = (minutes: number): string => new Date(NOW - minutes * MINUTE).toISOString()

function notification(input: {
  id: string
  connectionId?: string
  createdAt: string
}): AlertNotification {
  return {
    id: input.id,
    ruleId: 'rule-1',
    ruleName: '磁盘告警',
    severity: 'warning',
    metric: 'diskPercent',
    operator: 'gt',
    threshold: 80,
    value: 91,
    ...(input.connectionId
      ? { connectionId: input.connectionId, connectionName: input.connectionId }
      : {}),
    templateId: 'ssh-metrics',
    templateName: '主机指标',
    message: '磁盘使用率 91% 超过阈值 80%',
    createdAt: input.createdAt,
    read: false
  }
}

function deps(overrides: Partial<AlertCorrelationDeps> = {}): AlertCorrelationDeps {
  return {
    listNotifications: async () => [],
    listFaultEvents: async () => [] as FaultEventDetail[],
    listReleases: async () => [] as ReleaseRecord[],
    now: () => NOW,
    ...overrides
  }
}

describe('analyzeAlertCorrelations', () => {
  it('使用默认参数聚合并返回报告', async () => {
    const report = await analyzeAlertCorrelations(
      {},
      {
        deps: deps({
          listNotifications: async () => [
            notification({ id: 'n1', connectionId: 'conn-a', createdAt: ago(10) }),
            notification({ id: 'n2', connectionId: 'conn-a', createdAt: ago(5) })
          ]
        })
      }
    )

    expect(report.lookbackHours).toBe(24)
    expect(report.windowMinutes).toBe(30)
    expect(report.stats.events).toBe(1)
    expect(report.events[0].notifications).toHaveLength(2)
  })

  it('单一来源失败仍返回其他来源并标记采集失败', async () => {
    const report = await analyzeAlertCorrelations(
      {},
      {
        deps: deps({
          listNotifications: async () => {
            throw new Error('读取 notifications.json 失败')
          }
        })
      }
    )

    expect(report.sources.find((item) => item.id === 'notifications')).toMatchObject({
      status: 'failed'
    })
    expect(report.headline).toContain('无法判断是否存在告警')
  })

  it('scope 过滤事件、故障与发布，并排除未绑定连接的通知', async () => {
    const report = await analyzeAlertCorrelations(
      {},
      {
        deps: deps({
          listNotifications: async () => [
            notification({ id: 'a', connectionId: 'conn-a', createdAt: ago(5) }),
            notification({ id: 'b', connectionId: 'conn-b', createdAt: ago(5) }),
            notification({ id: 'c', createdAt: ago(5) })
          ],
          listFaultEvents: async () => [
            {
              id: 'f1',
              connectionId: 'conn-a',
              status: 'open'
            } as FaultEventDetail
          ],
          listReleases: async () => [
            { id: 'r1', connectionId: 'conn-b', startedAt: ago(10) } as ReleaseRecord
          ]
        }),
        scope: new Set(['conn-a'])
      }
    )

    expect(report.stats.notifications).toBe(1)
    expect(report.events.every((item) => item.connectionId === 'conn-a')).toBe(true)
    expect(report.sources.find((item) => item.id === 'fault')?.detail).toContain('1 个故障事件')
    expect(report.sources.find((item) => item.id === 'release')?.status).toBe('empty')
  })
})
