import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DockerContainerInfo } from '../../shared/api'
import type { StoredConnection } from '../models/connection.repository'

const state = vi.hoisted(() => ({
  connection: null as unknown as StoredConnection,
  containers: [] as DockerContainerInfo[],
  actions: [] as Array<{ id: string; action: string }>,
  actionError: null as Error | null,
  audits: [] as Array<Record<string, unknown>>,
  connects: 0,
  ends: 0
}))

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
    connectSshClient: vi.fn(async () => {
      state.connects += 1
      return {
        end: () => {
          state.ends += 1
        }
      }
    })
  }
})

vi.mock('../connectors/docker.connector', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../connectors/docker.connector')>()
  return {
    ...actual,
    listDockerContainers: vi.fn(async () => state.containers.map((item) => ({ ...item }))),
    readDockerOverview: vi.fn(async () => ({
      version: '27.3.1',
      containers: state.containers.map((item) => ({ ...item })),
      projects: []
    })),
    readDockerContainerLogs: vi.fn(async () => ({ text: 'line-1\nline-2', truncated: false })),
    runDockerContainerAction: vi.fn(async (_client: unknown, id: string, action: string) => {
      if (state.actionError) throw state.actionError
      state.actions.push({ id, action })
    })
  }
})

vi.mock('../ai/audit', () => ({
  appendAiAudit: vi.fn(async (entry: unknown) => {
    state.audits.push(entry as Record<string, unknown>)
  })
}))

import { runDockerContainerAction } from '../connectors/docker.connector'
import {
  executeDockerAction,
  getDockerLogs,
  getDockerOverview,
  prepareDockerAction
} from './docker.service'

function baseConnection(overrides: Partial<StoredConnection> = {}): StoredConnection {
  return {
    id: 'conn-ssh',
    name: 'D3 Docker',
    type: 'ssh',
    host: '127.0.0.1',
    port: 22023,
    username: 'ops',
    database: '',
    env: 'test',
    readonly: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides
  }
}

function container(overrides: Partial<DockerContainerInfo> = {}): DockerContainerInfo {
  return {
    id: 'a'.repeat(64),
    name: 'shop-web-1',
    image: 'nginx:1.27',
    state: 'running',
    status: 'Up 2 hours (healthy)',
    ports: '0.0.0.0:80->80/tcp',
    project: 'shop',
    service: 'web',
    health: 'healthy',
    createdAt: '2026-12-10 09:00:00 +0800 CST',
    ...overrides
  }
}

const actionInput = {
  connectionId: 'conn-ssh',
  containerId: 'a'.repeat(64),
  action: 'restart' as const
}

