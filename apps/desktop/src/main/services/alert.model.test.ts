import { describe, expect, it } from 'vitest'
import type { AlertRuleInput, InspectionReportItem, SshMetrics } from '../../shared/api'
import {
  applyAlertCooldown,
  buildAlertNotification,
  compareAlertValue,
  evaluateAlertRules,
  normalizeAlertRuleInput,
  pruneAlertCooldowns,
  resolveAlertMetricValue,
  type AlertHit,
  type AlertRuleLike,
  type AlertRunContext
} from './alert.model'

const VALID_INPUT: AlertRuleInput = {
  name: '内存过高',
  templateId: 'ssh-host-metrics',
  connectionIds: ['c1'],
  metric: 'memoryPercent',
  operator: 'gt',
  threshold: 85,
  cooldownMinutes: 15,
  severity: 'warning',
  enabled: true
}

function makeRule(overrides: Partial<AlertRuleLike> = {}): AlertRuleLike {
  return {
    id: 'rule-1',
    name: '内存过高',
    templateId: 'ssh-host-metrics',
    connectionIds: [],
    metric: 'memoryPercent',
    operator: 'gt',
    threshold: 85,
    cooldownMinutes: 15,
    severity: 'warning',
    enabled: true,
    ...overrides
  }
}

function makeMetrics(overrides: Partial<SshMetrics> = {}): SshMetrics {
  return {
    load1: null,
    load5: null,
    load15: null,
    cpuCount: null,
    memoryUsed: null,
    memoryTotal: null,
    diskUsed: null,
    diskTotal: null,
    uptimeSeconds: null,
    netRxBytes: null,
    netTxBytes: null,
    ...overrides
  }
}

function makeReportItem(
  connectionId: string,
  metrics: Partial<SshMetrics> = {},
  overrides: Partial<InspectionReportItem> = {}
): InspectionReportItem {
  return {
    connectionId,
    name: `主机-${connectionId}`,
    type: 'ssh',
    ok: true,
    durationMs: 5,
    metrics: makeMetrics(metrics),
    ...overrides
  }
}

function makeContext(overrides: Partial<AlertRunContext> = {}): AlertRunContext {
  return {
    taskId: 'task-1',
    taskName: '每日巡检',
    templateId: 'ssh-host-metrics',
    templateName: '主机资源指标',
    runId: 'run-1',
    connectionIds: ['c1', 'c2'],
    items: [
      { connectionId: 'c1', name: '主机-c1', ok: true, durationMs: 5 },
      { connectionId: 'c2', name: '主机-c2', ok: true, durationMs: 5 }
    ],
    reportItems: [
      makeReportItem('c1', { memoryUsed: 90, memoryTotal: 100 }),
      makeReportItem('c2', { memoryUsed: 10, memoryTotal: 100 })
    ],
    ...overrides
  }
}

