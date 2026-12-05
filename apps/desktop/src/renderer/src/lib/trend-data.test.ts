import { describe, expect, it } from 'vitest'
import type { AlertNotification, ScheduledRunRecord } from '@shared/api'
import {
  DEFAULT_TREND_DAYS,
  buildAlertTrend,
  buildRunTrend,
  buildTrendLabels,
  parseTrendDays
} from './trend-data'

function localIso(year: number, month: number, day: number, hour = 9): string {
  return new Date(year, month - 1, day, hour).toISOString()
}

function run(
  status: ScheduledRunRecord['status'],
  startedAt: string
): ScheduledRunRecord {
  return {
    id: `run-${status}-${startedAt}`,
    taskId: 'task-1',
    taskName: '巡检',
    templateId: 'mysql-basic',
    templateName: 'MySQL 基础巡检',
    trigger: 'schedule',
    status,
    startedAt,
    finishedAt: startedAt,
    durationMs: 10,
    attempts: 1,
    successCount: status === 'success' ? 1 : 0,
    failureCount: status === 'failed' ? 1 : 0,
    items: []
  }
}

function notification(
  severity: AlertNotification['severity'],
  createdAt: string
): AlertNotification {
  return {
    id: `alert-${severity}-${createdAt}`,
    ruleId: 'rule-1',
    ruleName: '失败告警',
    severity,
    metric: 'runFailureCount',
    operator: 'gte',
    threshold: 1,
    value: 1,
    templateId: 'mysql-basic',
    templateName: 'MySQL 基础巡检',
    message: '触发阈值',
    createdAt,
    read: false
  }
}

describe('buildTrendLabels', () => {
  it('生成 7 天本地标签，最旧在前、今天在右', () => {
    const now = new Date(2026, 2, 5, 12)
    expect(buildTrendLabels(7, now)).toEqual([
      '2/27',
      '2/28',
      '3/1',
      '3/2',
      '3/3',
      '3/4',
      '3/5'
    ])
  })

  it('支持 14 / 30 天长度', () => {
    const now = new Date(2026, 2, 5, 12)
    expect(buildTrendLabels(14, now)).toHaveLength(14)
    expect(buildTrendLabels(30, now)).toHaveLength(30)
  })
})

describe('buildRunTrend', () => {
  it('按状态分桶并计算成功率，忽略范围外与非法时间', () => {
    const now = new Date(2026, 2, 5, 12)
    const trend = buildRunTrend(
      [
        run('success', localIso(2026, 3, 5)),
        run('failed', localIso(2026, 3, 5)),
        run('partial', localIso(2026, 3, 5)),
        run('skipped', localIso(2026, 3, 4)),
        run('success', localIso(2026, 2, 20)),
        run('success', 'not-a-date')
      ],
      7,
      now
    )

    expect(trend.labels).toHaveLength(7)
    expect(trend.total).toBe(4)
    expect(trend.success).toBe(1)
    expect(trend.failed).toBe(2)
    expect(trend.skipped).toBe(1)
    expect(trend.successRate).toBe(25)
    expect(trend.series.map((item) => item.key)).toEqual([
      'success',
      'partial',
      'failed',
      'skipped'
    ])
    expect(trend.series[0].values[6]).toBe(1)
    expect(trend.series[1].values[6]).toBe(1)
    expect(trend.series[2].values[6]).toBe(1)
    expect(trend.series[3].values[5]).toBe(1)
  })

  it('无记录时返回完整 0 序列', () => {
    const trend = buildRunTrend([], 7, new Date(2026, 2, 5, 12))
    expect(trend.total).toBe(0)
    expect(trend.successRate).toBe(0)
    expect(trend.series).toHaveLength(4)
    expect(trend.series.every((item) => item.values.every((value) => value === 0))).toBe(true)
  })
})

describe('buildAlertTrend', () => {
  it('按级别分桶并忽略范围外记录', () => {
    const now = new Date(2026, 2, 5, 12)
    const trend = buildAlertTrend(
      [
        notification('warning', localIso(2026, 3, 5, 8)),
        notification('warning', localIso(2026, 3, 5, 10)),
        notification('critical', localIso(2026, 3, 4, 8)),
        notification('critical', localIso(2026, 2, 1, 8))
      ],
      7,
      now
    )

    expect(trend.total).toBe(3)
    expect(trend.warning).toBe(2)
    expect(trend.critical).toBe(1)
    expect(trend.series.map((item) => item.key)).toEqual(['warning', 'critical'])
    expect(trend.series[0].values[6]).toBe(2)
    expect(trend.series[1].values[5]).toBe(1)
  })
})

describe('parseTrendDays', () => {
  it('仅接受 7 / 14 / 30', () => {
    expect(parseTrendDays(14)).toBe(14)
    expect(parseTrendDays('30')).toBe(30)
    expect(parseTrendDays(9)).toBe(DEFAULT_TREND_DAYS)
    expect(parseTrendDays(null)).toBe(DEFAULT_TREND_DAYS)
  })
})
