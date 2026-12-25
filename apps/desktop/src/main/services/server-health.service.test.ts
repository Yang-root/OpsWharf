import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Client } from 'ssh2'
import type { StoredConnection } from '../models/connection.repository'
import type { SshTarget } from '../connectors/ssh.connector'
import { probeServerHealthHost, type ServerHealthRawProbe } from '../connectors/server-health.connector'

const state = vi.hoisted(() => ({
  connections: [] as StoredConnection[]
}))

vi.mock('../models/connection.repository', () => ({
  readConnections: vi.fn(async () => state.connections),
  withConnections: vi.fn(async (fn: (items: StoredConnection[]) => unknown) => fn(state.connections))
}))

vi.mock('./ssh.service', () => ({
  resolveSshTarget: vi.fn(async (id: string, expectedRevision?: string) => {
    const connection = state.connections.find((c) => c.id === id)
    if (!connection) throw new Error('连接不存在')
    if (connection.type !== 'ssh') throw new Error('该连接不是 SSH 类型')
    if (expectedRevision !== undefined && connection.updatedAt !== expectedRevision) {
      throw new Error('连接已更新，请重新核对采集目标')
    }
    const target: SshTarget = {
      host: connection.host,
      port: connection.port,
      username: connection.username,
      password: 'secret',
      privateKey: '',
      passphrase: '',
      hostKeyFingerprint: connection.hostKeyFingerprint ?? ''
    }
    return { connection, target }
  })
}))

import {
  cancelAllServerHealth,
  cancelServerHealthByOwner,
  collectServerHealth,
  getInFlightCountForTest,
  getServerHealthHistory,
  resetServerHealthStateForTest
} from './server-health.service'

function makeConn(overrides: Partial<StoredConnection> = {}): StoredConnection {
  return {
    id: 'ssh-1',
    name: 'prod-node-1',
    type: 'ssh',
    host: '10.0.0.10',
    port: 22,
    username: 'ops',
    database: '',
    filePath: '',
    mongoUri: '',
    env: 'prod',
    group: '',
    readonly: false,
    tlsMode: 'disable',
    tlsCa: '',
    hostKeyFingerprint: 'SHA256:abc',
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-25T00:00:00.000Z',
    ...overrides
  }
}

function makeRawOk(cpuUsage = 25): ServerHealthRawProbe {
  return {
    kind: 'python',
    data: {
      cpu: { usagePercent: cpuUsage, load1: 0.8, logicalCores: 4, timeSync: { synced: true } },
      gpu: { status: 'no_gpu', reason: '无独立 GPU', gpus: [], processes: [], suggestions: [] }
    }
  }
}

