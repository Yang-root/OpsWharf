import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  ComposeDeployInput,
  DeployDetail,
  DeployPreview,
  ReleaseApplicationInput,
  ReleaseRecord
} from '../../shared/api'
import type { StoredConnection } from '../models/connection.repository'

const paths = vi.hoisted(() => ({ userData: '' }))

const state = vi.hoisted(() => ({
  connections: [] as StoredConnection[],
  prepared: [] as ComposeDeployInput[],
  executeInputs: [] as Array<{ previewId: string; approvalId?: string; confirmedName?: string }>,
  detailStatus: 'succeeded' as DeployDetail['status'],
  healthStatus: 'passed' as DeployDetail['healthStatus'],
  rollbackCompose: 'services:\n  app:\n    image: nginx:old\n',
  version: 1,
  audits: [] as Array<Record<string, unknown>>
}))

vi.mock('electron', () => ({
  app: {
    getPath: () => paths.userData
  }
}))

vi.mock('../models/connection.repository', () => ({
  readConnections: vi.fn(async () => state.connections)
}))

vi.mock('./deploy.service', () => ({
  initializeDeployService: vi.fn(async () => {}),
  prepareDeploy: vi.fn(async (input: ComposeDeployInput) => {
    state.prepared.push(input)
    const connection = state.connections.find((item) => item.id === input.connectionId)
    const preview: DeployPreview = {
      previewId: `deploy-preview-${state.prepared.length}`,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      connectionId: input.connectionId,
      connectionName: connection?.name ?? '',
      env: connection?.env ?? 'test',
      project: input.project,
      version: state.version,
      composeContent: input.composeContent,
      images: ['nginx:test'],
      ports: ['8080:80/tcp'],
      envKeys: input.env.map((item) => item.key),
      warnings: [],
      health: input.health,
      timeoutMs: input.timeoutMs,
      contentHash: 'a'.repeat(64)
    }
    return preview
  }),
  executeDeploy: vi.fn(
    async (input: { previewId: string; approvalId?: string; confirmedName?: string }) => {
      state.executeInputs.push(input)
      return { deployId: `deploy-${state.executeInputs.length}` }
    }
  ),
  waitForDeploy: vi.fn(async () => {}),
  getDeployDetail: vi.fn(async (deployId: string) => {
    const connection = state.connections[0]
    const detail: DeployDetail = {
      id: deployId,
      connectionId: connection?.id ?? '',
      connectionName: connection?.name ?? '',
      env: connection?.env ?? 'test',
      project: 'shop',
      version: state.version,
      contentHash: 'a'.repeat(64),
      status: state.detailStatus,
      healthStatus: state.healthStatus,
      steps: [],
      origin: 'ui',
      startedAt: '2026-01-01T00:00:00.000Z',
      finishedAt: '2026-01-01T00:00:10.000Z',
      durationMs: 10_000,
      approvalId: null,
      logs: ''
    }
    return detail
  }),
  getDeployComposeVersion: vi.fn(async () => state.rollbackCompose)
}))

vi.mock('../ai/audit', () => ({
  appendAiAudit: vi.fn(async (entry: unknown) => {
    state.audits.push(entry as Record<string, unknown>)
  })
}))

import {
  readReleaseRecords,
  upsertReleaseRecord,
  writeReleaseApplications,
  writeReleaseRecords
} from '../models/release.repository'
import { saveDeployRecord } from '../models/deploy.repository'
import {
  executeRelease,
  executeRollback,
  getRelease,
  initializeReleaseService,
  listReleaseApplications,
  prepareRelease,
  prepareRollback,
  removeReleaseApplication,
  saveReleaseApplication,
  waitForRelease
} from './release.service'

