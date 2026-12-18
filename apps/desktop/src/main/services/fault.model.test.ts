import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import type { FaultEventDetail, FaultPolicyInput } from '../../shared/api'
import {
  assertFaultHealth,
  assertFaultPolicyInput,
  assertFaultPolicyTargets,
  assertFaultTransition,
  computeFaultEvidenceHash,
  evaluateFaultFindings,
  faultCooldownUntil,
  faultPolicyRemainingToday,
  isActiveFaultStatus,
  isTerminalFaultStatus,
  looksStatefulImage,
  markPolicyTriggered,
  normalizePolicyCounter,
  policyAllowsAutoRecover,
  sortFaultEvents,
  toFaultEventSummary,
  type StoredFaultPolicy
} from './fault.model'

function policy(overrides: Partial<StoredFaultPolicy> = {}): StoredFaultPolicy {
  return {
    id: 'policy-1',
    connectionId: 'conn-ssh-1',
    connectionName: 'D3 Docker',
    env: 'test',
    enabled: true,
    targets: [{ containerId: 'abc123', containerName: 'app-1' }],
    health: { type: 'compose', intervalSec: 30, failureThreshold: 3, windowSec: 60, pollSec: 3 },
    autoRecover: true,
    cooldownMin: 10,
    maxPerDay: 3,
    prodAutoConfirmedAt: null,
    lastTriggeredAt: null,
    usedToday: 0,
    updatedAt: '2026-01-01T00:00:00.000Z',
    counterDate: '2026-01-01',
    ...overrides
  }
}

function detail(overrides: Partial<FaultEventDetail> = {}): FaultEventDetail {
  return {
    id: 'event-1',
    connectionId: 'conn-ssh-1',
    connectionName: 'D3 Docker',
    env: 'test',
    source: 'manual',
    status: 'open',
    severity: 'warning',
    title: '服务异常',
    targetContainerId: 'abc123',
    targetContainerName: 'app-1',
    project: 'shop',
    policyId: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    conclusion: '',
    evidence: [],
    findings: [],
    timeline: [],
    plan: null,
    verification: {
      windowMs: 60_000,
      intervalMs: 3_000,
      attempts: 0,
      lastProbeAt: null,
      result: null,
      detail: ''
    },
    approvalId: null,
    handover: null,
    autoRecovered: false,
    ...overrides
  }
}

describe('fault.model 策略校验', () => {
  it('接受合法的 compose 与 http 健康配置', () => {
    expect(
      assertFaultHealth({
        type: 'compose',
        intervalSec: 30,
        failureThreshold: 3,
        windowSec: 60,
        pollSec: 3
      }).type
    ).toBe('compose')
    expect(
      assertFaultHealth({
        type: 'http',
        url: 'http://127.0.0.1/health',
        intervalSec: 60,
        failureThreshold: 2,
        windowSec: 30,
        pollSec: 2
      }).url
    ).toBe('http://127.0.0.1/health')
  })

  it('拒绝过短间隔、缺失 URL 与非 http 协议', () => {
    expect(() =>
      assertFaultHealth({ type: 'compose', intervalSec: 5, failureThreshold: 3, windowSec: 60, pollSec: 3 })
    ).toThrow('观察间隔')
    expect(() =>
      assertFaultHealth({ type: 'http', intervalSec: 30, failureThreshold: 3, windowSec: 60, pollSec: 3 })
    ).toThrow('URL')
    expect(() =>
      assertFaultHealth({
        type: 'http',
        url: 'ftp://127.0.0.1/health',
        intervalSec: 30,
        failureThreshold: 3,
        windowSec: 60,
        pollSec: 3
      })
    ).toThrow('http / https')
  })

  it('目标容器需非空、不重复、ID 合法', () => {
    expect(() => assertFaultPolicyTargets([])).toThrow('至少选择一个容器')
    expect(() =>
      assertFaultPolicyTargets([
        { containerId: 'abc123', containerName: 'app-1' },
        { containerId: 'abc123', containerName: 'app-2' }
      ])
    ).toThrow('重复')
    expect(() =>
      assertFaultPolicyTargets([{ containerId: '../../etc/passwd', containerName: 'bad' }])
    ).toThrow()
  })

  it('策略输入归一化并夹紧取值范围', () => {
    const input: FaultPolicyInput = {
      connectionId: 'conn-ssh-1',
      enabled: true,
      targets: [{ containerId: 'abc123', containerName: 'app-1' }],
      health: { type: 'compose', intervalSec: 30, failureThreshold: 3, windowSec: 60, pollSec: 3 },
      autoRecover: false,
      cooldownMin: 10,
      maxPerDay: 3
    }
    expect(assertFaultPolicyInput(input).cooldownMin).toBe(10)
    expect(() =>
      assertFaultPolicyInput({ ...input, cooldownMin: 0 })
    ).toThrow('冷却时间')
    expect(() => assertFaultPolicyInput({ ...input, maxPerDay: 99 })).toThrow('每日上限')
  })
})

