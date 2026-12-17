import { describe, expect, it } from 'vitest'
import type { DiagnosisStep, SshMetrics } from '../../shared/api'
import {
  triageReason,
  LONG_QUERY_SECONDS,
  buildConclusion,
  evaluateFindings,
  extractLogSignals,
  extractMetricsSignals,
  extractQuerySignals,
  formatDuration,
  matchLogLines,
  splitLogLines
} from './diagnosis.model'
import { DIAGNOSIS_STEP_IDS } from './diagnosis-templates'

function step(
  id: string,
  signals?: Record<string, number>,
  status: DiagnosisStep['status'] = 'ok'
): DiagnosisStep {
  return {
    id,
    title: id,
    kind: 'sql',
    connectionId: 'c1',
    connectionName: 'db-prod',
    status,
    durationMs: 10,
    summary: '',
    ...(signals ? { signals } : {})
  }
}

function metrics(patch: Partial<SshMetrics> = {}): SshMetrics {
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
    ...patch
  }
}

describe('日志解析', () => {
  it('按行拆分并保留最近 maxLines 行', () => {
    const raw = 'a\r\n\r\nb\nc\n'
    expect(splitLogLines(raw)).toEqual({ lines: ['a', 'b', 'c'], totalLines: 3, truncated: false })
    expect(splitLogLines(raw, 2)).toMatchObject({ lines: ['b', 'c'], truncated: true })
  })

  it('系统日志匹配错误关键字，认证日志匹配登录失败', () => {
    const lines = [
      'kernel: Out of memory: Killed process 123',
      'systemd[1]: Started session',
      'sshd[2]: Failed password for root from 1.2.3.4'
    ]
    expect(matchLogLines('system', lines)).toHaveLength(1)
    expect(matchLogLines('auth', lines)).toHaveLength(1)
  })

  it('日志信号按来源统计', () => {
    const lines = ['error one', 'ok', 'fatal two']
    expect(extractLogSignals('system', lines)).toEqual({ logLineCount: 3, logErrorCount: 2 })
    expect(extractLogSignals('auth', lines)).toEqual({ logLineCount: 3, authFailureCount: 0 })
  })
})

describe('主机指标信号', () => {
  it('计算内存、磁盘百分比与每核负载', () => {
    const signals = extractMetricsSignals(
      metrics({
        load1: 3,
        cpuCount: 2,
        memoryUsed: 8,
        memoryTotal: 10,
        diskUsed: 9,
        diskTotal: 10,
        uptimeSeconds: 100
      })
    )
    expect(signals).toEqual({
      load1: 3,
      loadPerCpu: 1.5,
      memoryPercent: 80,
      diskPercent: 90,
      hostUptimeSeconds: 100
    })
  })

  it('缺失值与非法分母不产生信号', () => {
    expect(extractMetricsSignals(metrics({ memoryUsed: 10, memoryTotal: 0 }))).toEqual({})
  })
})

describe('SQL 结果信号', () => {
  it('解析 MySQL SHOW GLOBAL STATUS', () => {
    const signals = extractQuerySignals(
      DIAGNOSIS_STEP_IDS.dbStatus,
      'mysql',
      ['Variable_name', 'Value'],
      [
        ['Uptime', '120'],
        ['Threads_connected', '80'],
        ['Threads_running', '3'],
        ['Slow_queries', '7']
      ]
    )
    expect(signals).toEqual({
      dbUptimeSeconds: 120,
      threadsConnected: 80,
      threadsRunning: 3,
      slowQueries: 7
    })
  })

  it('解析 PostgreSQL 状态并计算连接使用率', () => {
    const signals = extractQuerySignals(
      DIAGNOSIS_STEP_IDS.dbStatus,
      'postgres',
      ['max_connections', 'current_connections', 'active_connections', 'uptime_seconds'],
      [['100', '80', '5', '600']]
    )
    expect(signals).toEqual({
      maxConnections: 100,
      currentConnections: 80,
      connectionPercent: 80,
      activeCount: 5,
      dbUptimeSeconds: 600
    })
  })

  it('MySQL 连接容量计算使用率', () => {
    expect(
      extractQuerySignals(
        DIAGNOSIS_STEP_IDS.dbCapacity,
        'mysql',
        ['max_connections', 'current_connections'],
        [[200, 50]]
      )
    ).toEqual({ maxConnections: 200, currentConnections: 50, connectionPercent: 25 })
  })

  it('统计活动会话与长查询', () => {
    const signals = extractQuerySignals(
      DIAGNOSIS_STEP_IDS.dbActivity,
      'mysql',
      ['ID', 'duration_seconds'],
      [
        [1, 1],
        [2, LONG_QUERY_SECONDS],
        [3, 30]
      ]
    )
    expect(signals).toEqual({ activeCount: 3, longQueryCount: 2 })
  })

  it('锁等待按结果行数统计', () => {
    expect(
      extractQuerySignals(DIAGNOSIS_STEP_IDS.dbLocks, 'postgres', ['pid'], [[1], [2]])
    ).toEqual({ lockWaitCount: 2 })
  })
})