beforeEach(() => {
  state.connection = baseConnection()
  state.containers = [container()]
  state.actions.length = 0
  state.actionError = null
  state.audits.length = 0
  state.connects = 0
  state.ends = 0
  vi.mocked(runDockerContainerAction).mockClear()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('Docker 容器动作预览', () => {
  it('读取容器并生成 60 秒预览，不执行动作', async () => {
    const preview = await prepareDockerAction({
      ...actionInput,
      containerId: 'a'.repeat(12)
    })

    expect(preview).toMatchObject({
      connectionId: 'conn-ssh',
      connectionName: 'D3 Docker',
      env: 'test',
      containerId: 'a'.repeat(64),
      containerName: 'shop-web-1',
      action: 'restart'
    })
    const ttl = new Date(preview.expiresAt).getTime() - Date.now()
    expect(ttl).toBeGreaterThan(59_000)
    expect(ttl).toBeLessThanOrEqual(60_000)
    expect(state.actions).toHaveLength(0)
    expect(state.ends).toBe(1)
  })

  it('短 ID 命中多个容器时拒绝', async () => {
    state.containers = [
      container({ id: 'abc111', name: 'one' }),
      container({ id: 'abc222', name: 'two' })
    ]

    await expect(
      prepareDockerAction({ ...actionInput, containerId: 'abc' })
    ).rejects.toThrow('前缀不唯一')
  })

  it('不支持的容器操作在连接前拒绝', async () => {
    await expect(
      prepareDockerAction({ ...actionInput, action: 'rm' as never })
    ).rejects.toThrow('只允许 start / stop / restart')
    expect(state.connects).toBe(0)
  })

  it('非 SSH 连接在预览阶段拒绝', async () => {
    state.connection = baseConnection({ type: 'mysql' })
    await expect(prepareDockerAction(actionInput)).rejects.toThrow('不是 SSH 类型')
  })
})

describe('Docker 容器动作执行', () => {
  it('复核通过后执行动作并写审计', async () => {
    const preview = await prepareDockerAction(actionInput)
    const result = await executeDockerAction({ previewId: preview.previewId })

    expect(result).toEqual({ ok: true, message: '容器已重启' })
    expect(state.actions).toEqual([{ id: 'a'.repeat(64), action: 'restart' }])
    expect(state.audits).toHaveLength(1)
    expect(state.audits[0]).toMatchObject({
      tool: 'ops_docker_action',
      status: 'ok',
      approval: 'not_required',
      connectionId: 'conn-ssh'
    })
    expect(String(state.audits[0].args)).not.toContain('nginx')
  })

  it('对象状态在预览后变化时拒绝执行', async () => {
    const preview = await prepareDockerAction(actionInput)
    state.containers = [container({ state: 'exited', status: 'Exited (0) 1 second ago' })]

    await expect(executeDockerAction({ previewId: preview.previewId })).rejects.toThrow(
      '状态已变化'
    )
    expect(state.actions).toHaveLength(0)
    expect(state.audits).toHaveLength(1)
    expect(state.audits[0]).toMatchObject({ status: 'error' })
  })

  it('容器被删除后拒绝执行', async () => {
    const preview = await prepareDockerAction(actionInput)
    state.containers = []

    await expect(executeDockerAction({ previewId: preview.previewId })).rejects.toThrow(
      '容器已不存在'
    )
    expect(state.actions).toHaveLength(0)
  })

  it('Agent 预览缺少审批标识时拒绝执行', async () => {
    const preview = await prepareDockerAction(actionInput, { origin: 'agent' })

    await expect(executeDockerAction({ previewId: preview.previewId })).rejects.toThrow(
      '缺少审批标识'
    )
    expect(state.actions).toHaveLength(0)
    expect(state.audits).toHaveLength(0)
  })

  it('Agent 携带审批标识后可执行，审计记录 allowed', async () => {
    const preview = await prepareDockerAction(actionInput, { origin: 'agent' })
    const result = await executeDockerAction({
      previewId: preview.previewId,
      approvalId: 'approval-1'
    })

    expect(result.ok).toBe(true)
    expect(state.audits[0]).toMatchObject({ approval: 'allowed', source: 'agent' })
  })

  it('生产连接必须输入正确的连接名', async () => {
    state.connection = baseConnection({ env: 'prod' })
    const preview = await prepareDockerAction(actionInput)

    await expect(executeDockerAction({ previewId: preview.previewId })).rejects.toThrow(
      '生产连接需输入连接名确认'
    )
    expect(state.actions).toHaveLength(0)

    const second = await prepareDockerAction(actionInput)
    const result = await executeDockerAction({
      previewId: second.previewId,
      confirmedName: 'D3 Docker'
    })
    expect(result.ok).toBe(true)
    expect(state.actions).toHaveLength(1)
  })

  it('预览过期后拒绝执行', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'))
    const preview = await prepareDockerAction(actionInput)

    vi.setSystemTime(new Date('2026-01-01T00:01:01.000Z'))
    await expect(executeDockerAction({ previewId: preview.previewId })).rejects.toThrow(
      '预览已过期'
    )
  })

  it('同一个预览不能执行两次', async () => {
    const preview = await prepareDockerAction(actionInput)
    await executeDockerAction({ previewId: preview.previewId })

    await expect(executeDockerAction({ previewId: preview.previewId })).rejects.toThrow(
      '预览不存在或已执行'
    )
  })

  it('连接信息在预览后变化时拒绝执行', async () => {
    const preview = await prepareDockerAction(actionInput)
    state.connection = baseConnection({ name: 'Renamed' })

    await expect(executeDockerAction({ previewId: preview.previewId })).rejects.toThrow(
      '连接信息已变更'
    )
    expect(state.actions).toHaveLength(0)
  })

  it('动作执行失败时抛出可读错误并记录失败审计', async () => {
    const preview = await prepareDockerAction(actionInput)
    state.actionError = new Error('当前用户没有 Docker 权限')

    await expect(executeDockerAction({ previewId: preview.previewId })).rejects.toThrow(
      'Docker 权限'
    )
    expect(state.audits[0]).toMatchObject({ status: 'error' })
  })
})

describe('Docker 只读浏览', () => {
  it('概览与日志复用短连接并在结束后关闭', async () => {
    const overview = await getDockerOverview({ connectionId: 'conn-ssh' })
    expect(overview.version).toBe('27.3.1')
    expect(overview.containers).toHaveLength(1)

    const logs = await getDockerLogs({
      connectionId: 'conn-ssh',
      containerId: 'abc',
      tail: 100
    })
    expect(logs).toEqual({ text: 'line-1\nline-2', truncated: false })
    expect(state.ends).toBe(2)
  })

  it('缺少连接 ID 时拒绝', async () => {
    await expect(getDockerOverview({ connectionId: ' ' })).rejects.toThrow('连接 ID 不能为空')
  })
})
