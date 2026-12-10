import { beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  DockerContainerInfo,
  FaultEventDetail,
  SshMetrics
} from '../../shared/api'
import type { StoredConnection } from '../models/connection.repository'
import type { StoredFaultPolicy } from './fault.model'

const state = vi.hoisted(() => ({
  connection: null as unknown as StoredConnection,
  containers: [] as DockerContainerInfo[],
  inspect: { restartCount: 0, exitCode: 0, mounts: [] as string[], hasHealthcheck: true },
  metrics: null as SshMetrics | null,
  metricsError: '' as string,
  logs: 'line1\nline2\n',
  httpCode: 200 as number | null,
  events: new Map<string, FaultEventDetail>(),
  policies: new Map<string, StoredFaultPolicy>(),
  audits: [] as Array<Record<string, unknown>>,
  deployRecords: [] as Array<Record<string, unknown>>,
  diagnoseFails: false,
  dockerExecuteFails: false,
  prepareCalls: [] as Array<Record<string, unknown>>,
  executeCalls: [] as Array<Record<string, unknown>>
}))

function container(overrides: Partial<DockerContainerInfo> = {}): DockerContainerInfo {
  return {
    id: 'abc123def456',
    name: 'app-1',
    image: 'd3/busybox:local',
    state: 'running',
    status: 'Up 1 hour',
    ports: '',
    project: 'shop',
    service: 'app',
    health: 'healthy',
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides
  }
}

function connection(overrides: Partial<StoredConnection> = {}): StoredConnection {
  return {
    id: 'conn-ssh-1',
    name: 'D3 Docker',
    type: 'ssh',
    host: '127.0.0.1',
    port: 22023,
    username: 'ops',
    database: '',
    env: 'test',
    readonly: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides
  }
}

function localDay(): string {
  const now = new Date()
  return `${now.getFullYear()}-${`${now.getMonth() + 1}`.padStart(2, '0')}-${`${now.getDate()}`.padStart(2, '0')}`
}

function policy(overrides: Partial<StoredFaultPolicy> = {}): StoredFaultPolicy {
  return {
    id: 'policy-1',
    connectionId: 'conn-ssh-1',
    connectionName: 'D3 Docker',
    env: 'test',
    enabled: true,
    targets: [{ containerId: 'abc123def456', containerName: 'app-1' }],
    health: { type: 'compose', intervalSec: 30, failureThreshold: 3, windowSec: 1, pollSec: 1 },
    autoRecover: false,
    cooldownMin: 10,
    maxPerDay: 3,
    prodAutoConfirmedAt: null,
    lastTriggeredAt: null,
    usedToday: 0,
    updatedAt: '2026-01-01T00:00:00.000Z',
    counterDate: localDay(),
    ...overrides
  }
}

function metricsFixture(): SshMetrics {
  const gb = 1024 * 1024 * 1024
  return {
    load1: 1,
    load5: 1,
    load15: 1,
    cpuCount: 4,
    memoryUsed: 50,
    memoryTotal: 100,
    diskUsed: 10 * gb,
    diskTotal: 100 * gb,
    uptimeSeconds: 100,
    netRxBytes: null,
    netTxBytes: null
  }
}

vi.mock('./ssh.service', () => ({
  resolveSshTarget: vi.fn(async () => {
    if (!state.connection) throw new Error('连接不存在')
    if (state.connection.type !== 'ssh') throw new Error('该连接不是 SSH 类型')
    return {
      connection: state.connection,
      target: {
        host: state.connection.host,
        port: state.connection.port,
        username: state.connection.username,
        password: 'secret',
        privateKey: '',
        passphrase: ''
      }
    }
  })
}))

vi.mock('../connectors/ssh.connector', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../connectors/ssh.connector')>()
  return {
    ...actual,
    connectSshClient: vi.fn(async () => ({ end: vi.fn() })),
    readSshMetrics: vi.fn(async () => {
      if (state.metricsError) throw new Error(state.metricsError)
      return state.metrics
    })
  }
})

vi.mock('../connectors/docker.connector', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../connectors/docker.connector')>()
  return {
    ...actual,
    listDockerContainers: vi.fn(async () => state.containers),
    inspectDockerContainer: vi.fn(async () => state.inspect),
    readDockerContainerLogs: vi.fn(async () => ({ text: state.logs, truncated: false })),
    probeHttpHealth: vi.fn(async () => state.httpCode)
  }
})