describe('阈值判定', () => {
  it('内存使用率达到警告与严重阈值分别生成发现', () => {
    const warning = evaluateFindings([step('s1', { memoryPercent: 80 })])
    expect(warning).toHaveLength(1)
    expect(warning[0]).toMatchObject({
      severity: 'warning',
      title: '主机内存使用率偏高',
      evidenceStepIds: ['s1']
    })

    const critical = evaluateFindings([step('s1', { memoryPercent: 90 })])
    expect(critical[0]).toMatchObject({
      severity: 'critical',
      title: '主机内存使用率过高'
    })
  })

  it('磁盘、负载、认证失败、日志错误、连接使用率、长查询、锁等待均可命中', () => {
    const steps = [
      step('disk', { diskPercent: 95 }),
      step('load', { loadPerCpu: 1.2 }),
      step('auth', { authFailureCount: 6 }),
      step('log', { logErrorCount: 60 }),
      step('conn', { connectionPercent: 91 }),
      step('query', { longQueryCount: 5 }),
      step('lock', { lockWaitCount: 1 })
    ]
    const findings = evaluateFindings(steps)
    expect(findings.map((item) => item.severity)).toEqual([
      'critical',
      'critical',
      'critical',
      'critical',
      'warning',
      'warning',
      'warning'
    ])
    expect(findings.every((item) => item.evidenceStepIds.length === 1)).toBe(true)
  })

  it('未达到阈值不生成发现', () => {
    expect(evaluateFindings([step('s1', { memoryPercent: 79.9 })])).toHaveLength(0)
    expect(evaluateFindings([step('s1', { longQueryCount: 0 })])).toHaveLength(0)
  })

  it('运行时长过短生成提示级发现', () => {
    const findings = evaluateFindings([step('up', { dbUptimeSeconds: 120 })])
    expect(findings[0]).toMatchObject({ severity: 'info', title: '数据库近期重启' })
    expect(findings[0].detail).toContain('2 分钟')
  })

  it('发现按严重级别排序', () => {
    const findings = evaluateFindings([
      step('info', { hostUptimeSeconds: 10 }),
      step('warn', { memoryPercent: 85 }),
      step('critical', { diskPercent: 92 })
    ])
    expect(findings.map((item) => item.severity)).toEqual(['critical', 'warning', 'info'])
  })
})

describe('结论生成', () => {
  it('无发现且采集成功时输出未发现明显异常', () => {
    const steps = [step('a'), step('b')]
    expect(buildConclusion([], steps)).toBe('未发现明显异常；共采集 2 项证据。')
  })

  it('包含严重与警告数量及标题', () => {
    const findings = evaluateFindings([
      step('mem', { memoryPercent: 95 }),
      step('lock', { lockWaitCount: 2 })
    ])
    const conclusion = buildConclusion(findings, [step('mem', { memoryPercent: 95 }), step('lock')])
    expect(conclusion).toContain('发现 1 个严重问题、1 个警告')
    expect(conclusion).toContain('主机内存使用率过高')
    expect(conclusion).toContain('共采集 2 项证据')
  })

  it('存在提示但没有严重 / 警告时单独说明', () => {
    const findings = evaluateFindings([step('up', { dbUptimeSeconds: 60 })])
    expect(buildConclusion(findings, [step('up', { dbUptimeSeconds: 60 })])).toContain(
      '未发现严重异常，存在 1 条提示'
    )
  })

  it('全部失败时不声称正常', () => {
    const steps = [step('a', undefined, 'error'), step('b', undefined, 'skipped')]
    expect(buildConclusion([], steps)).toContain('未能采集到有效证据')
  })

  it('部分失败会在结论中提示未能采集数量', () => {
    const steps = [step('a'), step('b', undefined, 'error')]
    expect(buildConclusion([], steps)).toBe('未发现明显异常；共采集 1 项证据，1 项未能采集。')
  })

  it('格式化运行时长', () => {
    expect(formatDuration(30)).toBe('30 秒')
    expect(formatDuration(120)).toBe('2 分钟')
    expect(formatDuration(3660)).toBe('1 小时 1 分钟')
  })
})

describe('按证据追加检查', () => {
  const ids = DIAGNOSIS_STEP_IDS
  const host: DiagnosisStep = { ...step(ids.sshMetrics, { loadPerCpu: 0.4 }), kind: 'ssh-metrics' }
  const db = step(ids.dbStatus, { connectionPercent: 40 })
  it('正常时不读取日志和会话正文', () => {
    expect(triageReason(ids.systemLog, [host, db])).toBeNull()
    expect(triageReason(ids.dbActivity, [host, db])).toBeNull()
  })
  it('只追加与异常相关的证据', () => {
    const lock = step(ids.dbLocks, { lockWaitCount: 2 })
    expect(triageReason(ids.dbActivity, [host, db, lock])).toContain('锁等待')
    expect(triageReason(ids.systemLog, [host, db, lock])).toBeNull()
    expect(triageReason(ids.dbActivity, [step(ids.dbCapacity, { connectionPercent: 76 })])).toContain('连接')
  })
  it('主机过载同时核对会话，采集失败不误判正常', () => {
    const busy = { ...host, signals: { loadPerCpu: 2 } }
    expect(triageReason(ids.systemLog, [busy])).toContain('负载')
    expect(triageReason(ids.dbActivity, [busy, db])).toContain('负载')
    expect(triageReason(ids.dbActivity, [step(ids.dbStatus, undefined, 'error')])).toContain('不完整')
  })
})
