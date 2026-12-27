import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { StoredConnection } from '../models/connection.repository'

const mockState = vi.hoisted(() => ({
  connections: [] as StoredConnection[]
}))

vi.mock('electron', () => new Proxy({ app: { getPath: () => process.env.TEMP ?? '.' } }, {
  get: (target, key) => Reflect.get(target, key) ?? {}
}))

vi.mock('./ssh.service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./ssh.service')>()
  return {
    ...actual,
    resolveSshTarget: vi.fn(async (id: string, expectedRevision?: string) => {
      const connection = mockState.connections.find((item) => item.id === id)
      if (!connection) throw new Error('连接不存在')
      if (connection.type !== 'ssh') throw new Error('该连接不是 SSH 类型')
      if (expectedRevision !== undefined && connection.updatedAt !== expectedRevision) {
        throw new Error('连接已更新，请重新核对采集目标')
      }
      return {
        connection,
        target: {
          host: connection.host,
          port: connection.port,
          username: connection.username,
          password: '',
          privateKey: '',
          passphrase: '',
          hostKeyFingerprint: ''
        }
      }
    })
  }
})

import {
  findHostProfile,
  getHostProfile,
  getHostProfileCacheSizeForTest,
  getHostProfileInFlightCountForTest,
  HOST_PROFILE_CACHE_MAX,
  HOST_PROFILE_MAX_CONCURRENCY,
  HOST_PROFILE_TTL_MS,
  resetHostProfileStateForTest,
  type HostProfileProbeFn
} from './host-profile.service'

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

function rawData(overrides: Record<string, unknown> = {}) {
  return {
    version: 1,
    sections: ['system', 'compute', 'network', 'services', 'containers', 'databases', 'scheduled', 'certificates', 'storage', 'apps'],
    data: {
      system: {
        hostname: 'host-1',
        osName: 'Ubuntu 24.04',
        osId: 'ubuntu',
        osVersion: '24.04',
        kernel: '6.8',
        arch: 'x86_64',
        uptimeSec: 100,
        timezone: 'CST',
        shell: '/bin/bash',
        packageManagers: ['apt-get'],
        initSystem: 'systemd'
      },
      compute: {
        cpuModel: 'Test CPU',
        cores: 8,
        loadAverage: [0.1, 0.2, 0.3],
        memory: { totalBytes: 1000, availableBytes: 500 },
        gpu: { available: false, items: [], reason: '无 GPU' }
      },
      storage: { mounts: [], totalCount: 0 },
      network: {
        interfaces: [],
        listeners: [{ protocol: 'tcp', address: '0.0.0.0', port: 8080, process: 'nginx', pid: 12 }],
        totalListenerCount: 1
      },
      services: {
        available: true,
        items: [{ unit: 'nginx.service', load: 'loaded', active: 'active', sub: 'running', description: 'Nginx' }],
        totalCount: 1,
        reason: ''
      },
      containers: {
        available: true,
        items: [{ name: 'web', image: 'nginx:1.27', status: 'Up', ports: '0.0.0.0:8080->80/tcp' }],
        totalCount: 1,
        reason: ''
      },
      databases: { items: [], totalCount: 0 },
      scheduled: { cron: [], timers: [], totalCount: 0 },
      certificates: { scannedDirectories: [], items: [], totalCount: 0 },
      apps: { roots: ['/opt'], items: [{ name: 'shop', path: '/opt/shop', kind: 'node', markers: ['package.json'] }], totalCount: 1 }
    },
    warnings: [],
    truncated: false,
    ...overrides
  }
}

function context(probe: HostProfileProbeFn, now = () => 1_000_000) {
  return { ownerId: 'test', signal: new AbortController().signal, probe, now }
}

