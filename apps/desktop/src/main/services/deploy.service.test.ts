import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ComposeDeployInput, DeployDetail } from '../../shared/api'
import type { StoredConnection } from '../models/connection.repository'
import { saveDeployRecord } from '../models/deploy.repository'
import { connectSshClient } from '../connectors/ssh.connector'

const state = vi.hoisted(() => ({
  connection: null as unknown as StoredConnection,
  realpathOverride: '' as string,
  writes: [] as Array<{ path: string; content: string; mode?: number }>,
  unlinked: [] as string[],
  configOutput: JSON.stringify({
    services: {
      web: {
        image: 'nginx:1.27',
        ports: [{ published: '8080', target: 80, protocol: 'tcp' }]
      }
    }
  }),
  composeHealth: [{ service: 'web', state: 'running', health: 'healthy', exitCode: null }] as Array<{
    service: string
    state: string
    health: 'none' | 'healthy' | 'unhealthy' | 'starting'
    exitCode: number | null
  }>,
  composeHealthSequence: null as Array<
    Array<{
      service: string
      state: string
      health: 'none' | 'healthy' | 'unhealthy' | 'starting'
      exitCode: number | null
    }>
  > | null,
  httpCode: 200 as number | null,
  upResult: {
    stdout: '',
    stderr: '',
    truncated: false,
    timedOut: false,
    cancelled: false,
    exitCode: 0 as number | null,
    signal: null as string | null
  },
  upOutput: 'Creating shop-web-1 ... done\n',
  holdUp: false,
  releaseUp: null as null | (() => void),
  upCalls: 0,
  cancelCalls: 0,
  audits: [] as Array<Record<string, unknown>>,
  saved: [] as DeployDetail[],
  archived: [] as Array<{ connectionId: string; project: string; version: number; content: string }>,
  nextVersion: 1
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
    connectSshClient: vi.fn(async () => ({ end: vi.fn() })),
    openSftp: vi.fn(async () => ({
      mkdir: (_path: string, _options: unknown, callback: () => void) => callback(),
      realpath: (path: string, callback: (error: Error | null, resolved: string) => void) => {
        if (path === '.') {
          callback(null, '/home/ops')
          return
        }
        callback(null, state.realpathOverride || path)
      },
      unlink: (path: string, callback: () => void) => {
        state.unlinked.push(path)
        callback()
      },
      rmdir: (_path: string, callback: () => void) => callback()
    })),
    writeSshFile: vi.fn(async (_sftp: unknown, path: string, content: string, mode?: number) => {
      state.writes.push({ path, content, mode })
    })
  }
})

vi.mock('../connectors/docker.connector', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../connectors/docker.connector')>()
  return {
    ...actual,
    probeDockerDaemon: vi.fn(async () => '27.3.1'),
    listDockerContainers: vi.fn(async () => []),
    runComposeConfig: vi.fn(async () => state.configOutput),
    listDockerComposePsRecords: vi.fn(async () => {
      if (state.composeHealthSequence?.length) {
        return state.composeHealthSequence.length > 1
          ? state.composeHealthSequence.shift()!
          : state.composeHealthSequence[0]
      }
      return state.composeHealth
    }),
    probeHttpHealth: vi.fn(async () => state.httpCode),
    startComposeUp: vi.fn(
      (
        _client: unknown,
        _options: unknown,
        _timeout: number,
        onOutput?: (stream: 'stdout' | 'stderr', chunk: string) => void
      ) => {
        state.upCalls += 1
        onOutput?.('stdout', state.upOutput)
        if (state.holdUp) {
          return {
            done: new Promise((resolve) => {
              state.releaseUp = () => resolve({ ...state.upResult, cancelled: true })
            }),
            cancel: () => {
              state.cancelCalls += 1
              state.releaseUp?.()
            }
          }
        }
        return {
          done: Promise.resolve({ ...state.upResult }),
          cancel: () => {
            state.cancelCalls += 1
          }
        }
      }
    )
  }
})

vi.mock('../ai/audit', () => ({
  appendAiAudit: vi.fn(async (entry: unknown) => {
    state.audits.push(entry as Record<string, unknown>)
  })
}))

