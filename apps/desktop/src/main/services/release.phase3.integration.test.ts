import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type {
  ReleaseApplication,
  ReleaseApplicationInput,
  ReleaseBatchRecord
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
  approveReleaseTicket,
  createReleaseTicket,
  executeRelease,
  executeReleaseBatch,
  getReleaseBatch,
  listReleaseTickets,
  prepareRelease,
  prepareReleaseBatch,
  saveReleaseApplication,
  waitForRelease
} from './release.service'
import { readReleaseRecords } from '../models/release.repository'

const testConnection: StoredConnection = {
  id: 'd3-ssh-p3-test',
  name: 'D3 三期测试',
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

const prodConnection: StoredConnection = {
  ...testConnection,
  id: 'd3-ssh-p3-prod',
  name: 'D3 三期生产',
  env: 'prod'
}

const target: SshTarget = {
  host: testConnection.host,
  port: testConnection.port,
  username: testConnection.username,
  password: process.env.OPS_TEST_D3_PASSWORD ?? 'ops_test_pwd',
  privateKey: '',
  passphrase: ''
}

const projectA = 'd3-rel-p3-a'
const projectB = 'd3-rel-p3-b'
const projectProd = 'd3-rel-p3-prod'

const compose = [
  'services:',
  '  app:',
  '    image: d3/busybox:local',
  '    pull_policy: never',
  '    environment:',
  '      - APP_TAG=${IMAGE_TAG}',
  '    command: ["/bin/sh", "-c", "while true; do echo phase3-${IMAGE_TAG}; sleep 5; done"]',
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

function appInput(overrides: Partial<ReleaseApplicationInput> = {}): ReleaseApplicationInput {
  return {
    name: 'D3 三期发布',
    description: '052 批量、工单与制品校验',
    env: 'test',
    connectionId: testConnection.id,
    project: projectA,
    composeContent: compose,
    envVars: [],
    health: { type: 'compose', windowMs: 10_000, intervalMs: 1_000 },
    artifactEnvKey: 'IMAGE_TAG',
    autoRollback: false,
    webhookProd: false,
    tagPatterns: ['v*'],
    registry: null,
    verifyImages: true,
    ...overrides
  }
}

async function waitPlan(id: string): Promise<ReleaseBatchRecord> {
  const started = Date.now()
  while (Date.now() - started < 600_000) {
    const record = await getReleaseBatch(id)
    if (record.status !== 'running') return record
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  throw new Error('批量计划执行超时')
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

describe.skipIf(!enabled)('052 D3 批量、工单与制品验收', () => {
  let appA: ReleaseApplication
  let appB: ReleaseApplication
  let prodApp: ReleaseApplication

  beforeAll(async () => {
    paths.userData = await mkdtemp(join(tmpdir(), 'opswharf-release-p3-'))
    targetState.connections = [{ ...testConnection }, { ...prodConnection }]
    targetState.target = { ...target }

    const image = await execRemote('docker image inspect d3/busybox:local >/dev/null 2>&1')
    if (image.code !== 0) throw new Error('D3 基础镜像 d3/busybox:local 不存在，请先启动 tests/d3')

    appA = await saveReleaseApplication(appInput({ name: '批量应用 A', project: projectA }))
    appB = await saveReleaseApplication(appInput({ name: '批量应用 B', project: projectB }))
    prodApp = await saveReleaseApplication(
      appInput({
        name: '生产应用',
        env: 'prod',
        connectionId: prodConnection.id,
        project: projectProd
      })
    )
  }, 60_000)

  afterAll(async () => {
    await cleanupProject(testConnection.id, projectA)
    await cleanupProject(testConnection.id, projectB)
    await cleanupProject(prodConnection.id, projectProd)
    if (paths.userData) await rm(paths.userData, { recursive: true, force: true })
  }, 120_000)

  it('REL3-02/11 批量发布两个应用并记录计划、批次与镜像 digest', async () => {
    const preview = await prepareReleaseBatch({
      name: 'D3 批量验收',
      items: [
        { applicationId: appA.id, imageTag: 'v1' },
        { applicationId: appB.id, imageTag: 'v1' }
      ],
      batchMode: 'count',
      batchCount: 2,
      batchPercent: 50,
      intervalMs: 0,
      stopOnFailure: true
    })
    expect(preview.batches.map((group) => group.itemIndexes.length)).toEqual([1, 1])

    const started = await executeReleaseBatch({ previewId: preview.previewId })
    const plan = await waitPlan(started.id)
    expect(plan.status).toBe('succeeded')
    expect(plan.items.map((item) => item.status)).toEqual(['succeeded', 'succeeded'])

    const records = await readReleaseRecords()
    const planRecords = records.filter((item) => item.planId === plan.id)
    expect(planRecords).toHaveLength(2)
    expect(planRecords.map((item) => item.planBatchIndex).sort()).toEqual([1, 2])
    for (const record of planRecords) {
      expect(record.status).toBe('succeeded')
      expect(record.imageDigests[0]?.digest).toMatch(/^sha256:[a-f0-9]{64}$/)
    }

    const env = await execRemote(
      `ids=$(docker ps -aq --filter label=com.docker.compose.project=${projectA}); ` +
        `[ -z "$ids" ] || docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' $ids`
    )
    expect(env.stdout).toContain('APP_TAG=v1')
  }, 300_000)

  it('REL3-05/06 生产发布缺工单拒绝，批准后发布并核销', async () => {
    await expect(
      prepareRelease({ applicationId: prodApp.id, imageTag: 'v2' })
    ).rejects.toThrow('生产发布必须关联已通过的审批工单')

    const ticket = await createReleaseTicket({
      applicationId: prodApp.id,
      imageTag: 'v2',
      reason: 'D3 工单验收',
      requester: 'D3 测试'
    })
    await approveReleaseTicket({ ticketId: ticket.id, approver: 'D3 审批人' })

    const preview = await prepareRelease({
      applicationId: prodApp.id,
      imageTag: 'v2',
      ticketId: ticket.id
    })
    expect(preview.ticketId).toBe(ticket.id)
    expect(preview.artifactChecks[0]?.digest).toMatch(/^sha256:/)

    const started = await executeRelease({
      previewId: preview.previewId,
      confirmedName: prodConnection.name
    })
    const final = await waitForRelease(started.id)
    expect(final.status).toBe('succeeded')
    expect(final.ticketId).toBe(ticket.id)
    expect(final.imageDigests[0]?.digest).toMatch(/^sha256:/)

    const tickets = await listReleaseTickets(prodApp.id)
    expect(tickets[0]).toMatchObject({ status: 'used', releaseId: final.id })
  }, 300_000)
})