describe('fault.model 状态与计数', () => {
  it('区分进行中与终态，并限制状态迁移', () => {
    expect(isActiveFaultStatus('verifying')).toBe(true)
    expect(isTerminalFaultStatus('recovered')).toBe(true)
    expect(() => assertFaultTransition('open', 'diagnosing')).not.toThrow()
    expect(() => assertFaultTransition('recovered', 'recovering')).toThrow('不能从')
    expect(() => assertFaultTransition('open', 'verifying')).toThrow('不能从')
  })

  it('跨自然日重置计数，冷却与剩余次数正确', () => {
    const day1 = new Date('2026-01-02T10:00:00')
    const fired = markPolicyTriggered(policy({ counterDate: '2026-01-02', usedToday: 1 }), day1)
    expect(fired.usedToday).toBe(2)
    expect(fired.lastTriggeredAt).toBe(day1.toISOString())

    expect(faultPolicyRemainingToday(fired, day1)).toBe(1)
    expect(faultCooldownUntil(fired, day1)?.getTime()).toBe(day1.getTime() + 10 * 60_000)

    const nextDay = new Date('2026-01-03T00:00:01')
    const reset = normalizePolicyCounter(fired, nextDay)
    expect(reset.usedToday).toBe(0)
    expect(faultPolicyRemainingToday(fired, nextDay)).toBe(3)
    expect(faultCooldownUntil(fired, nextDay)).toBeNull()
  })

  it('有状态镜像与自动恢复边界', () => {
    expect(looksStatefulImage('mysql:8')).toBe(true)
    expect(looksStatefulImage('nginx:1.27')).toBe(false)

    const stored = policy()
    expect(policyAllowsAutoRecover(stored, 'abc123', 'test')).toBe(true)
    expect(policyAllowsAutoRecover(stored, 'other', 'test')).toBe(false)
    expect(policyAllowsAutoRecover({ ...stored, autoRecover: false }, 'abc123', 'test')).toBe(false)
    expect(policyAllowsAutoRecover({ ...stored, env: 'prod' }, 'abc123', 'prod')).toBe(false)
    expect(
      policyAllowsAutoRecover(
        { ...stored, env: 'prod', prodAutoConfirmedAt: '2026-01-01T00:00:00.000Z' },
        'abc123',
        'prod'
      )
    ).toBe(true)
  })
})

