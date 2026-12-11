import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type {
  ReleaseApplication,
  ReleaseApplicationInput,
  ReleaseObservationConfig
} from '../../shared/api'
import type { SshTarget } from '../connectors/ssh.connector'
import type { StoredConnection } from '../models/connection.repository'

const enabled = process.env.OPS_TEST_D3 === '1'

const paths = vi.hoisted(() => ({ userData: '' }))
const targetState = vi.hoisted(() => ({
  connections: [] as StoredConnection[],
  target: null as unknown as SshTarget
}))

vi.mock('electron', () => ({
  app: {
    getPath: () => paths.userData
  }
}))

vi.mock('./ssh.service', () => ({
  resolveSshTarget: vi.fn(async (connectionId: string) => {
    const connection = targetState.connections.find((item) => item.id === connectionId)
    if (!connection) throw new Error('连接不存在')
    return { connection, target: targetState.target }
  })
}))

vi.mock('../models/connection.repository', () => ({
  readConnections: vi.fn(async () => targetState.connections)
}))

import { connectSshClient } from '../connectors/ssh.connector'
import { readReleaseRecords } from '../models/release.repository'
import { waitForObservation } from './release.observation'
import {
  executeRelease,
  prepareRelease,
  saveReleaseApplication,
  waitForRelease
} from './release.service'

const testConnection: StoredConnection = {
  id: 'd3-ssh-p4-test',
  name: 'D3 四期测试',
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
  host: testConnection.host,
  port: testConnection.port,
  username: testConnection.username,
  password: process.env.OPS_TEST_D3_PASSWORD ?? 'ops_test_pwd',
  privateKey: '',
  passphrase: ''
}

const projectA = 'd3-rel-p4-a'
const projectB = 'd3-rel-p4-b'
const blockerName = 'd3-rel-p4-block'

const compose = (port?: number): string =>
  [
    'services:',
    '  app:',
    '    image: d3/busybox:local',
    '    pull_policy: never',
    '    environment:',
    '      - APP_TAG=${IMAGE_TAG}',
    ...(port ? ['    ports:', `      - "${port}:80"`] : []),
    '    command: ["/bin/sh", "-c", "while true; do echo phase4-${IMAGE_TAG}; sleep 5; done"]',
    ''
  ].join('\n')

const observation: ReleaseObservationConfig = {
  enabled: true,
  windowSec: 60,
  intervalSec: 5,
  httpUrl: '',
  maxErrorRatePercent: 5,
  maxLatencyMs: 2000,
  errorKeywords: ['ERROR', 'panic']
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

function appInput(overrides: Partial<ReleaseApplicationInput> = {}): ReleaseApplicationInput {
  return {
    name: 'D3 四期发布',
    description: '053 检查与观察验收',
    env: 'test',
    connectionId: testConnection.id,
    project: projectA,
    composeContent: compose(),
    envVars: [],
    health: { type: 'compose', windowMs: 10_000, intervalMs: 1_000 },
    artifactEnvKey: 'IMAGE_TAG',
    autoRollback: false,
    webhookProd: false,
    tagPatterns: ['v*'],
    registry: null,
    verifyImages: true,
    migrationNote: '先执行 DB 迁移，再发布',
    observation,
    ...overrides
  }
}

async function cleanupProject(connectionId: string, project: string): Promise<void> {
  await execRemote(
    `ids=$(docker ps -aq --filter label=com.docker.compose.project=${project}); ` +
      `[ -z "$ids" ] || docker rm -f $ids >/dev/null 2>&1; ` +
      `rm -rf "$HOME/.opswharf/deploy/${connectionId}/${project}"`
  ).catch(() => {})
  await execRemote(`rmdir "$HOME/.opswharf/deploy/${connectionId}" 2>/dev/null || true`).catch(
    () => {}
  )
}

describe.skipIf(!enabled)('053 D3 发布前检查与发布后观察验收', () => {
  let appA: ReleaseApplication
  let appB: ReleaseApplication

  beforeAll(async () => {
    paths.userData = await mkdtemp(join(tmpdir(), 'opswharf-release-p4-'))
    targetState.connections = [{ ...testConnection }]
    targetState.target = { ...target }

    const image = await execRemote('docker image inspect d3/busybox:local >/dev/null 2>&1')
    if (image.code !== 0) throw new Error('D3 基础镜像 d3/busybox:local 不存在，请先启动 tests/d3')

    appA = await saveReleaseApplication(
      appInput({ name: '检查应用', project: projectA, composeContent: compose(18080) })
    )
    appB = await saveReleaseApplication(
      appInput({
        name: '观察失败应用',
        project: projectB,
        migrationNote: ''
      })
    )
  }, 60_000)

  afterAll(async () => {
    await execRemote(`docker rm -f ${blockerName} >/dev/null 2>&1`).catch(() => {})
    await cleanupProject(testConnection.id, projectA)
    await cleanupProject(testConnection.id, projectB)
    if (paths.userData) await rm(paths.userData, { recursive: true, force: true })
  }, 120_000)

  it('REL4-01~05 检查门禁：端口冲突停止，迁移说明人工确认后发布', async () => {
    await execRemote(
      `docker rm -f ${blockerName} >/dev/null 2>&1; ` +
        `docker run -d --name ${blockerName} -p 18080:80 d3/busybox:local sleep 300 >/dev/null`
    )

    const blocked = await prepareRelease({ applicationId: appA.id, imageTag: 'v1' })
    expect(blocked.precheck?.gate).toBe('stop')
    expect(blocked.precheck?.items.some((item) => item.status === 'blocked')).toBe(true)

    await execRemote(`docker rm -f ${blockerName} >/dev/null 2>&1`)
    const preview = await prepareRelease({ applicationId: appA.id, imageTag: 'v1' })
    expect(preview.precheck?.gate).toBe('manual')
    expect(preview.precheck?.items.map((item) => item.id)).toEqual(
      expect.arrayContaining(['disk', 'memory', 'ports', 'compose', 'dependency', 'migration'])
    )
    expect(preview.precheck?.items.find((item) => item.id === 'migration')?.status).toBe(
      'manual'
    )

    const started = await executeRelease({ previewId: preview.previewId })
    const final = await waitForRelease(started.id)
    expect(final.status).toBe('succeeded')
    expect(final.precheck?.gate).toBe('manual')

    await waitForObservation(started.id)
    const record = (await readReleaseRecords()).find((item) => item.id === started.id)
    expect(record?.observation?.status).toBe('passed')
    expect(record?.observation?.recommendation).toBe('none')
    expect(record?.observation?.samples.length).toBeGreaterThan(0)
  }, 300_000)

  it('REL4-07/08 容器被停止后观察失败并建议回滚', async () => {
    const preview = await prepareRelease({ applicationId: appB.id, imageTag: 'v1' })
    const started = await executeRelease({ previewId: preview.previewId })
    const final = await waitForRelease(started.id)
    expect(final.status).toBe('succeeded')

    await new Promise((resolve) => setTimeout(resolve, 6_000))
    await execRemote(
      `ids=$(docker ps -q --filter label=com.docker.compose.project=${projectB}); ` +
        `[ -z "$ids" ] || docker stop $ids >/dev/null`
    )

    await waitForObservation(started.id)
    const record = (await readReleaseRecords()).find((item) => item.id === started.id)
    expect(record?.observation?.status).toBe('failed')
    expect(record?.observation?.recommendation).toBe('rollback')
    expect(record?.observation?.message).toContain('容器异常')
  }, 300_000)
})
