import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type {
  ComposeDeployInput,
  DeployDetail,
  DeployStep,
  DeploySummary
} from '../../shared/api'
import type { SshTarget } from '../connectors/ssh.connector'
import type { StoredConnection } from '../models/connection.repository'

const enabled = process.env.OPS_TEST_D3 === '1'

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

vi.mock('./ssh.service', () => ({
  resolveSshTarget: vi.fn(async () => ({
    connection: targetState.connection,
    target: targetState.target
  }))
}))

import { connectSshClient } from '../connectors/ssh.connector'
import {
  getDeployRecord,
  recoverInterruptedDeployments,
  saveDeployRecord
} from '../models/deploy.repository'
import {
  executeDockerAction,
  getDockerLogs,
  getDockerOverview,
  prepareDockerAction
} from './docker.service'
import {
  cancelDeploy,
  executeDeploy,
  getDeployComposeVersion,
  getDeployDetail,
  listDeploySummaries,
  prepareDeploy,
  resetDeployStateForTest,
  waitForDeploy
} from './deploy.service'

const connection: StoredConnection = {
  id: 'd3-ssh-0001',
  name: 'D3 Docker',
  type: 'ssh',
  host: process.env.OPS_TEST_D3_HOST ?? '127.0.0.1',
  port: Number(process.env.OPS_TEST_D3_PORT ?? '22023'),
  username: process.env.OPS_TEST_D3_USER ?? 'ops',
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
  password: process.env.OPS_TEST_D3_PASSWORD ?? 'ops_test_pwd',
  privateKey: '',
  passphrase: ''
}

const projects = [
  'd3-acc-success',
  'd3-acc-healthfail',
  'd3-acc-cancel',
  'd3-acc-timeout',
  'd3-acc-prod',
  'd3-acc-preview',
  'd3-acc-warn'
]

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function execRemote(
  command: string
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const client = await connectSshClient({ ...target })
  return new Promise((resolve, reject) => {
    client.exec(command, (error, stream) => {
      if (error) {
        client.end()
        reject(error)
        return
      }
      let stdout = ''
      let stderr = ''
      stream.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf8')
      })
      stream.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8')
      })
      stream.on('close', (code: number | null) => {
        client.end()
        resolve({ code, stdout, stderr })
      })
      stream.on('error', reject)
    })
  })
}

function compose(
  command: string,
  options: { privileged?: boolean; ports?: string[] } = {}
): string {
  return [
    'services:',
    '  app:',
    '    image: d3/busybox:local',
    '    pull_policy: never',
    ...(options.privileged ? ['    privileged: true'] : []),
    ...(options.ports?.length
      ? ['    ports:', ...options.ports.map((port) => `      - "${port}"`)]
      : []),
    `    command: ["/bin/sh", "-c", "${command}"]`,
    ''
  ].join('\n')
}

function deployInput(
  project: string,
  overrides: Partial<ComposeDeployInput> = {}
): ComposeDeployInput {
  return {
    connectionId: connection.id,
    project,
    composeContent: compose('while true; do echo d3-deploy-ready; sleep 5; done'),
    env: [{ key: 'D3_TOKEN', value: 'd3-secret-value' }],
    health: { type: 'compose', windowMs: 10_000, intervalMs: 1_000 },
    timeoutMs: 30_000,
    ...overrides
  }
}

async function deploy(
  input: ComposeDeployInput,
  confirmedName?: string
): Promise<{ deployId: string; detail: DeployDetail }> {
  const preview = await prepareDeploy(input)
  const { deployId } = await executeDeploy({
    previewId: preview.previewId,
    ...(confirmedName ? { confirmedName } : {})
  })
  await waitForDeploy(deployId)
  return { deployId, detail: await getDeployDetail(deployId) }
}

