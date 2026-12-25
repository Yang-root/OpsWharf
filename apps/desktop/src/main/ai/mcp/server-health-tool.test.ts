import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createOpsTools } from './tools'
import { acpToolFailure } from '../agent-task/acp-outcome'
import { AcpCycle } from '../agent-task/acp-cycle'
import type { StoredConnection } from '../../models/connection.repository'

const mockState = vi.hoisted(() => ({
  connections: [] as StoredConnection[],
  probeOutcome: null as null | (() => Promise<import('../../connectors/server-health.connector').ServerHealthRawProbe>)
}))

vi.mock('electron', () => new Proxy({ app: { getPath: () => process.env.TEMP ?? '.' } }, {
  get: (target, key) => Reflect.get(target, key) ?? {}
}))

vi.mock('../../models/connection.repository', () => ({
  readConnections: vi.fn(async () => mockState.connections),
  withConnections: vi.fn(async (fn: (items: StoredConnection[]) => unknown) => fn(mockState.connections))
}))

vi.mock('../../services/ssh.service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/ssh.service')>()
  return {
    ...actual,
    resolveSshTarget: vi.fn(async (id: string, expectedRevision?: string) => {
      const connection = mockState.connections.find((c) => c.id === id)
      if (!connection) throw new Error('连接不存在')
      if (connection.type !== 'ssh') throw new Error('该连接不是 SSH 类型')
      if (expectedRevision !== undefined && connection.updatedAt !== expectedRevision) {
        throw new Error('连接已更新，请重新核对采集目标')
      }
      return {
        connection,
        target: {
          host: connection.host, port: connection.port, username: connection.username,
          password: 'p', privateKey: '', passphrase: '', hostKeyFingerprint: ''
        }
      }
    })
  }
})

vi.mock('../../connectors/server-health.connector', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../connectors/server-health.connector')>()
  return {
    ...actual,
    probeServerHealthHost: vi.fn(async () => {
      if (!mockState.probeOutcome) {
        return {
          kind: 'python' as const,
          data: {
            cpu: { usagePercent: 22.5, load1: 0.6, logicalCores: 4, timeSync: { synced: true } },
            gpu: { status: 'no_gpu', reason: '无独立 GPU', gpus: [], processes: [], suggestions: [] }
          }
        }
      }
      return mockState.probeOutcome()
    })
  }
})

import { resetServerHealthStateForTest } from '../../services/server-health.service'

function makeSshConn(overrides: Partial<StoredConnection> = {}): StoredConnection {
  return {
    id: 'host-1',
    name: 'gpu-box',
    type: 'ssh',
    host: '10.0.0.8',
    port: 22,
    username: 'ops',
    database: '',
    filePath: '',
    mongoUri: '',
    env: 'test',
    group: '',
    readonly: false,
    tlsMode: 'disable',
    tlsCa: '',
    hostKeyFingerprint: 'SHA256:xyz',
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-25T08:00:00.000Z',
    ...overrides
  }
}