vi.mock('./diagnosis.service', () => ({
  runDiagnosis: vi.fn(async () => {
    if (state.diagnoseFails) throw new Error('诊断失败')
    return {
      id: 'report-1',
      playbookId: 'host-resource',
      playbookName: '主机资源与登录排查',
      startedAt: '2026-01-01T00:00:00.000Z',
      durationMs: 10,
      targets: [],
      steps: [],
      findings: [],
      conclusion: '未发现异常',
      scopeConnectionIds: ['conn-ssh-1']
    }
  })
}))

vi.mock('../ai/audit', () => ({
  appendAiAudit: vi.fn(async (entry: unknown) => {
    state.audits.push(entry as Record<string, unknown>)
  })
}))

vi.mock('../models/deploy.repository', () => ({
  listDeployRecords: vi.fn(async () => state.deployRecords)
}))

vi.mock('../models/fault.repository', () => ({
  saveFaultEvent: vi.fn(async (detail: FaultEventDetail) => {
    state.events.set(detail.id, structuredClone(detail))
  }),
  getFaultEvent: vi.fn(async (id: string) => {
    const item = state.events.get(id)
    return item ? structuredClone(item) : null
  }),
  listFaultEvents: vi.fn(async () => [...state.events.values()].map((item) => structuredClone(item))),
  saveFaultPolicy: vi.fn(async (item: StoredFaultPolicy) => {
    for (const [id, stored] of state.policies) {
      if (stored.connectionId === item.connectionId) state.policies.delete(id)
    }
    state.policies.set(item.id, structuredClone(item))
  }),
  listFaultPolicies: vi.fn(async () =>
    [...state.policies.values()].map(({ counterDate: _counterDate, ...item }) => item)
  ),
  listStoredFaultPolicies: vi.fn(async () => [...state.policies.values()].map((item) => structuredClone(item))),
  getStoredFaultPolicy: vi.fn(async (id: string) => {
    const item = state.policies.get(id)
    return item ? structuredClone(item) : null
  }),
  getStoredFaultPolicyByConnection: vi.fn(async (connectionId: string) => {
    const item = [...state.policies.values()].find((policy) => policy.connectionId === connectionId)
    return item ? structuredClone(item) : null
  }),
  updateStoredFaultPolicy: vi.fn(async (item: StoredFaultPolicy) => {
    state.policies.set(item.id, structuredClone(item))
  }),
  removeFaultPolicy: vi.fn(async (id: string) => {
    if (!state.policies.delete(id)) throw new Error('策略不存在')
  })
}))

vi.mock('./docker.service', () => ({
  prepareDockerAction: vi.fn(async (input: Record<string, unknown>) => {
    state.prepareCalls.push(input)
    return {
      previewId: 'docker-preview-1',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      connectionId: state.connection.id,
      connectionName: state.connection.name,
      env: state.connection.env,
      containerId: 'abc123def456',
      containerName: 'app-1',
      action: 'restart'
    }
  }),
  executeDockerAction: vi.fn(async (input: Record<string, unknown>) => {
    state.executeCalls.push(input)
    if (state.dockerExecuteFails) throw new Error('容器已不存在')
    return { ok: true, message: '容器已重启' }
  })
}))

import {
  autoRecoverFaultEvent,
  createFaultEvent,
  diagnoseFaultEvent,
  executeFaultRecovery,
  getFaultEventDetail,
  prepareFaultRecovery,
  saveFaultPolicy,
  stopFaultEvent
} from './fault.service'

beforeEach(() => {
  state.connection = connection()
  state.containers = [container()]
  state.inspect = { restartCount: 0, exitCode: 0, mounts: [], hasHealthcheck: true }
  state.metrics = metricsFixture()
  state.metricsError = ''
  state.logs = 'line1\nline2\n'
  state.httpCode = 200
  state.events.clear()
  state.policies.clear()
  state.audits = []
  state.deployRecords = []
  state.diagnoseFails = false
  state.dockerExecuteFails = false
  state.prepareCalls = []
  state.executeCalls = []
})