describe('118 server-health.service 单飞订阅隔离、内存环与连接器降级', () => {
  beforeEach(() => {
    resetServerHealthStateForTest()
    state.connections = [makeConn()]
  })

  it('先校验修订再入单飞池，引用计数多订阅者独立取消，全员取消才中止底层', async () => {
    let upstreamAborted = false
    let resolveProbe!: (v: ServerHealthRawProbe) => void
    const probe = vi.fn(
      (_t: SshTarget, _req: unknown, signal: AbortSignal) =>
        new Promise<ServerHealthRawProbe>((resolve, reject) => {
          signal.addEventListener('abort', () => {
            upstreamAborted = true
            reject(Object.assign(new Error('已取消'), { name: 'AbortError' }))
          })
          resolveProbe = resolve
        })
    )

    const pWin = collectServerHealth(
      { connectionId: 'ssh-1', sections: ['cpu', 'gpu'], expectedRevision: '2026-12-25T00:00:00.000Z' },
      { ownerId: 'win:1', probe }
    )
    const pAgent = collectServerHealth(
      { connectionId: 'ssh-1', sections: ['gpu', 'cpu'], expectedRevision: '2026-12-25T00:00:00.000Z' },
      { ownerId: 'agent:t1', probe }
    )

    // 修订失配调用在入池前就被拒绝，绝不加入单飞复用
    await expect(
      collectServerHealth({ connectionId: 'ssh-1', expectedRevision: 'stale-rev' }, { ownerId: 'win:2', probe })
    ).rejects.toThrow(/连接已更新/)

    expect(probe).toHaveBeenCalledTimes(1)
    expect(getInFlightCountForTest()).toBe(1)

    // 仅取消窗口订阅，Agent 订阅继续完成，底层不中止
    cancelServerHealthByOwner('win:1', { connectionId: 'ssh-1' })
    await expect(pWin).rejects.toThrow(/已取消/)
    expect(upstreamAborted).toBe(false)
    expect(getInFlightCountForTest()).toBe(1)

    resolveProbe(makeRawOk(33))
    const agentRes = await pAgent
    expect(agentRes.ok).toBe(true)
    expect(agentRes.targetRevision).toBe('2026-12-25T00:00:00.000Z')
    expect(agentRes.cpu?.usagePercent).toBe(33)
    expect(getInFlightCountForTest()).toBe(0)

    // 验证全员取消时中止底层
    upstreamAborted = false
    const pOnly = collectServerHealth({ connectionId: 'ssh-1', sections: ['cpu'] }, { ownerId: 'win:9', probe })
    await new Promise((r) => setTimeout(r, 10))
    cancelAllServerHealth()
    await expect(pOnly).rejects.toThrow(/已取消/)
    expect(upstreamAborted).toBe(true)
  })

  it('对外 targetRevision=updatedAt 与内部 targetFingerprint 分离，配置变更或删除连接即清空 30 分钟趋势环', async () => {
    let clock = 1_700_000_000_000
    const probe = vi.fn(async () => makeRawOk(42))

    const snap = await collectServerHealth(
      { connectionId: 'ssh-1', sections: ['cpu', 'gpu'] },
      { ownerId: 'win:1', probe, now: () => clock }
    )
    expect(snap.targetRevision).toBe('2026-12-25T00:00:00.000Z')

    const h1 = await getServerHealthHistory({ connectionId: 'ssh-1', minutes: 30 }, { now: () => clock + 5000 })
    expect(h1.sampleCount).toBe(1)
    expect(h1.targetRevision).toBe('2026-12-25T00:00:00.000Z')
    expect(h1.summary).toContain('1 个采样点')

    // 仅改变 host（即使 updatedAt 未改），内部 targetFingerprint 变化也必须失效旧缓存
    state.connections = [makeConn({ host: '10.0.0.99' })]
    const h2 = await getServerHealthHistory({ connectionId: 'ssh-1', minutes: 30 }, { now: () => clock + 10000 })
    expect(h2.sampleCount).toBe(0)

    // 删除连接直接拒绝并清理缓存
    state.connections = []
    await expect(getServerHealthHistory({ connectionId: 'ssh-1' })).rejects.toThrow(/连接不存在/)
  })

  it('Connector 建连中止立即销毁 ssh2.Client，且缺 Python 3 时在同一 ssh2.Client 内降级复用 readSshMetrics', async () => {
    const destroy = vi.fn()
    const end = vi.fn()
    const fakeClient = { destroy, end } as unknown as Client
    const target: SshTarget = {
      host: '10.0.0.10', port: 22, username: 'ops', password: 'p', privateKey: '', passphrase: '', hostKeyFingerprint: ''
    }

    // 1. 缺 Python 3 (exitCode 127) 同连接降级
    const connect = vi.fn(async () => fakeClient)
    const readFallbackMetrics = vi.fn(async (c: Client) => {
      expect(c).toBe(fakeClient)
      return {
        load1: 0.4, load5: 0.3, load15: 0.2, cpuCount: 4,
        memoryUsed: 2e9, memoryTotal: 8e9, diskUsed: 20e9, diskTotal: 100e9,
        uptimeSeconds: 3600, netRxBytes: 500, netTxBytes: 600
      }
    })
    const res = await probeServerHealthHost(
      target,
      { sections: ['cpu', 'gpu'], topN: 10 },
      new AbortController().signal,
      5000,
      {
        connect,
        createExecutor: () => ({
          run: async () => ({
            stdout: '', stderr: '/usr/bin/python3: not found',
            exitCode: 127, signal: null, truncated: false, timedOut: false, cancelled: false
          })
        }),
        readFallbackMetrics
      }
    )
    expect(connect).toHaveBeenCalledTimes(1)
    expect(readFallbackMetrics).toHaveBeenCalledTimes(1)
    expect(res.kind).toBe('fallback_metrics')
    expect(destroy).toHaveBeenCalled()

    // 2. 外部取消立即中止建连
    const ac = new AbortController()
    const hangingConnect = vi.fn(
      (_t: SshTarget, sig?: AbortSignal) =>
        new Promise<Client>((_resolve, reject) => {
          sig?.addEventListener('abort', () => reject(new Error('SSH 连接已取消')))
        })
    )
    const pending = probeServerHealthHost(
      target,
      { sections: ['cpu'], topN: 10 },
      ac.signal,
      5000,
      { connect: hangingConnect }
    )
    ac.abort()
    await expect(pending).rejects.toThrow(/已取消/)
  })

  it('取消 flightA 后立即发起同键 flightB，flightA 迟到 reject 不误删 flightB 且 cancelAll 可中止 flightB，同步抛错不残留', async () => {
    let rejectA!: (err: Error) => void
    let bAborted = false
    let call = 0
    const probe = vi.fn(
      (_t: SshTarget, _req: unknown, signal: AbortSignal) => {
        call += 1
        if (call === 1) {
          return new Promise<ServerHealthRawProbe>((_resolve, reject) => {
            rejectA = reject
          })
        }
        return new Promise<ServerHealthRawProbe>((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            bAborted = true
            reject(Object.assign(new Error('已取消'), { name: 'AbortError' }))
          })
        })
      }
    )

    const pA = collectServerHealth({ connectionId: 'ssh-1', sections: ['cpu'] }, { ownerId: 'win:1', probe })
    await new Promise((r) => setTimeout(r, 10))
    cancelServerHealthByOwner('win:1', { connectionId: 'ssh-1' })
    await expect(pA).rejects.toThrow(/已取消/)

    // 立即发起同键 flightB
    const pB = collectServerHealth({ connectionId: 'ssh-1', sections: ['cpu'] }, { ownerId: 'win:2', probe })
    await new Promise((r) => setTimeout(r, 10))
    expect(getInFlightCountForTest()).toBe(1)

    // flightA 迟到 reject 不应误删 flightB
    rejectA(new Error('late failure'))
    await new Promise((r) => setTimeout(r, 10))
    expect(getInFlightCountForTest()).toBe(1)

    cancelAllServerHealth()
    await expect(pB).rejects.toThrow(/已取消/)
    expect(bAborted).toBe(true)
    expect(getInFlightCountForTest()).toBe(0)

    // 同步抛错不残留 inFlight
    const syncThrowProbe = vi.fn(() => {
      throw new Error('sync boom')
    })
    await expect(
      collectServerHealth({ connectionId: 'ssh-1', sections: ['cpu'] }, { ownerId: 'win:3', probe: syncThrowProbe })
    ).rejects.toThrow(/sync boom/)
    expect(getInFlightCountForTest()).toBe(0)
  })

  it('强制 4 并发上限、30m/360点/20主机 LRU 淘汰与 getServerHealthHistory expectedRevision 失配校验', async () => {
    state.connections = Array.from({ length: 22 }, (_, i) =>
      makeConn({ id: `ssh-${i + 1}`, name: `node-${i + 1}`, host: `10.0.0.${i + 1}` })
    )

    // 1. 4 并发上限
    const hanging = vi.fn(
      (_t: SshTarget, _req: unknown, signal: AbortSignal) =>
        new Promise<ServerHealthRawProbe>((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(Object.assign(new Error('已取消'), { name: 'AbortError' })))
        })
    )
    const active = [1, 2, 3, 4].map((n) =>
      collectServerHealth({ connectionId: `ssh-${n}`, sections: ['cpu'] }, { ownerId: `win:${n}`, probe: hanging })
    )
    await new Promise((r) => setTimeout(r, 10))
    expect(getInFlightCountForTest()).toBe(4)
    await expect(
      collectServerHealth({ connectionId: 'ssh-5', sections: ['cpu'] }, { ownerId: 'win:5', probe: hanging })
    ).rejects.toThrow(/上限/)
    cancelAllServerHealth()
    await Promise.allSettled(active)

    // 2. 30 分钟窗口裁剪 + 360 点上限
    const baseTime = 1_700_000_000_000
    const fastProbe = vi.fn(async () => makeRawOk(20))
    // 写入 1 个超 30m 旧点 + 365 个窗口内点
    await collectServerHealth(
      { connectionId: 'ssh-1', sections: ['cpu'] },
      { ownerId: 'win:1', probe: fastProbe, now: () => baseTime - 31 * 60 * 1000 }
    )
    for (let i = 0; i < 365; i += 1) {
      await collectServerHealth(
        { connectionId: 'ssh-1', sections: ['cpu'] },
        { ownerId: 'win:1', probe: fastProbe, now: () => baseTime + i * 1000 }
      )
    }
    const hCap = await getServerHealthHistory(
      { connectionId: 'ssh-1', minutes: 30 },
      { now: () => baseTime + 365 * 1000 }
    )
    expect(hCap.sampleCount).toBe(360)

    // 3. 20 主机 LRU 淘汰（写入 ssh-1..ssh-21 后最早的 ssh-1 应被淘汰）
    resetServerHealthStateForTest()
    for (let i = 1; i <= 21; i += 1) {
      await collectServerHealth(
        { connectionId: `ssh-${i}`, sections: ['cpu'] },
        { ownerId: 'win:1', probe: fastProbe, now: () => baseTime + i * 1000 }
      )
    }
    const evicted = await getServerHealthHistory(
      { connectionId: 'ssh-1', minutes: 30 },
      { now: () => baseTime + 30000 }
    )
    const kept = await getServerHealthHistory(
      { connectionId: 'ssh-21', minutes: 30 },
      { now: () => baseTime + 30000 }
    )
    expect(evicted.sampleCount).toBe(0)
    expect(kept.sampleCount).toBe(1)

    // 4. getServerHealthHistory expectedRevision 失配直接拒绝
    await expect(
      getServerHealthHistory({ connectionId: 'ssh-21', minutes: 30 }, { expectedRevision: 'wrong-revision' })
    ).rejects.toThrow(/连接已更新/)
  })
})