describe('118 MCP 只读工具 ops_server_health / ops_server_health_trend 契约与治理联动', () => {
  beforeEach(() => {
    resetServerHealthStateForTest()
    mockState.connections = [makeSshConn()]
    mockState.probeOutcome = null
  })

  it('在 read_only 模式下两工具免审批正常执行，审计清空入参并记录 health:/health_trend: evidenceRef', async () => {
    const audit = vi.fn()
    const requestApproval = vi.fn(async () => false)
    const ac = new AbortController()
    const tools = createOpsTools({
      scope: () => new Set(['host-1']),
      scopeRevision: (id) => (id === 'host-1' ? '2026-12-25T08:00:00.000Z' : undefined),
      taskSignal: () => ac.signal,
      taskId: () => 'task-118',
      taskWriteBlock: () => '当前任务仅授权只读分析',
      audit,
      requestApproval
    })

    const healthTool = tools.find((t) => t.name === 'ops_server_health')!
    const trendTool = tools.find((t) => t.name === 'ops_server_health_trend')!
    expect(healthTool.write).toBeFalsy()
    expect(trendTool.write).toBeFalsy()

    const snap = (await healthTool.handler({ connectionId: 'host-1', sections: ['cpu', 'gpu'] })) as Record<string, unknown>
    expect(snap.ok).toBe(true)
    expect(snap.evidenceRef).toMatch(/^health:[a-f0-9-]{36}$/)
    expect(acpToolFailure('ops_server_health', snap)).toBeUndefined()
    expect(requestApproval).not.toHaveBeenCalled()

    const trend = (await trendTool.handler({ connectionId: 'host-1', minutes: 15 })) as Record<string, unknown>
    expect(trend.sampleCount).toBe(1)
    expect(typeof trend.summary).toBe('string')
    expect(trend.summary).toContain('1 个采样点')
    expect(trend.evidenceRef).toMatch(/^health_trend:[a-f0-9-]{36}$/)

    // 审计均记录 evidenceRef 且状态为 ok
    expect(audit).toHaveBeenCalledTimes(2)
    expect(audit.mock.calls[0][0]).toMatchObject({ tool: 'ops_server_health', status: 'ok' })
    expect(String(audit.mock.calls[0][0].args)).toContain('evidenceRef')
    expect(audit.mock.calls[1][0]).toMatchObject({ tool: 'ops_server_health_trend', status: 'ok' })
    expect(String(audit.mock.calls[1][0].args)).toContain('health_trend:')
  })

  it('未授权连接、修订失配、任务取消均被拦截；全部维度失败 ok=false 触发 failedProbe 与 acpToolFailure；repeatable 支持复验', async () => {
    const audit = vi.fn()
    const ac = new AbortController()
    const tools = createOpsTools({
      scope: () => new Set(['host-1']),
      scopeRevision: (id) => (id === 'host-1' ? '2026-12-25T08:00:00.000Z' : undefined),
      taskSignal: () => ac.signal,
      audit,
      requestApproval: async () => false
    })
    const healthTool = tools.find((t) => t.name === 'ops_server_health')!
    const trendTool = tools.find((t) => t.name === 'ops_server_health_trend')!

    // 越权拒绝
    await expect(healthTool.handler({ connectionId: 'other-host' })).rejects.toThrow(/授权范围/)
    await expect(trendTool.handler({ connectionId: 'other-host' })).rejects.toThrow(/授权范围/)

    // 禁止传入 expectedRevision
    await expect(
      healthTool.handler({ connectionId: 'host-1', expectedRevision: '2026-12-25T08:00:00.000Z' })
    ).rejects.toThrow(/修订/)

    // 全部维度失败 -> ok=false -> failedProbe 记 status='error' 且 acpToolFailure 拦截
    mockState.probeOutcome = async () => ({
      kind: 'python',
      data: { gpu: { status: 'error', reason: 'timeout', gpus: [], processes: [], suggestions: [] } }
    })
    const failed = (await healthTool.handler({ connectionId: 'host-1', sections: ['gpu'] })) as Record<string, unknown>
    expect(failed.ok).toBe(false)
    expect(acpToolFailure('ops_server_health', failed)).toContain('返回失败')
    expect(audit.mock.calls.at(-1)?.[0]).toMatchObject({ tool: 'ops_server_health', status: 'error' })

    // AcpCycle repeatable 校验：超时失败后不锁死 blocked，允许原目标复验
    const cycle = new AcpCycle(
      '查看服务器 GPU 状态',
      {
        maxSteps: 10,
        stepTimeoutMs: 15000,
        maxModelCalls: 3,
        usedModelCalls: 0,
        maxToolCalls: 6,
        usedToolCalls: 0,
        maxReplans: 2,
        usedReplans: 0,
        taskTimeoutMs: 60000
      },
      { targets: [{ id: 'host-1' }] }
    )
    const attempt = cycle.start('ops_server_health', { connectionId: 'host-1', sections: ['gpu'] }, false)
    cycle.finish(attempt, 'ops_server_health', false, '采集超时')
    expect(cycle.blocked).toBe('')
    expect(cycle.review().retry).toContain('ops_server_health')

    // 修订变化时 ops_server_health_trend 立即拒绝
    mockState.connections = [makeSshConn({ updatedAt: '2026-12-25T09:00:00.000Z' })]
    await expect(trendTool.handler({ connectionId: 'host-1' })).rejects.toThrow(/连接已更新/)

    // 任务取消后拒绝
    ac.abort()
    await expect(healthTool.handler({ connectionId: 'host-1' })).rejects.toThrow(/已取消|失效/)
  })
})