describe('规则入参归一化', () => {
  it('去空格、去重连接并保留枚举字段', () => {
    const normalized = normalizeAlertRuleInput(
      {
        ...VALID_INPUT,
        name: '  内存过高  ',
        templateId: ' ssh-host-metrics ',
        connectionIds: ['c1', 'c1', '', 'c2']
      },
      'ssh'
    )
    expect(normalized.name).toBe('内存过高')
    expect(normalized.templateId).toBe('ssh-host-metrics')
    expect(normalized.connectionIds).toEqual(['c1', 'c2'])
    expect(normalized.metric).toBe('memoryPercent')
    expect(normalized.threshold).toBe(85)
  })

  it('拒绝空名称、超长名称与空模板', () => {
    expect(() => normalizeAlertRuleInput({ ...VALID_INPUT, name: '  ' }, 'ssh')).toThrow(
      '规则名称不能为空'
    )
    expect(() =>
      normalizeAlertRuleInput({ ...VALID_INPUT, name: 'a'.repeat(41) }, 'ssh')
    ).toThrow('规则名称最多 40 个字符')
    expect(() => normalizeAlertRuleInput({ ...VALID_INPUT, templateId: ' ' }, 'ssh')).toThrow(
      '请选择巡检模板'
    )
  })

  it('拒绝与模板类型不匹配的指标', () => {
    expect(() =>
      normalizeAlertRuleInput({ ...VALID_INPUT, metric: 'rowCount' }, 'ssh')
    ).toThrow('指标「结果行数」不适用于该模板类型')
    expect(() =>
      normalizeAlertRuleInput({ ...VALID_INPUT, metric: 'memoryPercent' }, 'mysql')
    ).toThrow('指标「内存使用率」不适用于该模板类型')
  })

  it('拒绝非法比较符、严重级别与阈值', () => {
    expect(() =>
      normalizeAlertRuleInput({ ...VALID_INPUT, operator: 'eq' as never }, 'ssh')
    ).toThrow('比较符无效')
    expect(() =>
      normalizeAlertRuleInput({ ...VALID_INPUT, severity: 'info' as never }, 'ssh')
    ).toThrow('严重级别无效')
    expect(() => normalizeAlertRuleInput({ ...VALID_INPUT, threshold: Number.NaN }, 'ssh')).toThrow(
      '阈值需为有效数字'
    )
    expect(() => normalizeAlertRuleInput({ ...VALID_INPUT, threshold: 2e9 }, 'ssh')).toThrow(
      '阈值超出允许范围'
    )
  })

  it('拒绝越界冷却与超过 10 个连接', () => {
    expect(() => normalizeAlertRuleInput({ ...VALID_INPUT, cooldownMinutes: -1 }, 'ssh')).toThrow(
      '冷却时间需为 0–1440 的整数分钟'
    )
    expect(() => normalizeAlertRuleInput({ ...VALID_INPUT, cooldownMinutes: 1.5 }, 'ssh')).toThrow()
    const ids = Array.from({ length: 11 }, (_, index) => `c${index}`)
    expect(() => normalizeAlertRuleInput({ ...VALID_INPUT, connectionIds: ids }, 'ssh')).toThrow(
      '单条规则最多 10 个连接'
    )
  })
})

describe('阈值比较', () => {
  it('支持大于 / 大于等于 / 小于 / 小于等于', () => {
    expect(compareAlertValue(86, 'gt', 85)).toBe(true)
    expect(compareAlertValue(85, 'gt', 85)).toBe(false)
    expect(compareAlertValue(85, 'gte', 85)).toBe(true)
    expect(compareAlertValue(84, 'lt', 85)).toBe(true)
    expect(compareAlertValue(85, 'lt', 85)).toBe(false)
    expect(compareAlertValue(85, 'lte', 85)).toBe(true)
  })
})

describe('连接级指标取值', () => {
  it('计算内存 / 磁盘百分比与负载', () => {
    const item = makeReportItem('c1', {
      memoryUsed: 75,
      memoryTotal: 200,
      diskUsed: 30,
      diskTotal: 120,
      load1: 3,
      cpuCount: 4
    })
    expect(resolveAlertMetricValue('memoryPercent', item)).toBeCloseTo(37.5)
    expect(resolveAlertMetricValue('diskPercent', item)).toBeCloseTo(25)
    expect(resolveAlertMetricValue('load1', item)).toBe(3)
    expect(resolveAlertMetricValue('loadPerCpu', item)).toBe(0.75)
  })

  it('数据缺失或分母为 0 时返回 null', () => {
    expect(resolveAlertMetricValue('memoryPercent', makeReportItem('c1'))).toBeNull()
    expect(
      resolveAlertMetricValue(
        'memoryPercent',
        makeReportItem('c1', { memoryUsed: 1, memoryTotal: 0 })
      )
    ).toBeNull()
    expect(
      resolveAlertMetricValue('loadPerCpu', makeReportItem('c1', { load1: 1, cpuCount: 0 }))
    ).toBeNull()
    expect(resolveAlertMetricValue('diskPercent', makeReportItem('c1'))).toBeNull()
  })

  it('结果行数优先取 SQL rowCount，其次 Redis 行数', () => {
    const queryItem = makeReportItem('c1', {}, {
      type: 'mysql',
      metrics: undefined,
      query: { columns: ['a'], rows: [['1']], rowCount: 120, truncated: true }
    })
    expect(resolveAlertMetricValue('rowCount', queryItem)).toBe(120)

    const redisItem = makeReportItem('c1', {}, {
      type: 'redis',
      metrics: undefined,
      redis: { columns: ['指标', '值'], rows: [['a', '1'], ['b', '2']] }
    })
    expect(resolveAlertMetricValue('rowCount', redisItem)).toBe(2)
    expect(resolveAlertMetricValue('rowCount', makeReportItem('c1'))).toBeNull()
  })
})

