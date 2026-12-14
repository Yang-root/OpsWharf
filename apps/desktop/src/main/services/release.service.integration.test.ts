import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type {
  ReleaseApplication,
  ReleaseApplicationInput,
  ReleaseRecord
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

vi.mock('../models/connection.repository', () => ({
  readConnections: vi.fn(async () => (targetState.connection ? [targetState.connection] : []))
}))

import { connectSshClient } from '../connectors/ssh.connector'
import {
  executeRelease,
  executeRollback,
  listReleaseApplications,
  prepareRelease,
  prepareRollback,
  saveReleaseApplication,
  waitForRelease
} from './release.service'
import { getDeployComposeVersion } from './deploy.service'

const connection: StoredConnection = {
  id: 'd3-ssh-release',
  name: 'D3 发布验收',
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

const project = 'd3-rel-app'
const successCompose = [
  'services:',
  '  app:',
  '    image: d3/busybox:local',
  '    pull_policy: never',
  '    environment:',
  '      - APP_TAG=${IMAGE_TAG}',
  '      - EXTRA=${EXTRA_TOKEN}',
  '    command: ["/bin/sh", "-c", "while true; do echo release-${IMAGE_TAG}; sleep 5; done"]',
  ''
].join('\n')
const failingCompose = [
  'services:',
  '  app:',
  '    image: d3/busybox:local',
  '    pull_policy: never',
  '    command: ["/bin/sh", "-c", "exit 1"]',
  ''
].join('\n')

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

/** 读取应用容器（项目内唯一）的环境变量，用于确认制品 tag 实际生效。 */
async function containerEnv(): Promise<string> {
  const names = await execRemote(
    `docker ps -q --filter label=com.docker.compose.project=${project}`
  )
  const id = names.stdout.trim()
  if (!id) return ''
  const env = await execRemote(`docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' ${id}`)
  return env.stdout
}

function appInput(overrides: Partial<ReleaseApplicationInput> = {}): ReleaseApplicationInput {
  return {
    name: 'D3 发布验收',
    description: '050 D3 真机发布与回滚',
    env: 'test',
    connectionId: connection.id,
    project,
    composeContent: successCompose,
    envVars: [{ key: 'EXTRA_TOKEN', value: 'd3-secret-value' }],
    health: { type: 'compose', windowMs: 10_000, intervalMs: 1_000 },
    artifactEnvKey: 'IMAGE_TAG',
    autoRollback: false,
    webhookProd: false,
    tagPatterns: [],
    registry: null,
    verifyImages: false,
    ...overrides
  }
}

describe.skipIf(!enabled)('050 T10 D3 真机发布/回滚验收', () => {
  let application: ReleaseApplication
  let firstRelease: ReleaseRecord

  beforeAll(async () => {
    paths.userData = await mkdtemp(join(tmpdir(), 'opswharf-release-d3-'))
    targetState.connection = { ...connection }
    targetState.target = { ...target }

    const image = await execRemote('docker image inspect d3/busybox:local >/dev/null 2>&1')
    if (image.code !== 0) throw new Error('D3 基础镜像 d3/busybox:local 不存在，请先启动 tests/d3')

    application = await saveReleaseApplication(appInput())
  }, 60_000)

  afterAll(async () => {
    await execRemote(
      `ids=$(docker ps -aq --filter label=com.docker.compose.project=${project}); ` +
        `[ -z "$ids" ] || docker rm -f $ids >/dev/null 2>&1; ` +
        `rm -rf "$HOME/.opswharf/deploy/${connection.id}/${project}"`
    ).catch(() => {})
    await execRemote(`rmdir "$HOME/.opswharf/deploy/${connection.id}" 2>/dev/null || true`).catch(
      () => {}
    )
    if (paths.userData) await rm(paths.userData, { recursive: true, force: true })
  }, 60_000)

  it('REL-01/02 应用可保存并返回真实预览', async () => {
    expect((await listReleaseApplications()).map((item) => item.id)).toContain(application.id)

    const preview = await prepareRelease({ applicationId: application.id, imageTag: 'v1' })
    expect(preview).toMatchObject({
      applicationId: application.id,
      applicationName: application.name,
      connectionName: connection.name,
      env: 'test',
      project,
      imageTag: 'v1'
    })
    expect(preview.images).toContain('d3/busybox:local')
    expect(preview.envKeys).toEqual(['EXTRA_TOKEN', 'IMAGE_TAG'])
    expect(preview.deployPreview.version).toBe(1)
    expect(JSON.stringify(preview)).not.toContain('d3-secret-value')

    const record = await executeRelease({ previewId: preview.previewId })
    firstRelease = await waitForRelease(record.id)
  }, 120_000)

  it('REL-03 发布成功、健康通过、制品 tag 注入容器', async () => {
    expect(firstRelease.status).toBe('succeeded')
    expect(firstRelease.healthStatus).toBe('passed')
    expect(firstRelease.message).toBe('发布成功')
    expect(firstRelease.deployVersion).toBe(1)

    const env = await containerEnv()
    expect(env).toContain('APP_TAG=v1')
    expect(env).toContain('EXTRA=d3-secret-value')

    const archived = await getDeployComposeVersion({
      connectionId: connection.id,
      project,
      version: firstRelease.deployVersion
    })
    expect(archived).toContain('d3/busybox:local')
    expect(archived).toContain('${IMAGE_TAG}')
  }, 60_000)

  it('REL-04 失败发布不记成功，REL-06 回滚到上一成功版本', async () => {
    await saveReleaseApplication(
      appInput({ id: application.id, name: application.name, composeContent: failingCompose })
    )

    const failingPreview = await prepareRelease({
      applicationId: application.id,
      imageTag: 'v2'
    })
    const failingStarted = await executeRelease({ previewId: failingPreview.previewId })
    const failing = await waitForRelease(failingStarted.id)
    expect(failing.status).toBe('failed')
    expect(failing.message).not.toBe('发布成功')

    const rollbackPreview = await prepareRollback(application.id)
    expect(rollbackPreview.rollbackOf).toBe(firstRelease.id)
    expect(rollbackPreview.targetDeployVersion).toBe(1)
    expect(rollbackPreview.imageTag).toBe('v1')

    const rollbackStarted = await executeRollback({ previewId: rollbackPreview.previewId })
    const rollback = await waitForRelease(rollbackStarted.id)
    expect(rollback.status).toBe('succeeded')
    expect(rollback.rollbackOf).toBe(firstRelease.id)
    expect(rollback.healthStatus).toBe('passed')

    const env = await containerEnv()
    expect(env).toContain('APP_TAG=v1')
  }, 180_000)
})
