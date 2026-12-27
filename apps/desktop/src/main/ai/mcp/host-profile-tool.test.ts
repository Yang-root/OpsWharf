import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createOpsTools } from './tools'
import type { StoredConnection } from '../../models/connection.repository'

const mockState = vi.hoisted(() => ({
  connections: [] as StoredConnection[],
  probe: null as null | (() => Promise<unknown>)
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

vi.mock('../../connectors/host-profile.connector', () => ({
  probeHostProfileHost: vi.fn(async () => {
    if (!mockState.probe) throw new Error('缺少探针桩')
    return mockState.probe()
  })
}))

import { resetHostProfileStateForTest } from '../../services/host-profile.service'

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

function rawProbe() {
  return {
    kind: 'profile' as const,
    data: {
      version: 1,
      sections: ['system', 'network', 'services', 'containers'],
      data: {
        system: {
          hostname: 'host-1',
          osName: 'Ubuntu 24.04',
          osId: 'ubuntu',
          osVersion: '24.04',
          kernel: '6.8',
          arch: 'x86_64',
          uptimeSec: 123,
          timezone: 'UTC',
          shell: '/bin/bash',
          packageManagers: ['apt-get'],
          initSystem: 'systemd'
        },
        network: {
          interfaces: [],
          listeners: [{ protocol: 'tcp', address: '0.0.0.0', port: 8080, process: 'nginx', pid: 9 }],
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
        }
      },
      warnings: [],
      truncated: false
    }
  }
}

describe('136 MCP 只读工具 ops_host_profile / ops_host_profile_find', () => {
  beforeEach(() => {
    resetHostProfileStateForTest()
    mockState.connections = [makeSshConn()]
    mockState.probe = null
  })

  it('read_only 任务免审批执行，审计清空入参并记录 host_profile: evidenceRef，查找复用缓存', async () => {
    const probe = vi.fn(async () => rawProbe())
    mockState.probe = probe
    const audit = vi.fn()
    const requestApproval = vi.fn(async () => false)
    const tools = createOpsTools({
      scope: () => new Set(['host-1']),
      scopeRevision: (id) => (id === 'host-1' ? '2026-12-25T08:00:00.000Z' : undefined),
      taskSignal: () => new AbortController().signal,
      taskId: () => 'task-136',
      taskWriteBlock: () => '当前任务仅授权只读分析',
      audit,
      requestApproval
    })
    const profileTool = tools.find((tool) => tool.name === 'ops_host_profile')!
    const findTool = tools.find((tool) => tool.name === 'ops_host_profile_find')!
    expect(profileTool.write).toBeFalsy()
    expect(findTool.write).toBeFalsy()

    const profile = (await profileTool.handler({
      connectionId: 'host-1',
      sections: ['system', 'network']
    })) as Record<string, unknown>
    expect(profile.source).toBe('live')
    expect(profile.evidenceRef).toMatch(/^host_profile:[a-f0-9-]{36}$/)
    expect(profile.untrusted).toBe(true)
    expect(profile.sections).toEqual(['system', 'network'])
    expect(profile.profile).not.toHaveProperty('services')
    expect(requestApproval).not.toHaveBeenCalled()

    const found = (await findTool.handler({ connectionId: 'host-1', port: 8080 })) as Record<string, unknown>
    expect(found.source).toBe('cache')
    expect(found.summary).toContain('端口映射 1 个')
    expect(probe).toHaveBeenCalledTimes(1)
    expect(found.matches).toMatchObject({
      ports: [expect.objectContaining({ port: 8080, process: 'nginx', service: 'nginx.service', container: 'web' })]
    })

    expect(audit).toHaveBeenCalledTimes(2)
    expect(audit.mock.calls[0][0]).toMatchObject({ tool: 'ops_host_profile', status: 'ok' })
    expect(String(audit.mock.calls[0][0].args)).toContain('evidenceRef')
    expect(audit.mock.calls[1][0]).toMatchObject({ tool: 'ops_host_profile_find', status: 'ok' })
    expect(String(audit.mock.calls[1][0].args)).toContain('host_profile:')
  })

  it('拦截未授权连接、修订入参、取消和非法参数；探测失败记录审计错误', async () => {
    const audit = vi.fn()
    const ac = new AbortController()
    const tools = createOpsTools({
      scope: () => new Set(['host-1']),
      scopeRevision: (id) => (id === 'host-1' ? '2026-12-25T08:00:00.000Z' : undefined),
      taskSignal: () => ac.signal,
      audit,
      requestApproval: async () => false
    })
    const profileTool = tools.find((tool) => tool.name === 'ops_host_profile')!
    const findTool = tools.find((tool) => tool.name === 'ops_host_profile_find')!
    mockState.probe = vi.fn(async () => rawProbe())

    await expect(profileTool.handler({ connectionId: 'other-host' })).rejects.toThrow(/授权范围/)
    await expect(findTool.handler({ connectionId: 'other-host', port: 80 })).rejects.toThrow(/授权范围/)
    await expect(
      profileTool.handler({ connectionId: 'host-1', expectedRevision: '2026-12-25T08:00:00.000Z' })
    ).rejects.toThrow(/修订/)
    await expect(findTool.handler({ connectionId: 'host-1', port: 70000 })).rejects.toThrow(/1–65535/)
    await expect(profileTool.handler({ connectionId: 'host-1', sections: [] })).rejects.toThrow(/非空/)

    mockState.probe = vi.fn(async () => {
      throw new Error('目标主机缺少 /usr/bin/python3')
    })
    await expect(profileTool.handler({ connectionId: 'host-1' })).rejects.toThrow(/缺少 \/usr\/bin\/python3/)
    expect(audit.mock.calls.at(-1)?.[0]).toMatchObject({ tool: 'ops_host_profile', status: 'error' })

    ac.abort()
    await expect(profileTool.handler({ connectionId: 'host-1' })).rejects.toThrow(/已取消|失效/)
  })
})