describe('运行后规则评估', () => {
  it('跳过未启用与模板不一致的规则', () => {
    const context = makeContext()
    expect(evaluateAlertRules([makeRule({ enabled: false })], context)).toEqual([])
    expect(evaluateAlertRules([makeRule({ templateId: 'mysql-activity' })], context)).toEqual([])
  })

  it('连接级指标命中范围内超阈值的连接', () => {
    const hits = evaluateAlertRules([makeRule()], makeContext())
    expect(hits).toHaveLength(1)
    expect(hits[0]).toMatchObject({
      value: 90,
      connectionId: 'c1',
      connectionName: '主机-c1',
      cooldownKey: 'rule-1:c1'
    })
  })

  it('范围外连接不评估、交集为空跳过', () => {
    const hits = evaluateAlertRules(
      [makeRule({ connectionIds: ['c2', 'c3'] })],
      makeContext()
    )
    expect(hits).toEqual([])

    const scoped = evaluateAlertRules(
      [makeRule({ connectionIds: ['c1'] })],
      makeContext()
    )
    expect(scoped).toHaveLength(1)
    expect(scoped[0].connectionId).toBe('c1')
  })

  it('只评估成功且指标完整的连接', () => {
    const context = makeContext({
      reportItems: [
        makeReportItem('c1', { memoryUsed: 90, memoryTotal: 100 }, { ok: false }),
        makeReportItem('c2', {})
      ]
    })
    expect(evaluateAlertRules([makeRule()], context)).toEqual([])
  })

  it('失败连接数按规则范围内统计并产生运行级候选', () => {
    const context = makeContext({
      items: [
        { connectionId: 'c1', name: '主机-c1', ok: false, durationMs: 5, error: 'timeout' },
        { connectionId: 'c2', name: '主机-c2', ok: true, durationMs: 5 }
      ]
    })
    const rule = makeRule({
      metric: 'runFailureCount',
      operator: 'gte',
      threshold: 1,
      connectionIds: ['c1', 'c2']
    })
    const hits = evaluateAlertRules([rule], context)
    expect(hits).toHaveLength(1)
    expect(hits[0].value).toBe(1)
    expect(hits[0].connectionId).toBeUndefined()
    expect(hits[0].cooldownKey).toBe('rule-1:*')

    expect(evaluateAlertRules([rule], { ...context, items: [context.items[1]] })).toEqual([])
  })

  it('批次级失败按目标连接数计入失败', () => {
    const rule = makeRule({ metric: 'runFailureCount', operator: 'gt', threshold: 0 })
    const context = makeContext({
      items: [],
      reportItems: undefined,
      batchFailure: true,
      connectionIds: ['c1', 'c2']
    })
    const hits = evaluateAlertRules([rule], context)
    expect(hits).toHaveLength(1)
    expect(hits[0].value).toBe(2)
  })
})

