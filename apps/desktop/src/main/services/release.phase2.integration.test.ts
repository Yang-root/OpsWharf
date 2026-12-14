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
import {
  executeRelease,
  listPromotionTargets,
  preparePromotion,
  prepareRelease,
  removeReleaseFreezeWindow,
  saveReleaseApplication,
  saveReleaseFreezeWindow,
  waitForRelease
} from './release.service'
import {
  readReleaseFreezeWindows,
  readReleaseRecords
} from '../models/release.repository'

const testConnection: StoredConnection = {
  id: 'd3-ssh-p2-test',
  name: 'D3 二期测试',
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

const localConnection: StoredConnection = {
  ...testConnection,
  id: 'd3-ssh-p2-local',
  name: 'D3 二期本地',
  env: 'local'
}

const target: SshTarget = {
  host: testConnection.host,
  port: testConnection.port,
  username: testConnection.username,
  password: process.env.OPS_TEST_D3_PASSWORD ?? 'ops_test_pwd',
  privateKey: '',
  passphrase: ''
}

const localProject = 'd3-rel-p2-local'
const testProject = 'd3-rel-p2-test'
const appName = 'D3 二期发布'

const successCompose = [
  'services:',
  '  app:',
  '    image: d3/busybox:local',
  '    pull_policy: never',
  '    environment:',
  '      - APP_TAG=${IMAGE_TAG}',
  '    command: ["/bin/sh", "-c", "while true; do echo phase2-${IMAGE_TAG}; sleep 5; done"]',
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

async function containerEnv(project: string): Promise<string> {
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
    name: appName,
    description: '051 D3 晋升与自动回滚',
    env: 'test',
    connectionId: testConnection.id,
    project: testProject,
    composeContent: successCompose,
    envVars: [],
    health: { type: 'compose', windowMs: 10_000, intervalMs: 1_000 },
    artifactEnvKey: 'IMAGE_TAG',
    autoRollback: true,
    webhookProd: false,
    tagPatterns: [],
    registry: null,
    verifyImages: false,
    ...overrides
  }
}

async function waitForAutoRollback(): Promise<ReleaseRecord> {
  for (let index = 0; index < 300; index += 1) {
    const rollback = (await readReleaseRecords()).find((item) => item.trigger === 'auto')
    if (rollback) return waitForRelease(rollback.id)
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  throw new Error('未生成自动回滚记录')
}

describe.skipIf(!enabled)('051 D3 晋升与自动回滚验收', () => {
  let localApp: ReleaseApplication
  let testApp: ReleaseApplication
  let localRelease: ReleaseRecord
  let promoted: ReleaseRecord

  beforeAll(async () => {
    paths.userData = await mkdtemp(join(tmpdir(), 'opswharf-release-p2-'))
    targetState.connections = [{ ...testConnection }, { ...localConnection }]
    targetState.target = { ...target }

    const image = await execRemote('docker image inspect d3/busybox:local >/dev/null 2>&1')
    if (image.code !== 0) throw new Error('D3 基础镜像 d3/busybox:local 不存在，请先启动 tests/d3')

    localApp = await saveReleaseApplication(
      appInput({
        env: 'local',
        connectionId: localConnection.id,
        project: localProject
      })
    )
    testApp = await saveReleaseApplication(appInput())
  }, 60_000)

  afterAll(async () => {
    for (const [connectionId, project] of [
      [localConnection.id, localProject],
      [testConnection.id, testProject]
    ]) {
      await execRemote(
        `ids=$(docker ps -aq --filter label=com.docker.compose.project=${project}); ` +
          `[ -z "$ids" ] || docker rm -f $ids >/dev/null 2>&1; ` +
          `rm -rf "$HOME/.opswharf/deploy/${connectionId}/${project}"`
      ).catch(() => {})
      await execRemote(`rmdir "$HOME/.opswharf/deploy/${connectionId}" 2>/dev/null || true`).catch(
        () => {}
      )
    }
    if (paths.userData) await rm(paths.userData, { recursive: true, force: true })
  }, 60_000)

  it('REL2-01/02 本地发布成功后晋升到测试环境并记录 promotionOf', async () => {
    const localPreview = await prepareRelease({ applicationId: localApp.id, imageTag: 'v1' })
    const localStarted = await executeRelease({ previewId: localPreview.previewId })
    localRelease = await waitForRelease(localStarted.id)
    expect(localRelease.status).toBe('succeeded')

    const targets = await listPromotionTargets(localApp.id)
    expect(targets.map((item) => item.application.id)).toEqual([testApp.id])
    expect(targets[0].sourceRelease?.id).toBe(localRelease.id)

    const preview = await preparePromotion({
      sourceReleaseId: localRelease.id,
      targetApplicationId: testApp.id
    })
    expect(preview).toMatchObject({
      env: 'test',
      imageTag: 'v1',
      promotionOf: localRelease.id,
      sourceEnv: 'local'
    })

    const started = await executeRelease({
      previewId: preview.previewId,
      confirmedName: testConnection.name
    })
    promoted = await waitForRelease(started.id)
    expect(promoted.status).toBe('succeeded')
    expect(promoted.promotionOf).toBe(localRelease.id)
    expect(await containerEnv(testProject)).toContain('APP_TAG=v1')
  }, 180_000)

  it('REL2-03/04 失败发布自动回滚到晋升版本且不递归', async () => {
    await saveReleaseApplication(
      appInput({ id: testApp.id, composeContent: failingCompose, autoRollback: true })
    )

    const preview = await prepareRelease({ applicationId: testApp.id, imageTag: 'v2' })
    const started = await executeRelease({
      previewId: preview.previewId,
      confirmedName: testConnection.name
    })
    const failed = await waitForRelease(started.id)
    expect(failed.status).toBe('failed')
    expect(failed.message).toContain('已触发自动回滚')

    const rollback = await waitForAutoRollback()
    expect(rollback).toMatchObject({
      rollbackOf: promoted.id,
      trigger: 'auto',
      autoRollback: true,
      status: 'succeeded'
    })
    expect(await containerEnv(testProject)).toContain('APP_TAG=v1')
    expect(
      (await readReleaseRecords()).filter((item) => item.trigger === 'auto')
    ).toHaveLength(1)
  }, 240_000)

  it('REL2-05 冻结窗口拦截预检，删除后恢复', async () => {
    const window = await saveReleaseFreezeWindow({
      env: 'test',
      weekdays: [0, 1, 2, 3, 4, 5, 6],
      startTime: '00:01',
      endTime: '00:00',
      reason: 'D3 冻结验收',
      enabled: true
    })
    await expect(
      prepareRelease({ applicationId: testApp.id, imageTag: 'v3' })
    ).rejects.toThrow('发布已冻结')

    await removeReleaseFreezeWindow(window.id)
    expect(await readReleaseFreezeWindows()).toHaveLength(0)
    const preview = await prepareRelease({ applicationId: testApp.id, imageTag: 'v3' })
    expect(preview.imageTag).toBe('v3')
  }, 60_000)
})