describe('fault.model 判定与哈希', () => {
  const base = {
    container: { state: 'running', status: 'Up 1 hour', restartCount: 0, exitCode: 0 },
    metrics: null,
    diskFreeBytes: 10 * 1024 * 1024 * 1024,
    diskUsePercent: 20,
    recentDeploys: 0,
    hasHealthSignal: true,
    evidenceFailures: 0,
    evidenceIds: { container: 'e1', logs: 'e2', metrics: 'e3', deploy: 'e4' }
  }

  it('容器未运行给已确认严重发现', () => {
    const result = evaluateFaultFindings({
      ...base,
      container: { state: 'exited', status: 'Exited (1)', restartCount: 4, exitCode: 1 }
    })
    expect(result.severity).toBe('critical')
    expect(result.findings.some((item) => item.id === 'container-not-running')).toBe(true)
    expect(result.findings.some((item) => item.id === 'container-unstable')).toBe(true)
    expect(result.conclusion).toContain('已确认异常')
  })

  it('采集失败与无健康信号形成待验证项', () => {
    const result = evaluateFaultFindings({ ...base, hasHealthSignal: false, evidenceFailures: 2 })
    expect(result.findings.some((item) => item.id === 'missing-health-signal')).toBe(true)
    expect(result.findings.some((item) => item.id === 'evidence-gap')).toBe(true)
    expect(result.severity).toBe('warning')
  })

  it('磁盘与内存规则生效', () => {
    const result = evaluateFaultFindings({
      ...base,
      diskFreeBytes: 512 * 1024 * 1024,
      metrics: {
        load1: 1,
        load5: 1,
        load15: 1,
        cpuCount: 4,
        memoryUsed: 98,
        memoryAvailable: 2,
        memoryTotal: 100,
        diskUsed: null,
        diskTotal: null,
        uptimeSeconds: 1,
        netRxBytes: null,
        netTxBytes: null
      }
    })
    expect(result.findings.some((item) => item.id === 'disk-low')).toBe(true)
    expect(result.findings.some((item) => item.id === 'memory-pressure')).toBe(true)
  })

  it.each([
    [1, 98, false], [99, 10, false], [99, 9, true], [1, null, false], [99, -1, false]
  ] as const)('按可用内存判定压力，已用 %s，可用 %s', (memoryUsed, memoryAvailable, expected) => {
    const result = evaluateFaultFindings({ ...base, metrics: {
      load1: null, load5: null, load15: null, cpuCount: null, memoryTotal: 100,
      memoryUsed, memoryAvailable, diskUsed: null, diskTotal: null,
      uptimeSeconds: null, netRxBytes: null, netTxBytes: null
    } })
    expect(result.findings.some(item => item.id === 'memory-pressure')).toBe(expected)
  })

  it('证据哈希稳定且随证据变化', () => {
    const event = detail({
      evidence: [
        {
          id: 'e1',
          title: '容器状态',
          source: 'docker',
          status: 'ok',
          collectedAt: null,
          summary: 'running'
        }
      ]
    })
    const plan = { action: 'restart' as const, containerId: 'abc123', containerName: 'app-1' }
    const first = computeFaultEvidenceHash(event, plan)
    expect(computeFaultEvidenceHash(event, plan)).toBe(first)
    expect(
      computeFaultEvidenceHash(
        { ...event, evidence: [{ ...event.evidence[0], summary: 'exited' }] },
        plan
      )
    ).not.toBe(first)
  })

  it('新增主机排查与日志分析进入哈希，旧证据哈希保持不变', () => {
    const event = detail({
      evidence: [{
        id: 'logs',
        title: '容器日志',
        source: 'docker',
        status: 'ok',
        collectedAt: '2026-01-01T00:00:00.000Z',
        summary: '最近 200 行',
        detail: 'old snippet'
      }]
    })
    const plan = { action: 'restart' as const, containerId: 'abc123', containerName: 'app-1' }
    const legacyPayload = JSON.stringify({
      connectionId: event.connectionId,
      containerId: event.targetContainerId,
      action: plan.action,
      planContainerId: plan.containerId,
      planContainerName: plan.containerName,
      evidence: event.evidence.map(item => ({
        id: item.id,
        status: item.status,
        summary: item.summary,
        detail: item.detail ?? ''
      }))
    })
    const legacyHash = createHash('sha256').update(legacyPayload).digest('hex')
    expect(computeFaultEvidenceHash(event, plan)).toBe(legacyHash)

    const withLogAnalysis = {
      ...event,
      evidence: [{
        ...event.evidence[0],
        logAnalysis: {
          start: '2026-01-01T00:00:00.000Z',
          middle: '2026-01-01T00:05:00.000Z',
          end: '2026-01-01T00:10:00.000Z',
          current: 1,
          previous: 0,
          outside: 0,
          skippedLines: 0,
          truncated: false,
          context: { facts: [], candidates: [], gaps: [], references: [] }
        }
      }]
    }
    expect(computeFaultEvidenceHash(withLogAnalysis, plan)).not.toBe(legacyHash)

    const withHostCheck = {
      ...event,
      evidence: [{
        ...event.evidence[0],
        hostCheck: {
          steps: [{ title: '主机资源指标', status: 'ok' as const, summary: '负载 0.10' }],
          findings: []
        }
      }]
    }
    expect(computeFaultEvidenceHash(withHostCheck, plan)).not.toBe(legacyHash)
  })
})

describe('fault.model 列表与摘要', () => {
  it('进行中事件排在终态之前', () => {
    const list = sortFaultEvents([
      detail({ id: 'a', status: 'recovered', updatedAt: '2026-01-03T00:00:00.000Z' }),
      detail({ id: 'b', status: 'open', updatedAt: '2026-01-01T00:00:00.000Z' })
    ])
    expect(list.map((item) => item.id)).toEqual(['b', 'a'])
  })

  it('摘要不包含详情字段', () => {
    const summary = toFaultEventSummary(detail({ conclusion: 'x', handover: 'y' }))
    expect('conclusion' in summary).toBe(false)
    expect('handover' in summary).toBe(false)
    expect(summary.id).toBe('event-1')
  })
})