describe('冷却过滤', () => {
  it('首次命中记录冷却，冷却期内抑制，过期后恢复', () => {
    const hits: AlertHit[] = [
      { rule: makeRule(), value: 90, connectionId: 'c1', connectionName: '主机-c1', cooldownKey: 'rule-1:c1' }
    ]
    const start = new Date('2026-11-28T10:00:00.000Z')
    const first = applyAlertCooldown(hits, {}, start)
    expect(first.hits).toHaveLength(1)
    expect(first.cooldowns['rule-1:c1']).toBe(start.toISOString())

    const within = applyAlertCooldown(hits, first.cooldowns, new Date('2026-11-28T10:10:00.000Z'))
    expect(within.hits).toEqual([])

    const expired = applyAlertCooldown(hits, first.cooldowns, new Date('2026-11-28T10:20:00.000Z'))
    expect(expired.hits).toHaveLength(1)
    expect(expired.cooldowns['rule-1:c1']).toBe('2026-11-28T10:20:00.000Z')
  })

  it('冷却为 0 时每次都通知且不记录冷却', () => {
    const hits: AlertHit[] = [
      { rule: makeRule({ cooldownMinutes: 0 }), value: 90, cooldownKey: 'rule-1:c1' }
    ]
    const first = applyAlertCooldown(hits, {}, new Date('2026-11-28T10:00:00.000Z'))
    expect(first.hits).toHaveLength(1)
    expect(first.cooldowns).toEqual({})

    const second = applyAlertCooldown(hits, first.cooldowns, new Date('2026-11-28T10:01:00.000Z'))
    expect(second.hits).toHaveLength(1)
  })
})

describe('冷却状态清理', () => {
  it('删除未知规则、过期与非法时间的键', () => {
    const now = new Date('2026-11-28T12:00:00.000Z')
    const pruned = pruneAlertCooldowns(
      {
        'rule-1:c1': '2026-11-28T11:00:00.000Z',
        'rule-1:c2': '2026-11-25T11:00:00.000Z',
        'rule-2:c1': '2026-11-28T11:00:00.000Z',
        'bad-key': '2026-11-28T11:00:00.000Z',
        'rule-1:c3': 'not-a-date'
      },
      new Set(['rule-1']),
      now
    )
    expect(pruned).toEqual({ 'rule-1:c1': '2026-11-28T11:00:00.000Z' })
  })
})

describe('通知构造', () => {
  it('保留规则快照与任务运行关联，生成可读消息', () => {
    const hits = evaluateAlertRules([makeRule()], makeContext())
    const notification = buildAlertNotification(
      hits[0],
      makeContext(),
      'notification-1',
      '2026-11-28T10:00:00.000Z'
    )
    expect(notification).toMatchObject({
      id: 'notification-1',
      ruleId: 'rule-1',
      ruleName: '内存过高',
      severity: 'warning',
      metric: 'memoryPercent',
      operator: 'gt',
      threshold: 85,
      value: 90,
      connectionId: 'c1',
      connectionName: '主机-c1',
      taskId: 'task-1',
      taskName: '每日巡检',
      runId: 'run-1',
      templateId: 'ssh-host-metrics',
      templateName: '主机资源指标',
      createdAt: '2026-11-28T10:00:00.000Z',
      read: false
    })
    expect(notification.message).toBe('「主机-c1」内存使用率 90% > 85%')
  })

  it('运行级通知使用任务名与失败连接数', () => {
    const rule = makeRule({ metric: 'runFailureCount', operator: 'gt', threshold: 1 })
    const context = makeContext({
      items: [
        { connectionId: 'c1', name: '主机-c1', ok: false, durationMs: 5 },
        { connectionId: 'c2', name: '主机-c2', ok: false, durationMs: 5 }
      ]
    })
    const hits = evaluateAlertRules([rule], context)
    const notification = buildAlertNotification(
      hits[0],
      context,
      'notification-2',
      '2026-11-28T10:00:00.000Z'
    )
    expect(notification.connectionId).toBeUndefined()
    expect(notification.message).toBe('「每日巡检」本次运行失败连接数 2 > 1')
  })
})