function connection(overrides: Partial<StoredConnection> = {}): StoredConnection {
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

function appInput(overrides: Partial<ReleaseApplicationInput> = {}): ReleaseApplicationInput {
  return {
    name: '订单服务',
    description: '订单 API',
    env: 'test',
    connectionId: 'conn-ssh-1',
    project: 'shop',
    composeContent: 'services:\n  app:\n    image: nginx:${IMAGE_TAG}\n',
    envVars: [{ key: 'SPRING_PROFILES_ACTIVE', value: 'test' }],
    health: { type: 'compose', windowMs: 60_000, intervalMs: 3_000 },
    artifactEnvKey: 'IMAGE_TAG',
    ...overrides
  }
}

function record(overrides: Partial<ReleaseRecord> = {}): ReleaseRecord {
  return {
    id: 'rel-old',
    applicationId: 'app-1',
    applicationName: '订单服务',
    env: 'test',
    connectionId: 'conn-ssh-1',
    connectionName: 'D3 Docker',
    project: 'shop',
    imageTag: 'v3',
    deployId: 'deploy-old',
    deployVersion: 3,
    status: 'succeeded',
    healthStatus: 'passed',
    rollbackOf: null,
    message: '发布成功',
    startedAt: '2026-01-01T00:00:00.000Z',
    finishedAt: '2026-01-01T00:00:10.000Z',
    ...overrides
  }
}

beforeAll(async () => {
  paths.userData = await mkdtemp(join(tmpdir(), 'ops-release-service-'))
})

afterAll(async () => {
  if (paths.userData) await rm(paths.userData, { recursive: true, force: true })
})

beforeEach(async () => {
  state.connections = [connection()]
  state.prepared.length = 0
  state.executeInputs.length = 0
  state.detailStatus = 'succeeded'
  state.healthStatus = 'passed'
  state.version = 1
  state.audits.length = 0
  await writeReleaseApplications([])
  await writeReleaseRecords([])
})

describe('发布应用管理', () => {
  it('保存、按环境排序并支持按 id 更新名称', async () => {
    const created = await saveReleaseApplication(appInput())
    expect(created.id).toBeTruthy()
    expect(created.createdAt).toBeTruthy()

    const updated = await saveReleaseApplication(
      appInput({ id: created.id, name: '订单服务 v2', description: '更新说明' })
    )
    expect(updated.id).toBe(created.id)
    expect(updated.name).toBe('订单服务 v2')
    expect(updated.createdAt).toBe(created.createdAt)

    const items = await listReleaseApplications()
    expect(items).toHaveLength(1)
    expect(items[0].name).toBe('订单服务 v2')
  })

  it('同一环境同名应用冲突，不同环境可同名', async () => {
    await saveReleaseApplication(appInput())
    state.connections.push(
      connection({ id: 'conn-ssh-2', name: '测试机 2', env: 'test' }),
      connection({ id: 'conn-ssh-prod', name: '生产机', env: 'prod' })
    )
    await expect(
      saveReleaseApplication(appInput({ connectionId: 'conn-ssh-2' }))
    ).rejects.toThrow('同一环境下已存在同名应用')

    const prod = await saveReleaseApplication(
      appInput({ connectionId: 'conn-ssh-prod', env: 'prod' })
    )
    expect(prod.env).toBe('prod')
  })

  it('拒绝非 SSH 连接、环境不一致与不存在的连接', async () => {
    state.connections = [connection({ type: 'mysql' })]
    await expect(saveReleaseApplication(appInput())).rejects.toThrow('仅支持 SSH 连接')

    state.connections = [connection()]
    await expect(saveReleaseApplication(appInput({ env: 'prod' }))).rejects.toThrow(
      '应用环境必须与连接环境一致'
    )
    await expect(
      saveReleaseApplication(appInput({ connectionId: 'missing' }))
    ).rejects.toThrow('连接不存在')
  })

  it('有进行中发布的应用不能删除', async () => {
    const created = await saveReleaseApplication(appInput())
    await upsertReleaseRecord(
      record({ id: 'rel-running', applicationId: created.id, status: 'running', finishedAt: null })
    )
    await expect(removeReleaseApplication(created.id)).rejects.toThrow('进行中的发布')

    await writeReleaseRecords([])
    await removeReleaseApplication(created.id)
    expect(await listReleaseApplications()).toHaveLength(0)
  })
})

describe('发布预览与执行', () => {
  it('预览把镜像 tag 注入制品变量并透出应用信息', async () => {
    const app = await saveReleaseApplication(appInput())
    const preview = await prepareRelease({ applicationId: app.id, imageTag: ' v2 ' })

    expect(state.prepared[0].env).toEqual([
      { key: 'SPRING_PROFILES_ACTIVE', value: 'test' },
      { key: 'IMAGE_TAG', value: 'v2' }
    ])
    expect(preview).toMatchObject({
      applicationId: app.id,
      applicationName: '订单服务',
      connectionName: 'D3 Docker',
      env: 'test',
      project: 'shop',
      imageTag: 'v2',
      envKeys: ['SPRING_PROFILES_ACTIVE', 'IMAGE_TAG']
    })
    expect(preview.deployPreview.previewId).toBe('deploy-preview-1')
  })

  it('非法镜像 tag 与应用不存在时拒绝预览', async () => {
    const app = await saveReleaseApplication(appInput())
    await expect(
      prepareRelease({ applicationId: app.id, imageTag: 'bad tag' })
    ).rejects.toThrow('镜像 tag 无效')
    await expect(
      prepareRelease({ applicationId: 'missing', imageTag: 'v1' })
    ).rejects.toThrow('发布应用不存在')
  })

  it('执行后落 running 记录，后台收尾为 succeeded 并写审计', async () => {
    const app = await saveReleaseApplication(appInput())
    const preview = await prepareRelease({ applicationId: app.id, imageTag: 'v2' })
    const started = await executeRelease({ previewId: preview.previewId })

    expect(started.status).toBe('running')
    expect(started.deployVersion).toBe(1)
    expect(state.executeInputs[0].previewId).toBe(preview.deployPreview.previewId)

    const final = await waitForRelease(started.id)
    expect(final.status).toBe('succeeded')
    expect(final.healthStatus).toBe('passed')
    expect((await getRelease(started.id)).message).toBe('发布成功')
    expect(state.audits).toHaveLength(1)
    expect(state.audits[0]).toMatchObject({ tool: 'ops_release_deploy', status: 'ok' })
  })

  it('部署失败不标记成功', async () => {
    state.detailStatus = 'failed'
    state.healthStatus = 'skipped'
    const app = await saveReleaseApplication(appInput())
    const preview = await prepareRelease({ applicationId: app.id, imageTag: 'v2' })
    const started = await executeRelease({ previewId: preview.previewId })
    const final = await waitForRelease(started.id)

    expect(final.status).toBe('failed')
    expect(final.message).toBe('部署失败')
    expect(state.audits[0]).toMatchObject({ status: 'error' })
  })

  it('预览一次性使用', async () => {
    const app = await saveReleaseApplication(appInput())
    const preview = await prepareRelease({ applicationId: app.id, imageTag: 'v2' })
    const started = await executeRelease({ previewId: preview.previewId })
    await expect(executeRelease({ previewId: preview.previewId })).rejects.toThrow(
      '预览不存在或已执行'
    )
    await waitForRelease(started.id)
  })

  it('生产连接需输入连接名确认，未确认不调用部署', async () => {
    state.connections = [connection({ id: 'conn-prod', name: '生产机', env: 'prod' })]
    const app = await saveReleaseApplication(
      appInput({ connectionId: 'conn-prod', env: 'prod' })
    )
    const preview = await prepareRelease({ applicationId: app.id, imageTag: 'v2' })
    await expect(executeRelease({ previewId: preview.previewId })).rejects.toThrow(
      '生产连接需输入连接名确认'
    )
    expect(state.executeInputs).toHaveLength(0)
  })

  it('Agent 来源必须携带审批标识', async () => {
    const app = await saveReleaseApplication(appInput())
    const missing = await prepareRelease(
      { applicationId: app.id, imageTag: 'v2' },
      { origin: 'agent' }
    )
    await expect(executeRelease({ previewId: missing.previewId })).rejects.toThrow(
      'Agent 发布缺少审批标识'
    )

    const approved = await prepareRelease(
      { applicationId: app.id, imageTag: 'v2' },
      { origin: 'agent' }
    )
    const started = await executeRelease({
      previewId: approved.previewId,
      approvalId: 'approval-1'
    })
    expect((await waitForRelease(started.id)).status).toBe('succeeded')
  })
})

describe('回滚', () => {
  it('使用上一成功版本的 Compose 归档并记录 rollbackOf', async () => {
    const app = await saveReleaseApplication(appInput())
    await upsertReleaseRecord(record({ applicationId: app.id }))

    const preview = await prepareRollback(app.id)
    expect(preview).toMatchObject({
      applicationId: app.id,
      imageTag: 'v3',
      rollbackOf: 'rel-old',
      targetDeployVersion: 3
    })
    expect(state.prepared[0].composeContent).toBe(state.rollbackCompose)

    const started = await executeRollback({ previewId: preview.previewId })
    expect(started.rollbackOf).toBe('rel-old')
    const final = await waitForRelease(started.id)
    expect(final.status).toBe('succeeded')
    expect(final.rollbackOf).toBe('rel-old')
    expect((await readReleaseRecords()).filter((item) => item.rollbackOf).length).toBe(1)
  })

  it('没有成功发布时拒绝回滚', async () => {
    const app = await saveReleaseApplication(appInput())
    await expect(prepareRollback(app.id)).rejects.toThrow('没有可回滚的成功发布')
  })
})

describe('启动恢复', () => {
  it('running 发布按部署记录改为终态，记录丢失时明确失败', async () => {
    const app = await saveReleaseApplication(appInput())
    await upsertReleaseRecord(
      record({
        id: 'rel-running',
        applicationId: app.id,
        status: 'running',
        deployId: 'deploy-interrupted',
        finishedAt: null
      })
    )
    await upsertReleaseRecord(
      record({
        id: 'rel-lost',
        applicationId: app.id,
        status: 'running',
        deployId: 'deploy-missing',
        finishedAt: null
      })
    )
    await saveDeployRecord({
      id: 'deploy-interrupted',
      connectionId: 'conn-ssh-1',
      connectionName: 'D3 Docker',
      env: 'test',
      project: 'shop',
      version: 4,
      contentHash: 'a'.repeat(64),
      status: 'interrupted',
      healthStatus: 'skipped',
      steps: [],
      origin: 'ui',
      startedAt: '2026-01-01T00:00:00.000Z',
      finishedAt: '2026-01-01T00:00:10.000Z',
      durationMs: 10_000,
      approvalId: null,
      logs: ''
    })

    await initializeReleaseService()

    expect(await getRelease('rel-running')).toMatchObject({
      status: 'failed',
      message: '部署已中断，发布状态未知'
    })
    expect(await getRelease('rel-lost')).toMatchObject({
      status: 'failed',
      message: '部署记录已丢失，发布状态未知'
    })
  })
})
