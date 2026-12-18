import { beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  DiagnosisReport,
  DockerContainerInfo,
  FaultEventDetail,
  SshMetrics
} from '../../shared/api'
import { updateStoredFaultPolicy, saveFaultEvent } from '../models/fault.repository'
import { listDockerContainers } from '../connectors/docker.connector'
import { connectSshClient, readSshMetrics } from '../connectors/ssh.connector'
import { resolveSshTarget } from './ssh.service'
import { executeDockerAction, prepareDockerAction } from './docker.service'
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
  diagnoseReport: null as DiagnosisReport | null,
  diagnosisCalls: [] as Array<{ connection: StoredConnection; client: unknown; sample: SshMetrics | null }>,
  client: null as unknown as { end: () => void },
  endCalls: 0,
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
    connectSshClient: vi.fn(async () => state.client),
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
  runDiagnosis: vi.fn(async () => ({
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
  })),
  diagnoseCollectedHost: vi.fn(async (connection: StoredConnection, client: unknown, sample: SshMetrics | null) => {
    state.diagnosisCalls.push({ connection, client, sample })
    if (state.diagnoseFails) throw new Error('诊断失败 password=secret')
    return state.diagnoseReport ?? {
      id: 'report-1',
      playbookId: 'host-resource',
      playbookName: '主机资源与登录排查',
      startedAt: '2026-01-01T00:00:00.000Z',
      durationMs: 10,
      targets: [],
      steps: [
        {
          id: 'ssh-metrics', title: '主机资源指标', kind: 'ssh-metrics' as const,
          connectionId: 'conn-ssh-1', connectionName: 'D3 Docker',
          status: 'ok' as const, durationMs: 1, summary: '负载 1.00'
        },
        {
          id: 'ssh-log-system', title: '系统日志尾部', kind: 'ssh-log' as const,
          connectionId: 'conn-ssh-1', connectionName: 'D3 Docker',
          status: 'ok' as const, durationMs: 1, summary: '读取 1 行，未命中异常关键字'
        },
        {
          id: 'ssh-log-auth', title: '认证日志尾部', kind: 'ssh-log' as const,
          connectionId: 'conn-ssh-1', connectionName: 'D3 Docker',
          status: 'ok' as const, durationMs: 1, summary: '读取 1 行，未命中异常关键字'
        }
      ],
      findings: [],
      conclusion: '未发现明显异常；共采集 3 项证据。',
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
  state.diagnoseReport = null
  state.diagnosisCalls = []
  state.endCalls = 0
  state.client = { end: () => { state.endCalls++ } }
  state.dockerExecuteFails = false
  state.prepareCalls = []
  state.executeCalls = []
  vi.mocked(resolveSshTarget).mockClear()
  vi.mocked(connectSshClient).mockClear()
  vi.mocked(readSshMetrics).mockClear()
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
    expect(state.policies.get('policy-1')?.usedToday).toBe(1)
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

describe('064 预授权边界与恢复结算', () => {
  async function waiting(source: FaultEventDetail['source'] = 'monitor') {
    state.policies.set('policy-1', policy({ autoRecover: true }))
    const created = await createFaultEvent({
      connectionId: state.connection.id, source, containerId: 'abc123def456'
    })
    return diagnoseFaultEvent({ eventId: created.id })
  }

  async function preview(eventId: string) {
    const { previewId } = await prepareFaultRecovery({ eventId })
    return { previewId, eventId, requireConfirm: true }
  }

  it.each(['manual', 'deploy'] as const)('%s 事件不可走预授权，也不能跳过逐次确认', async source => {
    const event = await waiting(source)
    expect((await autoRecoverFaultEvent(event.id)).started).toBe(false)
    await expect(executeFaultRecovery({ ...await preview(event.id), requireConfirm: false })).rejects.toThrow('确认')
    expect(state.executeCalls).toHaveLength(0)
    expect(state.policies.get('policy-1')?.usedToday).toBe(0)
  })

  it('巡检按预授权提交，动作失败不报成功且保留额度使用记录', async () => {
    const event = await waiting('inspection')
    state.dockerExecuteFails = true
    expect((await autoRecoverFaultEvent(event.id)).started).toBe(false)
    expect(state.executeCalls).toHaveLength(1)
    expect(state.policies.get('policy-1')).toMatchObject({ usedToday: 1, lastTriggeredAt: expect.any(String) })
    expect(state.events.get(event.id)).toMatchObject({ status: 'failed', autoRecovered: true })
    expect(state.events.get(event.id)?.handover).toContain('人工')
  })

  it('风险容器及缺证据不进入自动预览', async () => {
    state.inspect.mounts = ['data']
    const event = await waiting()
    expect((await autoRecoverFaultEvent(event.id)).message).toContain('有状态')
    const stored = state.events.get(event.id)!
    stored.findings = []
    stored.evidence = []
    expect((await autoRecoverFaultEvent(event.id)).message).toContain('证据')
    expect(state.prepareCalls).toHaveLength(0)
    expect(state.executeCalls).toHaveLength(0)
  })

  it('创建预览期间撤销授权，提交前复查阻断', async () => {
    const event = await waiting()
    const original = vi.mocked(prepareDockerAction).getMockImplementation()!
    vi.mocked(prepareDockerAction).mockImplementationOnce(async input => {
      state.policies.get('policy-1')!.autoRecover = false
      return original(input)
    })
    expect((await autoRecoverFaultEvent(event.id)).started).toBe(false)
    expect(state.executeCalls).toHaveLength(0)
    expect(state.events.get(event.id)?.handover).toContain('策略')
  })

  it('策略换版使旧的人工预览失效', async () => {
    const event = await waiting()
    const input = await preview(event.id)
    state.policies.set('policy-1', policy({ id: 'replacement' }))
    await expect(executeFaultRecovery(input)).rejects.toThrow('策略已变化')
    expect(state.executeCalls).toHaveLength(0)
  })

  it('两个事件共享策略，重复提交和竞争提交仅扣一次并进入冷却', async () => {
    const first = await waiting()
    const other = { ...structuredClone(first), id: 'another-event' }
    state.events.set(other.id, other)
    const a = await preview(first.id)
    const b = await preview(other.id)
    state.dockerExecuteFails = true
    const results = await Promise.allSettled([executeFaultRecovery(a), executeFaultRecovery(a), executeFaultRecovery(b)])
    expect(results.filter(r => r.status === 'rejected')).toHaveLength(2)
    expect(state.executeCalls).toHaveLength(1)
    expect(state.policies.get('policy-1')?.usedToday).toBe(1)
    await expect(preview(other.id)).rejects.toThrow('冷却')
  })

  it('保存执行状态失败不能提交或扣次', async () => {
    const input = await preview((await waiting()).id)
    vi.mocked(saveFaultEvent).mockRejectedValueOnce(new Error('busy'))
    await expect(executeFaultRecovery(input)).rejects.toThrow('busy')
    expect(state.executeCalls).toHaveLength(0)
    expect(state.policies.get('policy-1')?.usedToday).toBe(0)
  })

  it('额度损坏时拒绝提交，不能依赖 NaN 比较', async () => {
    const event = await waiting()
    state.policies.get('policy-1')!.usedToday = Number.NaN
    await expect(preview(event.id)).rejects.toThrow('额度记录异常')
    expect(state.executeCalls).toHaveLength(0)
  })

  it('额度落盘失败不能执行远端动作', async () => {
    const input = await preview((await waiting()).id)
    vi.mocked(updateStoredFaultPolicy).mockRejectedValueOnce(new Error('busy'))
    await expect(executeFaultRecovery(input)).rejects.toThrow('未提交')
    expect(state.executeCalls).toHaveLength(0)
    expect(state.events.get(input.eventId)?.handover).toContain('未提交')
  })

  it('动作返回前停止，不会覆盖人工接管', async () => {
    const input = await preview((await waiting()).id)
    vi.mocked(executeDockerAction).mockImplementationOnce(async () => {
      await stopFaultEvent({ eventId: input.eventId, reason: '人工核对' })
      return { ok: true, message: '已提交' }
    })
    expect((await executeFaultRecovery(input)).ok).toBe(false)
    expect(state.events.get(input.eventId)).toMatchObject({ status: 'stopped', handover: '人工核对' })
  })

  it.each(['stop', 'timeout', 'denied'] as const)('验证期间 %s，迟到结果不记恢复', async mode => {
    const input = await preview((await waiting()).id)
    vi.useFakeTimers()
    try {
      vi.mocked(listDockerContainers).mockImplementationOnce(async () => {
        if (mode === 'denied') throw new Error('secret-probe')
        if (mode === 'stop') await stopFaultEvent({ eventId: input.eventId, reason: '人工接管' })
        await new Promise(resolve => setTimeout(resolve, 1200))
        return state.containers
      })
      await executeFaultRecovery(input)
      await vi.advanceTimersByTimeAsync(1500)
      const event = state.events.get(input.eventId)!
      expect(event.status).toBe(mode === 'stop' ? 'stopped' : 'failed')
      expect(event.verification.result).toBe(mode === 'stop' ? 'stopped' : 'uncertain')
      expect(event.handover).toContain('人工')
      expect(JSON.stringify(event.verification)).not.toContain('secret-probe')
      if (mode === 'timeout') expect(event.verification.detail).toContain('超出观察窗口')
    } finally { vi.useRealTimers() }
  })
})

describe('087 故障事件内的诊断与日志分析', () => {
  const evidenceOf = (detail: FaultEventDetail, id: string) =>
    detail.evidence.find(item => item.id === id)

  it('勾选主机排查复用同次目标、连接与指标，并保存压缩证据', async () => {
    const now = Date.now()
    const at = (minutesAgo: number) => new Date(now - minutesAgo * 60_000).toISOString()
    state.logs = [
      `${at(3)} ERROR pool timeout token=privateToken123`,
      `${at(7)} ERROR pool timeout password=privatePass456`,
      'unparsable line'
    ].join('\n')
    const created = await createFaultEvent({
      connectionId: 'conn-ssh-1',
      containerId: 'abc123def456',
      source: 'manual'
    })
    vi.mocked(resolveSshTarget).mockClear()
    vi.mocked(connectSshClient).mockClear()
    vi.mocked(readSshMetrics).mockClear()
    state.diagnosisCalls = []
    state.endCalls = 0

    const detail = await diagnoseFaultEvent({ eventId: created.id, runDiagnosisPlaybook: true })
    expect(resolveSshTarget).toHaveBeenCalledTimes(1)
    expect(connectSshClient).toHaveBeenCalledTimes(1)
    expect(readSshMetrics).toHaveBeenCalledTimes(1)
    expect(state.diagnosisCalls).toHaveLength(1)
    expect(state.diagnosisCalls[0].connection).toBe(state.connection)
    expect(state.diagnosisCalls[0].client).toBe(state.client)
    expect(state.diagnosisCalls[0].sample).toBe(state.metrics)
    expect(state.endCalls).toBe(1)
    expect(detail.status).toBe('waiting-confirm')

    const diagnosis = evidenceOf(detail, 'diagnosis')
    expect(diagnosis).toMatchObject({
      source: 'diagnosis',
      status: 'ok',
      title: '主机资源与登录排查'
    })
    expect(diagnosis?.hostCheck?.steps).toHaveLength(3)
    expect(diagnosis?.detail).toBeUndefined()

    const logs = evidenceOf(detail, 'logs')
    expect(logs?.logAnalysis).toMatchObject({ current: 1, previous: 1, skippedLines: 1 })
    expect(logs?.detail).toContain('敏感字段已隐藏')
    expect(JSON.stringify(detail.evidence)).not.toMatch(/privateToken123|privatePass456/)
  })

  it('未勾选主机排查时保持原有证据集合', async () => {
    const created = await createFaultEvent({
      connectionId: 'conn-ssh-1',
      containerId: 'abc123def456',
      source: 'manual'
    })
    state.diagnosisCalls = []
    const detail = await diagnoseFaultEvent({ eventId: created.id })
    expect(state.diagnosisCalls).toHaveLength(0)
    expect(detail.evidence.map(item => item.id).sort()).toEqual([
      'container', 'deploy', 'inspect', 'logs', 'metrics'
    ])
    expect(detail.status).toBe('waiting-confirm')
  })

  it('指标缺失不重采，剧本部分失败明确标注且不保存报告原文', async () => {
    state.metricsError = 'permission denied'
    state.diagnoseReport = {
      id: 'report-partial',
      playbookId: 'host-resource',
      playbookName: '主机资源与登录排查',
      startedAt: '2026-01-01T00:00:00.000Z',
      durationMs: 5,
      targets: [],
      steps: [
        {
          id: 'ssh-metrics', title: '主机资源指标', kind: 'ssh-metrics',
          connectionId: 'conn-ssh-1', connectionName: 'D3 Docker',
          status: 'error', durationMs: 1, summary: '执行失败', error: '本次取证未取得主机指标'
        },
        {
          id: 'ssh-log-system', title: '系统日志尾部', kind: 'ssh-log',
          connectionId: 'conn-ssh-1', connectionName: 'D3 Docker',
          status: 'ok', durationMs: 1, summary: '读取 1 行，未命中异常关键字'
        },
        {
          id: 'ssh-log-auth', title: '认证日志尾部', kind: 'ssh-log',
          connectionId: 'conn-ssh-1', connectionName: 'D3 Docker',
          status: 'skipped', durationMs: 0, summary: '缺少可用连接，已跳过'
        }
      ],
      findings: [{
        id: 'f-1', severity: 'warning', title: '日志中有错误线索',
        detail: 'raw detail', evidenceStepIds: ['ssh-log-system']
      }],
      conclusion: '未发现明显异常；共采集 1 项证据，1 项未能采集。',
      scopeConnectionIds: ['conn-ssh-1']
    }
    const created = await createFaultEvent({
      connectionId: 'conn-ssh-1',
      containerId: 'abc123def456',
      source: 'manual'
    })
    vi.mocked(connectSshClient).mockClear()
    vi.mocked(readSshMetrics).mockClear()
    state.diagnosisCalls = []
    const detail = await diagnoseFaultEvent({ eventId: created.id, runDiagnosisPlaybook: true })
    expect(connectSshClient).toHaveBeenCalledTimes(1)
    expect(readSshMetrics).toHaveBeenCalledTimes(1)
    expect(state.diagnosisCalls[0].sample).toBeNull()
    expect(state.diagnosisCalls[0].client).toBe(state.client)
    expect(evidenceOf(detail, 'metrics')?.status).toBe('denied')
    const diagnosis = evidenceOf(detail, 'diagnosis')
    expect(diagnosis?.status).toBe('failed')
    expect(diagnosis?.hostCheck?.steps.map(step => step.status)).toEqual(['error', 'ok', 'skipped'])
    expect(diagnosis?.hostCheck?.steps[0].error).toBe('本次取证未取得主机指标')
    expect(diagnosis?.detail).toBeUndefined()
    expect(JSON.stringify(diagnosis)).not.toContain('raw detail')
  })

  it('剧本异常不中断核心判定，也不触发重采', async () => {
    state.diagnoseFails = true
    const created = await createFaultEvent({
      connectionId: 'conn-ssh-1',
      containerId: 'abc123def456',
      source: 'manual'
    })
    vi.mocked(readSshMetrics).mockClear()
    state.diagnosisCalls = []
    const detail = await diagnoseFaultEvent({ eventId: created.id, runDiagnosisPlaybook: true })
    expect(detail.status).toBe('waiting-confirm')
    expect(readSshMetrics).toHaveBeenCalledTimes(1)
    expect(state.diagnosisCalls).toHaveLength(1)
    const diagnosis = evidenceOf(detail, 'diagnosis')
    expect(diagnosis).toMatchObject({
      id: 'diagnosis',
      title: '诊断剧本',
      source: 'diagnosis',
      status: 'failed',
      summary: '采集失败'
    })
    expect(diagnosis?.error).toContain('诊断失败')
    expect(diagnosis?.error).not.toContain('secret')
  })

  it('新增日志分析进入审批哈希，证据变化时拒绝执行', async () => {
    state.policies.set('policy-1', policy())
    const created = await createFaultEvent({
      connectionId: 'conn-ssh-1',
      containerId: 'abc123def456',
      source: 'manual'
    })
    await diagnoseFaultEvent({ eventId: created.id })
    const preview = await prepareFaultRecovery({ eventId: created.id })
    const stored = state.events.get(created.id)
    if (!stored) throw new Error('missing event')
    const logs = stored.evidence.find(item => item.id === 'logs')
    if (!logs?.logAnalysis) throw new Error('missing log analysis')
    logs.logAnalysis = { ...logs.logAnalysis, current: logs.logAnalysis.current + 1 }
    await expect(executeFaultRecovery({
      eventId: created.id,
      previewId: preview.previewId,
      requireConfirm: true
    })).rejects.toThrow('证据已变化')
    expect(state.executeCalls).toHaveLength(0)
  })

  it('旧事件读取沿用原证据，不补采分析字段', async () => {
    const created = await createFaultEvent({
      connectionId: 'conn-ssh-1',
      containerId: 'abc123def456',
      source: 'manual'
    })
    const old = structuredClone(state.events.get(created.id)!)
    old.status = 'waiting-confirm'
    old.evidence = [
      {
        id: 'container', title: '容器状态', source: 'docker', status: 'ok',
        collectedAt: '2026-01-01T00:00:00.000Z', summary: 'running', detail: '{"old":true}'
      },
      {
        id: 'logs', title: '容器日志', source: 'docker', status: 'ok',
        collectedAt: '2026-01-01T00:00:00.000Z', summary: '最近 200 行', detail: 'old snippet'
      },
      {
        id: 'diagnosis', title: '诊断剧本', source: 'diagnosis', status: 'ok',
        collectedAt: '2026-01-01T00:00:00.000Z', summary: '未发现异常', detail: '{"steps":[]}'
      }
    ]
    state.events.set(old.id, old)
    vi.mocked(connectSshClient).mockClear()
    vi.mocked(readSshMetrics).mockClear()
    const detail = await getFaultEventDetail(old.id)
    expect(detail.evidence).toEqual(old.evidence)
    expect(detail.evidence.find(item => item.id === 'logs')).not.toHaveProperty('logAnalysis')
    expect(detail.evidence.find(item => item.id === 'diagnosis')).not.toHaveProperty('hostCheck')
    expect(connectSshClient).not.toHaveBeenCalled()
    expect(readSshMetrics).not.toHaveBeenCalled()
  })
})