describe('fault.service 事件与诊断', () => {
  it('建立事件并去重同目标未结束事件', async () => {
    const first = await createFaultEvent({
      connectionId: 'conn-ssh-1',
      containerId: 'abc123def456',
      source: 'manual'
    })
    expect(first.status).toBe('open')

    const second = await createFaultEvent({
      connectionId: 'conn-ssh-1',
      containerId: 'abc123def456',
      source: 'manual'
    })
    expect(second.id).toBe(first.id)
    expect(state.events.size).toBe(1)
  })

  it('采集证据并给出确定性判定', async () => {
    const created = await createFaultEvent({
      connectionId: 'conn-ssh-1',
      containerId: 'abc123def456',
      source: 'manual'
    })
    const detail = await diagnoseFaultEvent({ eventId: created.id })
    expect(detail.status).toBe('waiting-confirm')
    expect(detail.evidence.map((item) => item.id).sort()).toEqual([
      'container',
      'deploy',
      'inspect',
      'logs',
      'metrics'
    ])
    expect(detail.findings).toHaveLength(0)
    expect(detail.verification.windowMs).toBe(60_000)
  })

  it('容器未运行与证据缺口都进入判定', async () => {
    state.containers = [container({ state: 'exited', status: 'Exited (1)' })]
    state.inspect = { restartCount: 4, exitCode: 1, mounts: [], hasHealthcheck: true }
    state.metricsError = 'permission denied'
    const created = await createFaultEvent({
      connectionId: 'conn-ssh-1',
      containerId: 'abc123def456',
      source: 'monitor'
    })
    const detail = await diagnoseFaultEvent({ eventId: created.id })
    expect(detail.severity).toBe('critical')
    expect(detail.evidence.find((item) => item.id === 'metrics')?.status).toBe('denied')
    expect(detail.findings.some((item) => item.id === 'evidence-gap')).toBe(true)
  })

  it('连接失败时事件标记失败并转人工', async () => {
    const created = await createFaultEvent({
      connectionId: 'conn-ssh-1',
      containerId: 'abc123def456',
      source: 'manual'
    })
    state.connection = null as unknown as StoredConnection
    const detail = await diagnoseFaultEvent({ eventId: created.id })
    expect(detail.status).toBe('failed')
    expect(detail.conclusion).toContain('无法连接目标主机')
    expect(detail.handover).toBeTruthy()
  })
})

describe('fault.service 恢复与验证', () => {
  async function waitingEvent(): Promise<FaultEventDetail> {
    state.policies.set('policy-1', policy())
    const created = await createFaultEvent({
      connectionId: 'conn-ssh-1',
      containerId: 'abc123def456',
      source: 'manual'
    })
    return diagnoseFaultEvent({ eventId: created.id })
  }

  it('未配置策略或冷却中拒绝恢复', async () => {
    const created = await createFaultEvent({
      connectionId: 'conn-ssh-1',
      containerId: 'abc123def456',
      source: 'manual'
    })
    await diagnoseFaultEvent({ eventId: created.id })
    await expect(prepareFaultRecovery({ eventId: created.id })).rejects.toThrow('启用该连接')

    state.policies.set(
      'policy-1',
      policy({ lastTriggeredAt: new Date().toISOString(), usedToday: 0 })
    )
    await expect(prepareFaultRecovery({ eventId: created.id })).rejects.toThrow('冷却')
  })

  it('证据哈希不一致时拒绝执行', async () => {
    const event = await waitingEvent()
    const preview = await prepareFaultRecovery({ eventId: event.id })
    const stored = state.events.get(event.id)
    if (!stored) throw new Error('missing event')
    stored.evidence[0] = { ...stored.evidence[0], summary: 'changed' }
    await expect(
      executeFaultRecovery({
        eventId: event.id,
        previewId: preview.previewId,
        requireConfirm: true
      })
    ).rejects.toThrow('证据已变化')
  })

  it('恢复执行后验证通过标记 recovered', async () => {
    const event = await waitingEvent()
    const preview = await prepareFaultRecovery({ eventId: event.id })
    expect(preview.plan.action).toBe('restart')
    expect(preview.plan.remainingToday).toBe(3)

    const result = await executeFaultRecovery({
      eventId: event.id,
      previewId: preview.previewId,
      requireConfirm: true
    })
    expect(result.ok).toBe(true)
    expect(state.executeCalls).toHaveLength(1)
    expect(state.executeCalls[0].confirmedName).toBeUndefined()

    await vi.waitFor(
      async () => {
        expect((await getFaultEventDetail(event.id)).status).toBe('recovered')
      },
      { timeout: 4_000 }
    )
    expect(state.policies.get('policy-1')?.usedToday).toBe(1)
    expect(state.audits.length).toBeGreaterThan(0)
  })

  it('验证从未通过时标记 failed 且不重试', async () => {
    state.containers = [container({ state: 'exited', status: 'Exited (1)' })]
    // 诊断时容器未运行，但仍允许手动恢复
    const event = await waitingEvent()
    state.containers = [container({ state: 'exited', status: 'Exited (1)' })]
    const preview = await prepareFaultRecovery({ eventId: event.id })
    await executeFaultRecovery({
      eventId: event.id,
      previewId: preview.previewId,
      requireConfirm: true
    })

    await vi.waitFor(
      async () => {
        const detail = await getFaultEventDetail(event.id)
        expect(detail.status).toBe('failed')
        expect(detail.verification.result).not.toBeNull()
      },
      { timeout: 4_000 }
    )
    expect(state.executeCalls).toHaveLength(1)
  })

  it('执行失败时停止且不进入验证', async () => {
    state.dockerExecuteFails = true
    const event = await waitingEvent()
    const preview = await prepareFaultRecovery({ eventId: event.id })
    const result = await executeFaultRecovery({
      eventId: event.id,
      previewId: preview.previewId,
      requireConfirm: true
    })
    expect(result.ok).toBe(false)
    const detail = await getFaultEventDetail(event.id)
    expect(detail.status).toBe('failed')
    expect(detail.handover).toContain('恢复执行失败')
  })

  it('停止事件后不可再次恢复', async () => {
    const created = await createFaultEvent({
      connectionId: 'conn-ssh-1',
      containerId: 'abc123def456',
      source: 'manual'
    })
    await stopFaultEvent({ eventId: created.id, reason: '人工接管' })
    const detail = await getFaultEventDetail(created.id)
    expect(detail.status).toBe('stopped')
    expect(detail.handover).toBe('人工接管')
    await expect(stopFaultEvent({ eventId: created.id, reason: 'again' })).rejects.toThrow('已结束')
  })

  it('策略自动恢复要求无证据缺口与有状态风险', async () => {
    state.policies.set('policy-1', policy({ autoRecover: true }))
    const created = await createFaultEvent({
      connectionId: 'conn-ssh-1',
      containerId: 'abc123def456',
      source: 'monitor'
    })
    const diagnosed = await diagnoseFaultEvent({ eventId: created.id })
    expect(diagnosed.status).toBe('waiting-confirm')

    const auto = await autoRecoverFaultEvent(created.id)
    expect(auto.started).toBe(true)
    await vi.waitFor(
      async () => {
        const detail = await getFaultEventDetail(created.id)
        expect(detail.status).toBe('recovered')
        expect(detail.autoRecovered).toBe(true)
      },
      { timeout: 4_000 }
    )
  })
})

