import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FaultEventSummary } from '../../shared/api'
import type { StoredFaultPolicy } from './fault.model'

const state = vi.hoisted(() => ({
  policies: [] as StoredFaultPolicy[],
  probe: { ok: false, detail: '容器健康状态 unhealthy' },
  probeCalls: 0,
  activeEvents: [] as FaultEventSummary[],
  created: [] as Array<Record<string, unknown>>,
  diagnoseStatus: 'waiting-confirm' as string,
  autoCalls: [] as string[]
}))

function policy(overrides: Partial<StoredFaultPolicy> = {}): StoredFaultPolicy {
  return {
    id: 'policy-1',
    connectionId: 'conn-ssh-1',
    connectionName: 'D3 Docker',
    env: 'test',
    enabled: true,
    targets: [{ containerId: 'abc123def456', containerName: 'app-1' }],
    health: { type: 'compose', intervalSec: 30, failureThreshold: 3, windowSec: 60, pollSec: 3 },
    autoRecover: false,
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

function summary(overrides: Partial<FaultEventSummary> = {}): FaultEventSummary {
  return {
    id: 'event-active',
    connectionId: 'conn-ssh-1',
    connectionName: 'D3 Docker',
    env: 'test',
    source: 'monitor',
    status: 'waiting-confirm',
    severity: 'warning',
    title: '容器 app-1 健康异常',
    targetContainerId: 'abc123def456',
    targetContainerName: 'app-1',
    project: 'shop',
    policyId: 'policy-1',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides
  }
}

vi.mock('./fault.service', () => ({
  listMonitoredPolicies: vi.fn(async () => state.policies),
  probePolicyTarget: vi.fn(async () => {
    state.probeCalls += 1
    return state.probe
  }),
  listFaultEvents: vi.fn(async () => state.activeEvents),
  createFaultEvent: vi.fn(async (input: Record<string, unknown>) => {
    state.created.push(input)
    return { ...summary(), id: `event-${state.created.length}` }
  }),
  diagnoseFaultEvent: vi.fn(async () => ({ status: state.diagnoseStatus })),
  autoRecoverFaultEvent: vi.fn(async (eventId: string) => {
    state.autoCalls.push(eventId)
    return { started: true, message: '已按策略自动恢复' }
  })
}))

import { resetFaultMonitorForTest, runFaultMonitorTick, startFaultMonitor, stopFaultMonitor } from './fault-monitor'

beforeEach(() => {
  resetFaultMonitorForTest()
  state.policies = [policy()]
  state.probe = { ok: false, detail: '容器健康状态 unhealthy' }
  state.probeCalls = 0
  state.activeEvents = []
  state.created = []
  state.diagnoseStatus = 'waiting-confirm'
  state.autoCalls = []
})

describe('fault-monitor 连续失败与去重', () => {
  it('连续失败达到阈值才建立一个事件', async () => {
    await runFaultMonitorTick(100_000)
    await runFaultMonitorTick(140_000)
    expect(state.created).toHaveLength(0)

    await runFaultMonitorTick(180_000)
    expect(state.created).toHaveLength(1)
    expect(state.created[0].source).toBe('monitor')

    state.activeEvents = [summary()]
    await runFaultMonitorTick(220_000)
    expect(state.created).toHaveLength(1)
  })

  it('已有未结束事件时即使达阈值也不重复建立', async () => {
    state.activeEvents = [summary({ status: 'recovering' })]
    await runFaultMonitorTick(100_000)
    await runFaultMonitorTick(140_000)
    await runFaultMonitorTick(180_000)
    expect(state.created).toHaveLength(0)
  })

  it('探测成功会清零连续失败计数', async () => {
    await runFaultMonitorTick(100_000)
    await runFaultMonitorTick(140_000)
    state.probe = { ok: true, detail: '容器健康 healthy' }
    await runFaultMonitorTick(180_000)

    state.probe = { ok: false, detail: 'unhealthy' }
    await runFaultMonitorTick(220_000)
    await runFaultMonitorTick(260_000)
    expect(state.created).toHaveLength(0)
  })

  it('按策略间隔节流，间隔内不重复探测', async () => {
    await runFaultMonitorTick(100_000)
    await runFaultMonitorTick(110_000)
    expect(state.probeCalls).toBe(1)
    await runFaultMonitorTick(140_000)
    expect(state.probeCalls).toBe(2)
  })

  it('策略允许时自动恢复，诊断失败时不触发', async () => {
    state.policies = [policy({ autoRecover: true })]
    await runFaultMonitorTick(100_000)
    await runFaultMonitorTick(140_000)
    await runFaultMonitorTick(180_000)
    expect(state.autoCalls).toEqual(['event-1'])

    state.created = []
    state.autoCalls = []
    state.diagnoseStatus = 'failed'
    state.activeEvents = []
    resetFaultMonitorForTest()
    await runFaultMonitorTick(220_000)
    await runFaultMonitorTick(260_000)
    // 第三轮失败时建立事件，但诊断失败不自动恢复
    await runFaultMonitorTick(300_000)
    expect(state.created).toHaveLength(1)
    expect(state.autoCalls).toHaveLength(0)
  })

  it('启动与停止可重复调用', () => {
    startFaultMonitor(60_000)
    startFaultMonitor(60_000)
    stopFaultMonitor()
    stopFaultMonitor()
  })
})