vi.mock('../models/deploy.repository', () => ({
  nextDeployVersion: vi.fn(async () => state.nextVersion),
  archiveComposeVersion: vi.fn(
    async (connectionId: string, project: string, version: number, content: string) => {
      state.archived.push({ connectionId, project, version, content })
      return `/fake/v${version}.yaml`
    }
  ),
  saveDeployRecord: vi.fn(async (detail: DeployDetail) => {
    state.saved.push(detail)
  }),
  listDeployRecords: vi.fn(async () =>
    state.saved.map(({ logs: _logs, ...summary }) => summary)
  ),
  getDeployRecord: vi.fn(async (id: string) => state.saved.find((item) => item.id === id) ?? null),
  readComposeVersion: vi.fn(async () => 'services:\n  web:\n    image: nginx:1.27\n'),
  recoverInterruptedDeployments: vi.fn(async () => 0)
}))

import {
  cancelDeploy,
  executeDeploy,
  getDeployComposeVersion,
  getDeployDetail,
  prepareDeploy,
  resetDeployStateForTest,
  waitForDeploy
} from './deploy.service'

function baseConnection(overrides: Partial<StoredConnection> = {}): StoredConnection {
  return {
    id: 'conn-ssh-1',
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

function deployInput(overrides: Partial<ComposeDeployInput> = {}): ComposeDeployInput {
  return {
    connectionId: 'conn-ssh-1',
    project: 'shop',
    composeContent: 'services:\n  web:\n    image: nginx:1.27\n',
    env: [{ key: 'TAG', value: '1.27' }],
    health: { type: 'compose', windowMs: 60_000, intervalMs: 3_000 },
    timeoutMs: 300_000,
    ...overrides
  }
}

beforeEach(() => {
  resetDeployStateForTest()
  state.connection = baseConnection()
  state.realpathOverride = ''
  state.writes.length = 0
  state.unlinked.length = 0
  state.upResult = {
    stdout: '',
    stderr: '',
    truncated: false,
    timedOut: false,
    cancelled: false,
    exitCode: 0,
    signal: null
  }
  state.upOutput = 'Creating shop-web-1 ... done\n'
  state.composeHealth = [{ service: 'web', state: 'running', health: 'healthy', exitCode: null }]
  state.composeHealthSequence = null
  state.httpCode = 200
  state.holdUp = false
  state.releaseUp = null
  state.upCalls = 0
  state.cancelCalls = 0
  state.audits.length = 0
  state.saved.length = 0
  state.archived.length = 0
  state.nextVersion = 1
})

afterEach(() => {
  vi.useRealTimers()
})

describe('Compose 部署预览', () => {
  it.each([
    { host: 'other.invalid' }, { port: 2222 }, { username: 'another' },
    { hostKeyFingerprint: 'SHA256:changed' }, { updatedAt: '2026-12-17T00:00:00.000Z' }
  ])('同名同环境目标变化时作废预览 %o', async (change) => {
    const preview = await prepareDeploy(deployInput())
    const writes = state.writes.length
    Object.assign(state.connection, change)
    const request = { previewId: preview.previewId }
    await expect(executeDeploy(request)).rejects.toThrow('重新预览')
    await expect(executeDeploy(request)).rejects.toThrow('预览不存在')
    expect(state.upCalls).toBe(0)
    expect(state.writes).toHaveLength(writes)
    expect((await prepareDeploy(deployInput())).contentHash).not.toBe(preview.contentHash)
  })

  it('上传临时文件校验后清理，返回镜像、端口与哈希', async () => {
    const preview = await prepareDeploy(deployInput())

    expect(preview).toMatchObject({
      connectionId: 'conn-ssh-1',
      connectionName: 'D3 Docker',
      env: 'test',
      project: 'shop',
      version: 1,
      images: ['nginx:1.27'],
      ports: ['8080:80/tcp'],
      envKeys: ['TAG'],
      warnings: []
    })
    expect(preview.contentHash).toHaveLength(64)
    expect(state.writes).toHaveLength(2)
    expect(state.writes.every((item) => item.mode === 0o600)).toBe(true)
    expect(state.unlinked).toHaveLength(2)
    expect(state.writes[0].content).toContain('nginx:1.27')
  })

  it('临时目录 realpath 越界时拒绝且不写文件', async () => {
    state.realpathOverride = '/tmp/evil'
    await expect(prepareDeploy(deployInput())).rejects.toThrow('符号链接')
    expect(state.writes).toHaveLength(0)
  })

  it('项目名非法在连接前拒绝', async () => {
    await expect(prepareDeploy(deployInput({ project: 'Shop' }))).rejects.toThrow('项目名')
  })
})

describe('Compose 部署执行', () => {
  it('初始回执写入失败时禁止远端部署及重放', async () => {
    const preview = await prepareDeploy(deployInput())
    vi.mocked(connectSshClient).mockClear()
    vi.mocked(saveDeployRecord).mockRejectedValueOnce(Error('写入中断'))
    const input = { previewId: preview.previewId }
    await expect(executeDeploy(input)).rejects.toThrow('写入中断')
    await expect(executeDeploy(input)).rejects.toThrow('不存在或已执行')
    expect(connectSshClient).not.toHaveBeenCalled()
    expect(state.upCalls).toBe(0)
  })

  it('写入运行记录期间目标被替换，预检失败且不建立部署连接', async () => {
    const preview = await prepareDeploy(deployInput())
    vi.mocked(connectSshClient).mockClear()
    vi.mocked(saveDeployRecord).mockImplementationOnce(async () => {
      state.connection = baseConnection({ host: 'replaced.invalid' })
    })
    const { deployId } = await executeDeploy({ previewId: preview.previewId })
    await waitForDeploy(deployId)
    expect((await getDeployDetail(deployId)).status).toBe('failed')
    expect(connectSshClient).not.toHaveBeenCalled()
    expect(state.upCalls).toBe(0)
  })

  it('成功部署：步骤完成、实时输出、删除 .env、写审计', async () => {
    const preview = await prepareDeploy(deployInput())
    const { deployId } = await executeDeploy({ previewId: preview.previewId })
    await waitForDeploy(deployId)

    const detail = await getDeployDetail(deployId)
    expect(detail.status).toBe('succeeded')
    expect(detail.healthStatus).toBe('passed')
    expect(detail.steps.map((step) => `${step.id}:${step.status}`)).toEqual([
      'precheck:succeeded',
      'upload:succeeded',
      'deploy:succeeded',
      'health:succeeded',
      'result:succeeded'
    ])
    expect(detail.logs).toContain('Creating shop-web-1')
    expect(state.unlinked.some((path) => path.endsWith('/.env'))).toBe(true)
    expect(state.archived).toEqual([
      {
        connectionId: 'conn-ssh-1',
        project: 'shop',
        version: 1,
        content: 'services:\n  web:\n    image: nginx:1.27\n'
      }
    ])
    expect(state.saved.some((item) => item.status === 'succeeded')).toBe(true)
    expect(state.audits[0]).toMatchObject({ tool: 'ops_docker_deploy', status: 'ok' })
    expect(String(state.audits[0].args)).not.toContain('nginx:1.27')
  })

  it('健康检查未通过时整体失败，不标记成功', async () => {
    vi.useFakeTimers()
    state.composeHealth = [
      { service: 'web', state: 'running', health: 'unhealthy', exitCode: null }
    ]
    const preview = await prepareDeploy(
      deployInput({ health: { type: 'compose', windowMs: 10_000, intervalMs: 1_000 } })
    )
    const { deployId } = await executeDeploy({ previewId: preview.previewId })
    await vi.advanceTimersByTimeAsync(10_000)
    await waitForDeploy(deployId)

    const detail = await getDeployDetail(deployId)
    expect(detail.status).toBe('failed')
    expect(detail.healthStatus).toBe('failed')
    expect(detail.steps.find((step) => step.id === 'health')?.status).toBe('failed')
    expect(detail.steps.find((step) => step.id === 'result')?.status).toBe('skipped')
  })

  it('首次探到 running 但容器随后退出时仍判定失败', async () => {
    vi.useFakeTimers()
    state.composeHealthSequence = [
      [{ service: 'web', state: 'running', health: 'healthy', exitCode: null }],
      [{ service: 'web', state: 'exited', health: 'none', exitCode: 1 }]
    ]
    const preview = await prepareDeploy(
      deployInput({ health: { type: 'compose', windowMs: 10_000, intervalMs: 1_000 } })
    )
    const { deployId } = await executeDeploy({ previewId: preview.previewId })
    await vi.advanceTimersByTimeAsync(10_000)
    await waitForDeploy(deployId)

    const detail = await getDeployDetail(deployId)
    expect(detail.status).toBe('failed')
    expect(detail.healthStatus).toBe('failed')
    expect(detail.steps.find((step) => step.id === 'health')?.status).toBe('failed')
  })

  it('HTTP 健康检查通过后标记 passed', async () => {
    state.httpCode = 204
    const preview = await prepareDeploy(
      deployInput({
        health: {
          type: 'http',
          url: 'http://127.0.0.1:8080/health',
          windowMs: 10_000,
          intervalMs: 1_000
        }
      })
    )
    const { deployId } = await executeDeploy({ previewId: preview.previewId })
    await waitForDeploy(deployId)

    const detail = await getDeployDetail(deployId)
    expect(detail.status).toBe('succeeded')
    expect(detail.healthStatus).toBe('passed')
    expect(detail.steps.find((step) => step.id === 'health')?.detail).toBe('HTTP 204')
  })

  it('部署命令失败：失败步骤保留，后续步骤跳过', async () => {
    state.upResult = {
      ...state.upResult,
      exitCode: 1,
      stderr: 'Error response from daemon: port is already allocated'
    }
    const preview = await prepareDeploy(deployInput())
    const { deployId } = await executeDeploy({ previewId: preview.previewId })
    await waitForDeploy(deployId)

    const detail = await getDeployDetail(deployId)
    expect(detail.status).toBe('failed')
    expect(detail.steps.map((step) => `${step.id}:${step.status}`)).toEqual([
      'precheck:succeeded',
      'upload:succeeded',
      'deploy:failed',
      'health:skipped',
      'result:skipped'
    ])
    expect(detail.steps[2].detail).toContain('port is already allocated')
    expect(state.audits[0]).toMatchObject({ status: 'error' })
  })

  it('部署中取消后状态为 cancelled，不冒充成功', async () => {
    state.holdUp = true
    const preview = await prepareDeploy(deployInput())
    const { deployId } = await executeDeploy({ previewId: preview.previewId })
    await vi.waitFor(() => expect(state.upCalls).toBe(1))

    await cancelDeploy(deployId)
    await waitForDeploy(deployId)

    const detail = await getDeployDetail(deployId)
    expect(detail.status).toBe('cancelled')
    expect(detail.steps.find((step) => step.id === 'deploy')?.status).toBe('failed')
    expect(state.cancelCalls).toBe(1)
  })

  it('Agent 预览缺少审批标识时拒绝执行', async () => {
    const preview = await prepareDeploy(deployInput(), { origin: 'agent' })
    await expect(executeDeploy({ previewId: preview.previewId })).rejects.toThrow('缺少审批标识')
    expect(state.upCalls).toBe(0)
  })

  it('生产连接必须输入正确连接名', async () => {
    state.connection = baseConnection({ env: 'prod' })
    const preview = await prepareDeploy(deployInput())

    await expect(executeDeploy({ previewId: preview.previewId })).rejects.toThrow(
      '生产连接需输入连接名确认'
    )

    const second = await prepareDeploy(deployInput())
    const { deployId } = await executeDeploy({
      previewId: second.previewId,
      confirmedName: 'D3 Docker'
    })
    await waitForDeploy(deployId)
    expect((await getDeployDetail(deployId)).status).toBe('succeeded')
  })

  it('预览过期后拒绝执行', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'))
    const preview = await prepareDeploy(deployInput())

    vi.setSystemTime(new Date('2026-01-01T00:01:01.000Z'))
    await expect(executeDeploy({ previewId: preview.previewId })).rejects.toThrow('预览已过期')
  })

  it('按版本读取归档 Compose，并拒绝非法项目名', async () => {
    const content = await getDeployComposeVersion({
      connectionId: 'conn-ssh-1',
      project: 'shop',
      version: 2
    })
    expect(content).toContain('nginx:1.27')

    await expect(
      getDeployComposeVersion({ connectionId: 'conn-ssh-1', project: '../etc', version: 2 })
    ).rejects.toThrow('项目名')
  })
})