describe('fault.service 策略', () => {
  it('生产连接保存策略必须输入连接名', async () => {
    state.connection = connection({ env: 'prod' })
    await expect(
      saveFaultPolicy({
        connectionId: 'conn-ssh-1',
        enabled: true,
        targets: [{ containerId: 'abc123def456', containerName: 'app-1' }],
        health: { type: 'compose', intervalSec: 30, failureThreshold: 3, windowSec: 60, pollSec: 3 },
        autoRecover: false,
        cooldownMin: 10,
        maxPerDay: 3
      })
    ).rejects.toThrow('连接名确认')
  })

  it('无 healthcheck 的容器不能启用 compose 观察', async () => {
    state.containers = [container({ health: 'none' })]
    state.inspect = { restartCount: 0, exitCode: 0, mounts: [], hasHealthcheck: false }
    await expect(
      saveFaultPolicy({
        connectionId: 'conn-ssh-1',
        enabled: true,
        targets: [{ containerId: 'abc123def456', containerName: 'app-1' }],
        health: { type: 'compose', intervalSec: 30, failureThreshold: 3, windowSec: 60, pollSec: 3 },
        autoRecover: false,
        cooldownMin: 10,
        maxPerDay: 3
      })
    ).rejects.toThrow('healthcheck')
  })

  it('有状态容器不能启用自动恢复', async () => {
    state.inspect = {
      restartCount: 0,
      exitCode: 0,
      mounts: ['volume:data:/v:/data'],
      hasHealthcheck: true
    }
    await expect(
      saveFaultPolicy({
        connectionId: 'conn-ssh-1',
        enabled: true,
        targets: [{ containerId: 'abc123def456', containerName: 'app-1' }],
        health: { type: 'compose', intervalSec: 30, failureThreshold: 3, windowSec: 60, pollSec: 3 },
        autoRecover: true,
        cooldownMin: 10,
        maxPerDay: 3
      })
    ).rejects.toThrow('有状态')
  })

  it('保存策略保留计数并返回公开字段', async () => {
    state.policies.set('policy-1', policy({ usedToday: 2 }))
    const saved = await saveFaultPolicy({
      connectionId: 'conn-ssh-1',
      enabled: true,
      targets: [{ containerId: 'abc123def456', containerName: 'app-1' }],
      health: { type: 'compose', intervalSec: 60, failureThreshold: 2, windowSec: 30, pollSec: 2 },
      autoRecover: false,
      cooldownMin: 5,
      maxPerDay: 4
    })
    expect(saved.id).toBe('policy-1')
    expect(saved.usedToday).toBe(2)
    expect('counterDate' in saved).toBe(false)
    expect(saved.health.intervalSec).toBe(60)
  })
})