describe.skipIf(!enabled)('045 T10 D3 真机验收', () => {
  beforeAll(async () => {
    paths.userData = await mkdtemp(join(tmpdir(), 'opswharf-d3-'))
    targetState.connection = { ...connection }
    targetState.target = { ...target }
    resetDeployStateForTest()

    const image = await execRemote('docker image inspect d3/busybox:local >/dev/null 2>&1')
    if (image.code !== 0) throw new Error('D3 基础镜像 d3/busybox:local 不存在，请先启动 tests/d3')
  })

  afterAll(async () => {
    // 只清理验收项目，保留 d3-seed 供界面浏览
    for (const project of projects) {
      await execRemote(
        `ids=$(docker ps -aq --filter label=com.docker.compose.project=${project}); ` +
          `[ -z "$ids" ] || docker rm -f $ids >/dev/null 2>&1; ` +
          `rm -rf "$HOME/.opswharf/deploy/${connection.id}/${project}"`
      ).catch(() => {})
    }
    await execRemote(
      `rmdir "$HOME/.opswharf/deploy/${connection.id}" 2>/dev/null || true`
    ).catch(() => {})
    if (paths.userData) await rm(paths.userData, { recursive: true, force: true })
    resetDeployStateForTest()
  })

  it('P1 8 秒内读取 daemon、容器与 Compose 项目', async () => {
    const started = Date.now()
    const overview = await getDockerOverview({ connectionId: connection.id })
    const elapsed = Date.now() - started

    expect(elapsed).toBeLessThan(8_000)
    expect(overview.version).toMatch(/\d+\.\d+/)
    expect(overview.containers.some((item) => item.name === 'd3-seed-api-1')).toBe(true)
    expect(overview.projects.some((item) => item.name === 'd3-seed')).toBe(true)
  }, 30_000)

  it('P2/P3 容器元数据与日志尾部', async () => {
    const overview = await getDockerOverview({ connectionId: connection.id })
    const api = overview.containers.find((item) => item.name === 'd3-seed-api-1')
    expect(api).toBeTruthy()
    expect(api?.state).toBe('running')
    expect(api?.image).toContain('d3/busybox')
    expect(api?.project).toBe('d3-seed')
    expect(api?.service).toBe('api')

    const logs = await getDockerLogs({
      connectionId: connection.id,
      containerId: api?.id ?? '',
      tail: 50
    })
    expect(logs.text).toContain('d3-api heartbeat')
    expect(logs.truncated).toBe(false)
  }, 30_000)

  it('P4 restart 经预览确认后生效，非法动作与容器 ID 被拒绝', async () => {
    const before = await execRemote("docker inspect -f '{{.State.StartedAt}}' d3-seed-api-1")
    const overview = await getDockerOverview({ connectionId: connection.id })
    const api = overview.containers.find((item) => item.name === 'd3-seed-api-1')
    expect(api).toBeTruthy()

    const preview = await prepareDockerAction({
      connectionId: connection.id,
      containerId: api?.id ?? '',
      action: 'restart'
    })
    expect(preview.containerName).toBe('d3-seed-api-1')
    expect(preview.action).toBe('restart')
    expect(preview.env).toBe('test')

    const result = await executeDockerAction({ previewId: preview.previewId })
    expect(result.ok).toBe(true)

    await sleep(1_500)
    const after = await execRemote("docker inspect -f '{{.State.StartedAt}}' d3-seed-api-1")
    expect(after.stdout.trim()).not.toBe(before.stdout.trim())

    await expect(
      prepareDockerAction({
        connectionId: connection.id,
        containerId: api?.id ?? '',
        action: 'rm' as never
      })
    ).rejects.toThrow()
    await expect(
      getDockerLogs({
        connectionId: connection.id,
        containerId: '../../etc/passwd',
        tail: 20
      })
    ).rejects.toThrow()
  }, 45_000)

  it('R9 破坏性容器动作在服务层直接拒绝，不进入审批', async () => {
    const overview = await getDockerOverview({ connectionId: connection.id })
    const api = overview.containers.find((item) => item.name === 'd3-seed-api-1')
    expect(api).toBeTruthy()

    for (const action of [
      'rm',
      'rmi',
      'prune',
      'down',
      'exec',
      'system',
      'swarm',
      'plugin',
      'build',
      'push',
      'login'
    ]) {
      await expect(
        prepareDockerAction({
          connectionId: connection.id,
          containerId: api?.id ?? '',
          action: action as never
        })
      ).rejects.toThrow()
    }
  }, 30_000)

  it('R5 端口冲突在预览中告警，不阻断预览', async () => {
    await execRemote('docker rm -f d3-port-conflict >/dev/null 2>&1 || true')
    const started = await execRemote(
      'docker run -d --name d3-port-conflict -p 18080:80 d3/busybox:local /bin/sh -c "sleep 300"'
    )
    expect(started.code).toBe(0)
    try {
      const preview = await prepareDeploy(
        deployInput('d3-acc-port', {
          composeContent: compose('sleep 300', { ports: ['18080:80'] })
        })
      )
      expect(preview.ports).toEqual(['18080:80/tcp'])
      expect(preview.warnings.join(' ')).toContain('18080')
    } finally {
      await execRemote('docker rm -f d3-port-conflict >/dev/null 2>&1 || true')
    }
  }, 45_000)

  it('P5 预览展示镜像、端口、哈希、环境变量键名与风险提示', async () => {
    const preview = await prepareDeploy(deployInput('d3-acc-preview'))
    expect(preview.project).toBe('d3-acc-preview')
    expect(preview.images).toContain('d3/busybox:local')
    expect(preview.ports).toEqual([])
    expect(preview.envKeys).toEqual(['D3_TOKEN'])
    expect(preview.contentHash).toHaveLength(64)
    expect(preview.composeContent).toContain('services:')
    expect(JSON.stringify(preview)).not.toContain('d3-secret-value')

    const risky = await prepareDeploy(
      deployInput('d3-acc-warn', { composeContent: compose('sleep 300', { privileged: true }) })
    )
    expect(risky.warnings.join(' ')).toContain('privileged')

    await expect(prepareDeploy(deployInput('../bad'))).rejects.toThrow('项目名')
    await expect(
      prepareDeploy(
        deployInput('d3-acc-preview', {
          composeContent: 'services:\n  app:\n    image: [\n'
        })
      )
    ).rejects.toThrow()
  }, 45_000)

  it('P6/P14 部署成功、健康通过，远端只保留 compose.yaml', async () => {
    const { deployId, detail } = await deploy(deployInput('d3-acc-success'))
    expect(detail.status).toBe('succeeded')
    expect(detail.healthStatus).toBe('passed')
    expect(detail.steps.every((step) => step.status === 'succeeded')).toBe(true)
    expect(detail.logs.length).toBeGreaterThan(0)

    const remote = await execRemote(
      `test -f "$HOME/.opswharf/deploy/${connection.id}/d3-acc-success/v${detail.version}/compose.yaml" ` +
        `&& test ! -e "$HOME/.opswharf/deploy/${connection.id}/d3-acc-success/v${detail.version}/.env"; echo $?`
    )
    expect(remote.stdout.trim()).toBe('0')

    const archived = await getDeployComposeVersion({
      connectionId: connection.id,
      project: 'd3-acc-success',
      version: detail.version
    })
    expect(archived).toContain('d3/busybox:local')

    const history = await listDeploySummaries({
      connectionId: connection.id,
      project: 'd3-acc-success'
    })
    expect(history[0]?.id).toBe(deployId)
  }, 60_000)

  it('P7 部署命令成功但健康失败时，整体标记 failed', async () => {
    const { detail } = await deploy(
      deployInput('d3-acc-healthfail', {
        composeContent: compose('exit 1')
      })
    )
    expect(detail.status).toBe('failed')
    expect(detail.healthStatus).toBe('failed')
    expect(detail.steps.find((step) => step.id === 'health')?.status).toBe('failed')
    expect(detail.steps.find((step) => step.id === 'result')?.status).toBe('skipped')
  }, 60_000)

  it('P9 按历史版本重新部署时复用归档 Compose 并递增版本', async () => {
    const first = await deploy(deployInput('d3-acc-success', { baseVersion: undefined }))
    const archived = await getDeployComposeVersion({
      connectionId: connection.id,
      project: 'd3-acc-success',
      version: first.detail.version
    })
    expect(archived).toBeTruthy()

    const preview = await prepareDeploy(
      deployInput('d3-acc-success', {
        composeContent: archived ?? '',
        baseVersion: first.detail.version
      })
    )
    expect(preview.version).toBeGreaterThan(first.detail.version)
    expect(preview.composeContent).toContain('d3/busybox:local')
  }, 60_000)

  it('P11 生产连接必须输入正确连接名', async () => {
    const saved = targetState.connection
    targetState.connection = { ...connection, env: 'prod' }
    try {
      const preview = await prepareDeploy(deployInput('d3-acc-prod'))
      expect(preview.env).toBe('prod')
      await expect(executeDeploy({ previewId: preview.previewId })).rejects.toThrow(
        '生产连接需输入连接名确认'
      )

      const second = await prepareDeploy(deployInput('d3-acc-prod'))
      const { deployId } = await executeDeploy({
        previewId: second.previewId,
        confirmedName: connection.name
      })
      await waitForDeploy(deployId)
      expect((await getDeployDetail(deployId)).status).toBe('succeeded')
    } finally {
      targetState.connection = saved
    }
  }, 60_000)

  it('P12 部署中取消后状态为 cancelled，不冒充成功', async () => {
    const preview = await prepareDeploy(
      deployInput('d3-acc-cancel', {
        composeContent: compose('sleep 300')
      })
    )
    const { deployId } = await executeDeploy({ previewId: preview.previewId })
    await cancelDeploy(deployId)
    await waitForDeploy(deployId)

    const detail = await getDeployDetail(deployId)
    expect(detail.status).toBe('cancelled')
    expect(detail.status).not.toBe('succeeded')
  }, 60_000)

  it('R11 健康检查观察窗口超时后 failed，不标成功', async () => {
    const { detail } = await deploy(
      deployInput('d3-acc-timeout', {
        composeContent: compose('sleep 300'),
        health: {
          type: 'http',
          url: 'http://127.0.0.1:9/health',
          windowMs: 10_000,
          intervalMs: 1_000
        }
      })
    )
    expect(detail.status).toBe('failed')
    expect(detail.healthStatus).toBe('failed')
    expect(detail.steps.find((step) => step.id === 'health')?.status).toBe('failed')
    expect(detail.steps.find((step) => step.id === 'result')?.status).toBe('skipped')
  }, 60_000)

  it('P13 启动恢复将 running 部署改为 interrupted，不自动续跑', async () => {
    const now = new Date().toISOString()
    const steps: DeployStep[] = [
      {
        id: 'precheck',
        label: '预检',
        status: 'succeeded',
        startedAt: now,
        finishedAt: now,
        detail: 'Docker 27.3.1'
      },
      {
        id: 'upload',
        label: '上传配置',
        status: 'running',
        startedAt: now,
        finishedAt: null,
        detail: ''
      }
    ]
    const summary: DeploySummary = {
      id: `d3-interrupted-${Date.now()}`,
      connectionId: connection.id,
      connectionName: connection.name,
      env: 'test',
      project: 'd3-acc-success',
      version: 99,
      contentHash: 'a'.repeat(64),
      status: 'running',
      healthStatus: 'skipped',
      steps,
      origin: 'ui',
      startedAt: now,
      finishedAt: null,
      durationMs: null,
      approvalId: null
    }
    await saveDeployRecord({ ...summary, logs: 'partial output' })
    await recoverInterruptedDeployments()

    const record = await getDeployRecord(summary.id)
    expect(record?.status).toBe('interrupted')
    expect(record?.steps.find((step) => step.id === 'upload')?.status).toBe('failed')
    expect(record?.logs).toBe('partial output')
  }, 30_000)

  it('R6 未 prepare 或 preview 过期时拒绝执行', async () => {
    await expect(executeDeploy({ previewId: 'missing-preview' })).rejects.toThrow(
      '预览不存在'
    )
  })
})
