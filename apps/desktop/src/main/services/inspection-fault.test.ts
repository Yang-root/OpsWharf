import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => 'C:/tmp/opswharf-test', getVersion: () => '0.0.0' },
  BrowserWindow: { getAllWindows: () => [] },
  dialog: {}
}))

import type {
  FaultEventSource,
  FaultEventSummary,
  InspectionContainerHealth,
  InspectionReport
} from '../../shared/api'
import { handleInspectionFaults, INSPECTION_FAULT_COOLDOWN_MS, MAX_INSPECTION_FAULTS_PER_RUN } from './inspection-fault'

function container(id: string, overrides: Partial<InspectionContainerHealth> = {}): InspectionContainerHealth {
  return {
    id,
    name: `app-${id}`,
    image: 'shop/app:1.0',
    state: 'running',
    health: 'unhealthy',
    project: 'shop',
    service: 'app',
    status: 'Up 2 hours (unhealthy)',
    ...overrides
  }
}

function report(containers: InspectionContainerHealth[], connectionId = 'conn-ssh-1'): InspectionReport {
  return {
    templateId: 'ssh-docker-health',
    templateName: '容器健康巡检',
    type: 'ssh',
    startedAt: '2026-12-11T00:00:00.000Z',
    durationMs: 10,
    successCount: 1,
    failureCount: 0,
    items: [
      {
        connectionId,
        name: '主机 A',
        type: 'ssh',
        ok: true,
        durationMs: 10,
        containers
      }
    ]
  }
}

function event(overrides: Partial<FaultEventSummary> = {}): FaultEventSummary {
  return {
    id: 'event-1',
    connectionId: 'conn-ssh-1',
    connectionName: '主机 A',
    env: 'test',
    source: 'inspection',
    status: 'waiting-confirm',
    severity: 'critical',
    title: '容器 app-c1 健康异常',
    targetContainerId: 'c1',
    targetContainerName: 'app-c1',
    project: 'shop',
    policyId: null,
    createdAt: '2026-12-11T00:00:00.000Z',
    updatedAt: '2026-12-11T00:00:00.000Z',
    ...overrides
  }
}

interface Harness {
  created: Array<{ connectionId: string; containerId: string; source: FaultEventSource }>
  autoCalls: string[]
  events: FaultEventSummary[]
  failOn?: string
}

function deps(state: Harness) {
  return {
    listEvents: async ({ connectionId }: { connectionId: string; limit: number }) =>
      state.events.filter((item) => item.connectionId === connectionId),
    createEvent: async (input: {
      connectionId: string
      containerId: string
      source: FaultEventSource
      note?: string
    }) => {
      if (state.failOn === input.containerId) throw new Error('SSH 连接失败')
      state.created.push(input)
      return { id: `event-${state.created.length}` }
    },
    diagnoseEvent: async () => ({ status: 'waiting-confirm' }),
    autoRecover: async (eventId: string) => {
      state.autoCalls.push(eventId)
      return { started: true, message: 'ok' }
    },
    now: () => Date.parse('2026-12-11T10:00:00.000Z')
  }
}

function harness(overrides: Partial<Harness> = {}): Harness {
  return { created: [], autoCalls: [], events: [], ...overrides }
}

describe('巡检异常转故障事件', () => {
  it('逐容器建立事件并触诊断与自动恢复入口', async () => {
    const state = harness()
    const result = await handleInspectionFaults(
      { report: report([container('c1'), container('c2', { state: 'exited' })]), taskName: '每日巡检' },
      deps(state)
    )

    expect(result.created).toBe(2)
    expect(result.skipped).toBe(0)
    expect(result.eventIds).toEqual(['event-1', 'event-2'])
    expect(state.created.map((item) => item.source)).toEqual(['inspection', 'inspection'])
    expect(state.autoCalls).toEqual(['event-1', 'event-2'])
    expect(result.error).toBeUndefined()
  })

  it('健康容器与连接失败不建立事件', async () => {
    const state = harness()
    const result = await handleInspectionFaults(
      {
        report: {
          ...report([container('c1', { health: 'healthy' })]),
          items: [
            ...report([container('c1', { health: 'healthy' })]).items,
            {
              connectionId: 'conn-ssh-2',
              name: '主机 B',
              type: 'ssh',
              ok: false,
              durationMs: 5,
              error: '连接超时'
            }
          ]
        },
        taskName: '每日巡检'
      },
      deps(state)
    )
    expect(result.created).toBe(0)
    expect(state.created).toHaveLength(0)
  })

  it('同目标存在未结束事件时跳过', async () => {
    const state = harness({ events: [event({ status: 'recovering' })] })
    const result = await handleInspectionFaults(
      { report: report([container('c1')]), taskName: '每日巡检' },
      deps(state)
    )
    expect(result.created).toBe(0)
    expect(result.skipped).toBe(1)
    expect(state.created).toHaveLength(0)
  })

  it('终态事件在冷却期内跳过，超过冷却期可再次建立', async () => {
    const now = Date.parse('2026-12-11T10:00:00.000Z')
    const recent = new Date(now - INSPECTION_FAULT_COOLDOWN_MS + 60_000).toISOString()
    const expired = new Date(now - INSPECTION_FAULT_COOLDOWN_MS - 60_000).toISOString()

    const cooling = harness({ events: [event({ status: 'recovered', updatedAt: recent })] })
    const first = await handleInspectionFaults(
      { report: report([container('c1')]), taskName: '每日巡检' },
      deps(cooling)
    )
    expect(first.created).toBe(0)
    expect(first.skipped).toBe(1)

    const ready = harness({ events: [event({ status: 'recovered', updatedAt: expired })] })
    const second = await handleInspectionFaults(
      { report: report([container('c1')]), taskName: '每日巡检' },
      deps(ready)
    )
    expect(second.created).toBe(1)
    expect(ready.created).toHaveLength(1)
  })

  it('单轮只建立上限数量，其余计入跳过', async () => {
    const state = harness()
    const containers = Array.from({ length: MAX_INSPECTION_FAULTS_PER_RUN + 2 }, (_, index) =>
      container(`c${index}`)
    )
    const result = await handleInspectionFaults(
      { report: report(containers), taskName: '每日巡检' },
      deps(state)
    )
    expect(result.created).toBe(MAX_INSPECTION_FAULTS_PER_RUN)
    expect(result.skipped).toBe(2)
    expect(state.created).toHaveLength(MAX_INSPECTION_FAULTS_PER_RUN)
  })

  it('单个容器建事件失败只记录错误，其余继续', async () => {
    const state = harness({ failOn: 'c1' })
    const result = await handleInspectionFaults(
      { report: report([container('c1'), container('c2')]), taskName: '每日巡检' },
      deps(state)
    )
    expect(result.created).toBe(1)
    expect(result.error).toContain('SSH 连接失败')
    expect(state.created.map((item) => item.containerId)).toEqual(['c2'])
  })
})
