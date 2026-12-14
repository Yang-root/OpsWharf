import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { SshTarget } from '../connectors/ssh.connector'
import type { StoredConnection } from '../models/connection.repository'

const enabled = process.env.OPS_TEST_SSH === '1'
const paths = vi.hoisted(() => ({ userData: '' }))
const targetState = vi.hoisted(() => ({
  connection: null as unknown as StoredConnection,
  target: null as unknown as SshTarget
}))

vi.mock('electron', () => ({
  app: {
    getPath: () => paths.userData
  }
}))

vi.mock('./ssh.service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./ssh.service')>()
  return {
    ...actual,
    resolveSshTarget: vi.fn(async () => ({
      connection: targetState.connection,
      target: targetState.target
    }))
  }
})

vi.mock('../models/connection.repository', () => ({
  readConnections: vi.fn(async () => [targetState.connection])
}))

import { getServiceLogs, getServiceStatus, prepareServiceAction } from './service.service'
import { listRunbooks, runRunbook } from './runbook.service'

const connection: StoredConnection = {
  id: 'd2-ssh',
  name: 'D2 SSH',
  type: 'ssh',
  host: process.env.OPS_TEST_SSH_HOST ?? '127.0.0.1',
  port: Number(process.env.OPS_TEST_SSH_PORT ?? '22022'),
  username: process.env.OPS_TEST_SSH_USER ?? 'ops',
  database: '',
  env: 'test',
  readonly: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z'
}

const target: SshTarget = {
  host: connection.host,
  port: connection.port,
  username: connection.username,
  password: process.env.OPS_TEST_SSH_PASSWORD ?? 'ops_test_pwd',
  privateKey: '',
  passphrase: ''
}

describe.skipIf(!enabled)('service.service D2 只读集成', () => {
  beforeAll(async () => {
    paths.userData = await mkdtemp(join(tmpdir(), 'opswharf-service-'))
    targetState.connection = connection
    targetState.target = target
  })

  afterAll(async () => {
    await rm(paths.userData, { recursive: true, force: true })
  })

  it('按进程匹配查询 sshd 状态', async () => {
    const status = await getServiceStatus({
      connectionId: connection.id,
      unit: 'sshd',
      backend: 'process',
      pattern: 'sshd'
    })
    expect(status.backend).toBe('process')
    expect(status.state).toBe('active')
    expect(status.processes.length).toBeGreaterThan(0)
  })

  it('按端口查询监听进程', async () => {
    const status = await getServiceStatus({
      connectionId: connection.id,
      unit: 'ssh-port',
      backend: 'process',
      port: 2222
    })
    expect(status.state).toBe('active')
    expect(status.ports).toContain(2222)
  })

  it('读取白名单日志文件', async () => {
    const logs = await getServiceLogs({
      connectionId: connection.id,
      unit: 'sshd',
      file: '/var/log/auth.log',
      lines: 5
    })
    expect(logs.source).toBe('file')
    expect(typeof logs.text).toBe('string')
  })

  it('systemd 不可用时返回明确状态而不抛错', async () => {
    const status = await getServiceStatus({
      connectionId: connection.id,
      unit: 'sshd.service',
      backend: 'systemd'
    })
    expect(['unknown', 'inactive', 'active', 'failed']).toContain(status.state)
  })

  it('生成动作预览但不执行', async () => {
    const preview = await prepareServiceAction({
      connectionId: connection.id,
      unit: 'sshd.service',
      action: 'restart'
    })
    expect(preview.connectionName).toBe(connection.name)
    expect(preview.action).toBe('restart')
    expect(new Date(preview.expiresAt).getTime()).toBeGreaterThan(Date.now())
  })

  it('内置服务健康手册可执行', async () => {
    const runbooks = await listRunbooks()
    const serviceHealth = runbooks.find((item) => item.id === 'builtin-service-health')
    expect(serviceHealth).toBeDefined()
    const summary = await runRunbook({
      runbookId: 'builtin-service-health',
      connectionId: connection.id,
      values: { unit: 'sshd.service' }
    })
    expect(summary.status).toBe('succeeded')
    expect(summary.steps[0]?.status).toBe('succeeded')
  })
})