describe('136 主机画像服务：修订缓存、刷新、单飞、并发与查找', () => {
  beforeEach(() => {
    resetHostProfileStateForTest()
    mockState.connections = [makeSshConn()]
  })

  it('首次实时采集并缓存，二次命中缓存不重复探测；sections 只过滤返回；缺少维度进入 missingSections', async () => {
    const probe = vi.fn<HostProfileProbeFn>(async () => ({
      kind: 'profile',
      data: rawData({ data: (() => {
        const base = rawData().data as Record<string, unknown>
        delete base.apps
        return base
      })() })
    }))
    const ac = new AbortController()
    const ctx = { ownerId: 'test', signal: ac.signal, probe, now: () => 1_000_000 }
    const first = await getHostProfile({ connectionId: 'host-1', sections: ['system', 'apps'] }, ctx)
    expect(probe).toHaveBeenCalledTimes(1)
    expect(probe.mock.calls[0][1].sections).toHaveLength(10)
    expect(first.source).toBe('live')
    expect(first.sections).toEqual(['system', 'apps'])
    expect(first.availableSections).not.toContain('apps')
    expect(first.missingSections).toEqual(['apps'])
    expect(first.profile).toHaveProperty('system')
    expect(first.profile).not.toHaveProperty('apps')
    expect(first.profile).not.toHaveProperty('network')
    expect(first.untrusted).toBe(true)
    expect(first.evidenceRef).toMatch(/^host_profile:[a-f0-9-]{36}$/)
    expect(first.note).toContain('ops_server_health')

    const second = await getHostProfile({ connectionId: 'host-1', sections: ['network'] }, ctx)
    expect(probe).toHaveBeenCalledTimes(1)
    expect(second.source).toBe('cache')
    expect(second.profile.network?.listeners[0]?.port).toBe(8080)
    expect(second.warnings).toEqual([])
    expect(getHostProfileCacheSizeForTest()).toBe(1)
  })

  it('refresh 强制重新采集；TTL 过期后失效；连接修订变化后重新采集并更新 targetRevision', async () => {
    let calls = 0
    const probe = vi.fn<HostProfileProbeFn>(async () => {
      calls += 1
      return {
        kind: 'profile',
        data: rawData({
          data: {
            ...rawData().data,
            system: { ...rawData().data.system, hostname: `host-${calls}` }
          }
        })
      }
    })
    let now = 1_000_000
    const ctx = { ownerId: 'test', signal: new AbortController().signal, probe, now: () => now }
    const first = await getHostProfile({ connectionId: 'host-1' }, ctx)
    expect(first.profile.system?.hostname).toBe('host-1')
    const refreshed = await getHostProfile({ connectionId: 'host-1', refresh: true }, ctx)
    expect(refreshed.source).toBe('live')
    expect(refreshed.profile.system?.hostname).toBe('host-2')
    expect(calls).toBe(2)

    now += HOST_PROFILE_TTL_MS - 1
    const stillCached = await getHostProfile({ connectionId: 'host-1' }, ctx)
    expect(stillCached.source).toBe('cache')
    now += 2
    const expired = await getHostProfile({ connectionId: 'host-1' }, ctx)
    expect(expired.source).toBe('live')
    expect(probe).toHaveBeenCalledTimes(3)

    mockState.connections = [makeSshConn({ updatedAt: '2026-12-25T09:00:00.000Z' })]
    const revised = await getHostProfile({ connectionId: 'host-1' }, ctx)
    expect(revised.source).toBe('live')
    expect(revised.targetRevision).toBe('2026-12-25T09:00:00.000Z')
    expect(probe).toHaveBeenCalledTimes(4)
  })

  it('同连接同修订并发单飞合并；缓存容量上限 20；并发采集上限 2；调用方取消不阻塞后台结果入缓存', async () => {
    const gateState: { release: (() => void) | null } = { release: null }
    const gate = new Promise<void>((resolve) => {
      gateState.release = resolve
    })
    const probe = vi.fn<HostProfileProbeFn>(async () => {
      await gate
      return { kind: 'profile', data: rawData() }
    })
    const ac1 = new AbortController()
    const ctx1 = { ownerId: 'test', signal: ac1.signal, probe, now: () => 1_000_000 }
    const p1 = getHostProfile({ connectionId: 'host-1' }, ctx1)
    const p2 = getHostProfile({ connectionId: 'host-1' }, ctx1)
    await vi.waitFor(() => expect(getHostProfileInFlightCountForTest()).toBe(1))
    ac1.abort()
    await expect(p1).rejects.toMatchObject({ name: 'AbortError' })
    await expect(p2).rejects.toMatchObject({ name: 'AbortError' })
    gateState.release?.()
    await vi.waitFor(() => expect(getHostProfileInFlightCountForTest()).toBe(0))
    expect(getHostProfileCacheSizeForTest()).toBe(1)
    const cached = await getHostProfile({ connectionId: 'host-1' }, {
      ownerId: 'test',
      signal: new AbortController().signal,
      probe,
      now: () => 1_000_000
    })
    expect(cached.source).toBe('cache')
    expect(probe).toHaveBeenCalledTimes(1)

    resetHostProfileStateForTest()
    const hanging = vi.fn<HostProfileProbeFn>(() => new Promise(() => {}))
    mockState.connections = [1, 2, 3, 4].map((index) =>
      makeSshConn({ id: `host-${index}`, host: `10.0.0.${index}` })
    )
    const ctx = { ownerId: 'test', signal: new AbortController().signal, probe: hanging, now: () => 1_000_000 }
    const pending = [
      getHostProfile({ connectionId: 'host-1' }, ctx),
      getHostProfile({ connectionId: 'host-2' }, ctx)
    ]
    await vi.waitFor(() => expect(getHostProfileInFlightCountForTest()).toBe(HOST_PROFILE_MAX_CONCURRENCY))
    await expect(getHostProfile({ connectionId: 'host-3' }, ctx)).rejects.toThrow(/上限（2）/)
    pending.forEach((promise) => promise.catch(() => undefined))
    expect(HOST_PROFILE_CACHE_MAX).toBe(20)
  })

  it('findHostProfile 复用缓存，按端口/服务/应用过滤并返回端口关联与摘要；refresh 触发重新采集', async () => {
    const probe = vi.fn<HostProfileProbeFn>(async () => ({ kind: 'profile', data: rawData() }))
    const ctx = context(probe)
    const byPort = await findHostProfile({ connectionId: 'host-1', port: 8080 }, ctx)
    expect(probe).toHaveBeenCalledTimes(1)
    expect(byPort.source).toBe('live')
    expect(byPort.query).toEqual({ port: 8080 })
    expect(byPort.matches.ports[0]).toMatchObject({ port: 8080, process: 'nginx', service: 'nginx.service', container: 'web' })
    expect(byPort.summary).toContain('端口映射 1 个')
    expect(byPort.evidenceRef).toMatch(/^host_profile:/)
    expect(byPort.note).toContain('不进行端口扫描或数据库连接')

    const cached = await findHostProfile({ connectionId: 'host-1', application: 'shop' }, ctx)
    expect(probe).toHaveBeenCalledTimes(1)
    expect(cached.source).toBe('cache')
    expect(cached.matches.applications.map((item) => item.name)).toEqual(['shop'])

    const refreshed = await findHostProfile({ connectionId: 'host-1', service: 'nginx', refresh: true }, ctx)
    expect(probe).toHaveBeenCalledTimes(2)
    expect(refreshed.source).toBe('live')
    expect(refreshed.matches.services[0]?.unit).toBe('nginx.service')
  })

  it('连接修订失配时拒绝；取消信号立即拒绝', async () => {
    const probe = vi.fn<HostProfileProbeFn>(async () => ({ kind: 'profile', data: rawData() }))
    await expect(
      getHostProfile(
        { connectionId: 'host-1', expectedRevision: 'other-rev' },
        context(probe)
      )
    ).rejects.toThrow(/连接已更新/)
    const ac = new AbortController()
    ac.abort()
    await expect(
      getHostProfile({ connectionId: 'host-1' }, { ownerId: 'test', signal: ac.signal, probe })
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(probe).not.toHaveBeenCalled()
  })
})
