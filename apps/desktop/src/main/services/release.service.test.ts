import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  ComposeDeployInput,
  DeployDetail,
  DeployPreview,
  ReleaseApplicationInput,
  ReleaseBatchRecord,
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
  audits: [] as Array<Record<string, unknown>>,
  detailOverrides: {} as Record<
    string,
    { status: DeployDetail['status']; healthStatus: DeployDetail['healthStatus'] }
  >,
  artifactChecks: null as null | Array<{
    image: string
    digest: string | null
    status: 'found' | 'pulled' | 'missing' | 'skipped'
    detail: string
  }>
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
    const override = state.detailOverrides[deployId]
    const detail: DeployDetail = {
      id: deployId,
      connectionId: connection?.id ?? '',
      connectionName: connection?.name ?? '',
      env: connection?.env ?? 'test',
      project: 'shop',
      version: state.version,
      contentHash: 'a'.repeat(64),
      status: override?.status ?? state.detailStatus,
      healthStatus: override?.healthStatus ?? state.healthStatus,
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

vi.mock('./release.precheck', () => ({
  runReleasePrecheck: vi.fn(async () => ({
    gate: 'allow',
    items: [{ id: 'disk', label: '目标机磁盘', status: 'pass', detail: '可用空间 2 GB' }],
    baseline: null,
    checkedAt: new Date().toISOString(),
    durationMs: 0
  })),
  buildRecoveryPrecheck: vi.fn(() => ({
    gate: 'allow',
    items: [
      {
        id: 'recovery',
        label: '回滚恢复',
        status: 'pass',
        detail: '回滚为故障恢复动作，跳过发布前检查'
      }
    ],
    baseline: null,
    checkedAt: new Date().toISOString(),
    durationMs: 0
  }))
}))

vi.mock('./release.observation', () => ({
  reconcileRunningObservations: vi.fn(async () => {}),
  startReleaseObservation: vi.fn()
}))

vi.mock('./release.artifact', () => ({
  hasRegistrySecret: vi.fn(async () => false),
  registrySecretId: vi.fn((id: string) => `release-registry:${id}`),
  verifyReleaseImages: vi.fn(
    async (_application: unknown, images: string[]) =>
      state.artifactChecks ??
      images.map((image) => ({
        image,
        digest: null,
        status: 'skipped' as const,
        detail: '未开启制品校验'
      }))
  ),
  assertImageDigestsUnchanged: vi.fn(async () => {})
}))

import {
  readReleaseRecords,
  upsertReleaseRecord,
  upsertReleaseTicket,
  writeReleaseApplications,
  writeReleaseFreezeWindows,
  writeReleaseRecords,
  writeReleaseTickets
} from '../models/release.repository'
import { saveDeployRecord } from '../models/deploy.repository'
import { runReleasePrecheck } from './release.precheck'
import { startReleaseObservation } from './release.observation'
import {
  approveReleaseTicket,
  cancelReleaseTicket,
  createReleaseTicket,
  executeRelease,
  executeReleaseBatch,
  executeRollback,
  getRelease,
  getReleaseBatch,
  initializeReleaseService,
  listPromotionTargets,
  listReleaseApplications,
  listReleaseTickets,
  preparePromotion,
  prepareRelease,
  prepareReleaseBatch,
  prepareRollback,
  rejectReleaseTicket,
  removeReleaseApplication,
  saveReleaseApplication,
  saveReleaseFreezeWindow,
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
    autoRollback: false,
    webhookProd: false,
    tagPatterns: [],
    registry: null,
    verifyImages: false,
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
    promotionOf: null,
    planId: null,
    planBatchIndex: null,
    ticketId: null,
    imageDigests: [],
    trigger: 'ui',
    autoRollback: false,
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
  state.detailOverrides = {}
  state.artifactChecks = null
  await writeReleaseApplications([])
  await writeReleaseRecords([])
  await writeReleaseFreezeWindows([])
  await writeReleaseTickets([])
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

  it('成功发布且应用启用观察时启动发布后观察', async () => {
    const app = await saveReleaseApplication(
      appInput({
        observation: {
          enabled: true,
          windowSec: 120,
          intervalSec: 15,
          httpUrl: '',
          maxErrorRatePercent: 5,
          maxLatencyMs: 2000,
          errorKeywords: ['ERROR']
        }
      })
    )
    const preview = await prepareRelease({ applicationId: app.id, imageTag: 'v2' })
    const started = await executeRelease({ previewId: preview.previewId })
    await waitForRelease(started.id)
    expect(startReleaseObservation).toHaveBeenCalledWith(
      started.id,
      expect.objectContaining({ id: app.id })
    )
  })

  it('发布前检查停止项写入预览并拒绝执行', async () => {
    const app = await saveReleaseApplication(appInput())
    vi.mocked(runReleasePrecheck).mockResolvedValueOnce({
      gate: 'stop',
      items: [
        {
          id: 'disk',
          label: '目标机磁盘',
          status: 'blocked',
          detail: '可用空间 400 MB，低于 512 MB 停止阈值'
        }
      ],
      baseline: null,
      checkedAt: '2026-01-01T00:00:00.000Z',
      durationMs: 12
    })
    const preview = await prepareRelease({ applicationId: app.id, imageTag: 'v2' })
    expect(preview.precheck?.gate).toBe('stop')
    await expect(executeRelease({ previewId: preview.previewId })).rejects.toThrow(
      '发布前检查未通过'
    )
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
    expect(started.precheck?.gate).toBe('allow')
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

  it('应用内容变更或删除后旧预览不能部署', async () => {
    const app = await saveReleaseApplication(appInput())
    const input = { applicationId: app.id, imageTag: 'v2' }
    const preview = await prepareRelease(input)
    await saveReleaseApplication(appInput({ id: app.id, project: 'other' }))
    await expect(executeRelease({ previewId: preview.previewId })).rejects.toThrow('应用配置已变化')
    const changed = await prepareRelease(input)
    await removeReleaseApplication(app.id)
    await expect(executeRelease({ previewId: changed.previewId })).rejects.toThrow('发布应用不存在')
    expect(state.executeInputs).toHaveLength(0)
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
    const ticket = await createReleaseTicket({
      applicationId: app.id,
      imageTag: 'v2',
      reason: '生产发布'
    })
    await approveReleaseTicket({ ticketId: ticket.id })
    const preview = await prepareRelease({
      applicationId: app.id,
      imageTag: 'v2',
      ticketId: ticket.id
    })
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

describe('多环境晋升', () => {
  it('把低环境成功发布晋升到高环境同名应用并记录 promotionOf', async () => {
    state.connections = [
      connection(),
      connection({ id: 'conn-local', name: '本地 Docker', env: 'local' })
    ]
    const local = await saveReleaseApplication(
      appInput({ name: '订单服务', env: 'local', connectionId: 'conn-local' })
    )
    const target = await saveReleaseApplication(appInput({ name: '订单服务', env: 'test' }))
    await upsertReleaseRecord(
      record({
        id: 'rel-local-ok',
        applicationId: local.id,
        applicationName: local.name,
        env: 'local',
        connectionId: 'conn-local',
        connectionName: '本地 Docker',
        imageTag: 'v9',
        deployVersion: 2
      })
    )

    const targets = await listPromotionTargets(local.id)
    expect(targets.map((item) => item.application.id)).toEqual([target.id])
    expect(targets[0].sourceRelease?.id).toBe('rel-local-ok')

    const preview = await preparePromotion({
      sourceReleaseId: 'rel-local-ok',
      targetApplicationId: target.id
    })
    expect(preview).toMatchObject({
      applicationId: target.id,
      env: 'test',
      imageTag: 'v9',
      promotionOf: 'rel-local-ok',
      sourceEnv: 'local',
      sourceApplicationName: '订单服务'
    })
    expect(state.prepared[0].connectionId).toBe('conn-ssh-1')
    expect(state.prepared[0].composeContent).toBe(target.composeContent)

    const started = await executeRelease({ previewId: preview.previewId })
    expect(started.promotionOf).toBe('rel-local-ok')
    expect(started.trigger).toBe('ui')
    const final = await waitForRelease(started.id)
    expect(final.status).toBe('succeeded')
    expect(final.promotionOf).toBe('rel-local-ok')
  })

  it('拒绝不同名、降级与非成功发布', async () => {
    state.connections = [
      connection(),
      connection({ id: 'conn-local', name: '本地 Docker', env: 'local' }),
      connection({ id: 'conn-prod', name: '生产机', env: 'prod' })
    ]
    const local = await saveReleaseApplication(
      appInput({ name: '订单服务', env: 'local', connectionId: 'conn-local' })
    )
    const other = await saveReleaseApplication(appInput({ name: '其他服务', env: 'test' }))
    const prod = await saveReleaseApplication(
      appInput({ name: '订单服务', env: 'prod', connectionId: 'conn-prod' })
    )
    await upsertReleaseRecord(record({ id: 'rel-local-ok', applicationId: local.id }))
    await upsertReleaseRecord(record({ id: 'rel-prod-ok', applicationId: prod.id, env: 'prod' }))
    await upsertReleaseRecord(
      record({ id: 'rel-local-failed', applicationId: local.id, status: 'failed' })
    )

    await expect(
      preparePromotion({ sourceReleaseId: 'rel-local-ok', targetApplicationId: other.id })
    ).rejects.toThrow('同名应用')
    await expect(
      preparePromotion({ sourceReleaseId: 'rel-prod-ok', targetApplicationId: local.id })
    ).rejects.toThrow('更高环境')
    await expect(
      preparePromotion({ sourceReleaseId: 'rel-local-failed', targetApplicationId: other.id })
    ).rejects.toThrow('只有成功的发布')
  })
})

describe('失败自动回滚', () => {
  async function waitForAutoRollback(): Promise<ReleaseRecord> {
    for (let index = 0; index < 100; index += 1) {
      const rollback = (await readReleaseRecords()).find((item) => item.trigger === 'auto')
      if (rollback) return waitForRelease(rollback.id)
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    throw new Error('未生成自动回滚记录')
  }

  it('开启开关时失败发布自动回滚到上一成功版本并标记 auto', async () => {
    const app = await saveReleaseApplication(appInput({ autoRollback: true }))
    await upsertReleaseRecord(record({ id: 'rel-old', applicationId: app.id }))
    state.detailOverrides['deploy-1'] = { status: 'failed', healthStatus: 'skipped' }

    const preview = await prepareRelease({ applicationId: app.id, imageTag: 'v4' })
    const started = await executeRelease({ previewId: preview.previewId })
    const final = await waitForRelease(started.id)
    expect(final.status).toBe('failed')
    expect(final.message).toContain('已触发自动回滚')

    const rollback = await waitForAutoRollback()
    expect(rollback).toMatchObject({
      rollbackOf: 'rel-old',
      trigger: 'auto',
      autoRollback: true,
      status: 'succeeded'
    })
    expect(
      (await readReleaseRecords()).filter((item) => item.trigger === 'auto')
    ).toHaveLength(1)
  })

  it('关闭开关时只记录失败', async () => {
    const app = await saveReleaseApplication(appInput({ autoRollback: false }))
    await upsertReleaseRecord(record({ id: 'rel-old', applicationId: app.id }))
    state.detailStatus = 'failed'
    state.healthStatus = 'skipped'

    const preview = await prepareRelease({ applicationId: app.id, imageTag: 'v4' })
    const started = await executeRelease({ previewId: preview.previewId })
    const final = await waitForRelease(started.id)
    expect(final.status).toBe('failed')
    expect((await readReleaseRecords()).some((item) => item.rollbackOf)).toBe(false)
  })

  it('回滚记录本身失败不再递归', async () => {
    const app = await saveReleaseApplication(appInput({ autoRollback: true }))
    await upsertReleaseRecord(record({ id: 'rel-old', applicationId: app.id }))
    state.detailOverrides['deploy-1'] = { status: 'failed', healthStatus: 'skipped' }
    state.detailOverrides['deploy-2'] = { status: 'failed', healthStatus: 'skipped' }

    const preview = await prepareRelease({ applicationId: app.id, imageTag: 'v4' })
    const started = await executeRelease({ previewId: preview.previewId })
    await waitForRelease(started.id)

    const rollback = await waitForAutoRollback()
    expect(rollback.status).toBe('failed')
    expect(
      (await readReleaseRecords()).filter((item) => item.trigger === 'auto')
    ).toHaveLength(1)
  })
})

describe('发布冻结窗口', () => {
  const allWeek = [0, 1, 2, 3, 4, 5, 6]

  it('冻结窗口阻止预检', async () => {
    const app = await saveReleaseApplication(appInput())
    await saveReleaseFreezeWindow({
      env: 'test',
      weekdays: allWeek,
      startTime: '00:01',
      endTime: '00:00',
      reason: '封网演练',
      enabled: true
    })
    await expect(
      prepareRelease({ applicationId: app.id, imageTag: 'v2' })
    ).rejects.toThrow('发布已冻结')
  })

  it('预览后进入冻结窗口，执行被拒绝', async () => {
    const app = await saveReleaseApplication(appInput())
    const preview = await prepareRelease({ applicationId: app.id, imageTag: 'v2' })
    await saveReleaseFreezeWindow({
      env: 'test',
      weekdays: allWeek,
      startTime: '00:01',
      endTime: '00:00',
      reason: '临时冻结',
      enabled: true
    })
    await expect(executeRelease({ previewId: preview.previewId })).rejects.toThrow('发布已冻结')
    expect(state.executeInputs).toHaveLength(0)
  })

  it('停用或环境不匹配的窗口不阻止发布', async () => {
    const app = await saveReleaseApplication(appInput())
    await saveReleaseFreezeWindow({
      env: 'prod',
      weekdays: allWeek,
      startTime: '00:01',
      endTime: '00:00',
      reason: '',
      enabled: true
    })
    await saveReleaseFreezeWindow({
      env: 'test',
      weekdays: allWeek,
      startTime: '00:01',
      endTime: '00:00',
      reason: '',
      enabled: false
    })
    await expect(
      prepareRelease({ applicationId: app.id, imageTag: 'v2' })
    ).resolves.toMatchObject({ imageTag: 'v2' })
  })
})

async function waitPlan(id: string): Promise<ReleaseBatchRecord> {
  const started = Date.now()
  while (Date.now() - started < 10_000) {
    const record = await getReleaseBatch(id)
    if (record.status !== 'running') return record
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('批量计划执行超时')
}

describe('审批工单', () => {
  it('创建、批准、列表与执行核销', async () => {
    state.connections = [connection({ id: 'conn-prod', name: '生产机', env: 'prod' })]
    const app = await saveReleaseApplication(
      appInput({ connectionId: 'conn-prod', env: 'prod' })
    )
    const ticket = await createReleaseTicket({
      applicationId: app.id,
      imageTag: 'v2',
      reason: '修复订单超时',
      requester: '张三'
    })
    expect(ticket.status).toBe('pending')
    expect(ticket.validHours).toBe(24)

    const approved = await approveReleaseTicket({
      ticketId: ticket.id,
      approver: '李四',
      note: '同意'
    })
    expect(approved.status).toBe('approved')
    expect(approved.approver).toBe('李四')
    expect(approved.expiresAt).toBeTruthy()

    const preview = await prepareRelease({
      applicationId: app.id,
      imageTag: 'v2',
      ticketId: ticket.id
    })
    const record = await executeRelease({
      previewId: preview.previewId,
      confirmedName: '生产机'
    })
    const final = await waitForRelease(record.id)
    expect(final.status).toBe('succeeded')
    expect(final.ticketId).toBe(ticket.id)

    const tickets = await listReleaseTickets(app.id)
    expect(tickets[0]?.status).toBe('used')
    expect(tickets[0]?.releaseId).toBe(final.id)
  })

  it('生产缺工单、未批准或 tag 不匹配均拒绝', async () => {
    state.connections = [connection({ id: 'conn-prod', name: '生产机', env: 'prod' })]
    const app = await saveReleaseApplication(
      appInput({ connectionId: 'conn-prod', env: 'prod' })
    )
    await expect(
      prepareRelease({ applicationId: app.id, imageTag: 'v2' })
    ).rejects.toThrow('生产发布必须关联已通过的审批工单')

    const pending = await createReleaseTicket({
      applicationId: app.id,
      imageTag: 'v2',
      reason: '待审批'
    })
    await expect(
      prepareRelease({ applicationId: app.id, imageTag: 'v2', ticketId: pending.id })
    ).rejects.toThrow('工单尚未审批通过')

    await approveReleaseTicket({ ticketId: pending.id })
    await expect(
      prepareRelease({ applicationId: app.id, imageTag: 'v3', ticketId: pending.id })
    ).rejects.toThrow('工单与发布镜像 tag 不一致')
  })

  it('批准后过期与撤回状态', async () => {
    const app = await saveReleaseApplication(appInput())
    const ticket = await createReleaseTicket({
      applicationId: app.id,
      imageTag: 'v2',
      reason: '过期测试'
    })
    const approved = await approveReleaseTicket({ ticketId: ticket.id })
    await upsertReleaseTicket({
      ...approved,
      expiresAt: new Date(Date.now() - 1000).toISOString()
    })
    const tickets = await listReleaseTickets(app.id)
    expect(tickets[0]?.status).toBe('expired')

    const pending = await createReleaseTicket({
      applicationId: app.id,
      imageTag: 'v3',
      reason: '撤回测试'
    })
    const cancelled = await cancelReleaseTicket(pending.id)
    expect(cancelled.status).toBe('cancelled')

    const another = await createReleaseTicket({
      applicationId: app.id,
      imageTag: 'v4',
      reason: '驳回测试'
    })
    const rejected = await rejectReleaseTicket({
      ticketId: another.id,
      approver: '王五',
      note: '风险过高'
    })
    expect(rejected.status).toBe('rejected')
    expect(rejected.reviewNote).toBe('风险过高')
  })

  it('回滚不要求工单', async () => {
    state.connections = [connection({ id: 'conn-prod', name: '生产机', env: 'prod' })]
    const app = await saveReleaseApplication(
      appInput({ connectionId: 'conn-prod', env: 'prod' })
    )
    await saveDeployRecord({
      id: 'deploy-old',
      connectionId: 'conn-prod',
      connectionName: '生产机',
      env: 'prod',
      project: 'shop',
      version: 3,
      contentHash: 'a'.repeat(64),
      status: 'succeeded',
      healthStatus: 'passed',
      steps: [],
      origin: 'ui',
      startedAt: '2026-01-01T00:00:00.000Z',
      finishedAt: '2026-01-01T00:00:10.000Z',
      durationMs: 10_000,
      approvalId: null,
      logs: ''
    })
    await upsertReleaseRecord(
      record({
        applicationId: app.id,
        env: 'prod',
        connectionId: 'conn-prod',
        connectionName: '生产机',
        deployId: 'deploy-old',
        deployVersion: 3
      })
    )
    const preview = await prepareRollback(app.id)
    const started = await executeRollback({
      previewId: preview.previewId,
      confirmedName: '生产机'
    })
    const final = await waitForRelease(started.id)
    expect(final.status).toBe('succeeded')
    expect(final.ticketId).toBeNull()
  })
})

describe('制品校验与 tag 白名单', () => {
  it('tag 不在白名单时拒绝预检与建单', async () => {
    const app = await saveReleaseApplication(appInput({ tagPatterns: ['v*'] }))
    await expect(
      prepareRelease({ applicationId: app.id, imageTag: 'release-1' })
    ).rejects.toThrow('不在白名单')
    await expect(
      createReleaseTicket({ applicationId: app.id, imageTag: 'release-1', reason: '测试' })
    ).rejects.toThrow('不在白名单')
    await expect(
      prepareRelease({ applicationId: app.id, imageTag: 'v1' })
    ).resolves.toMatchObject({ imageTag: 'v1' })
  })

  it('记录镜像 digest 到预览与发布记录', async () => {
    const digest = `sha256:${'b'.repeat(64)}`
    state.artifactChecks = [
      { image: 'nginx:test', digest, status: 'found', detail: '镜像已存在' }
    ]
    const app = await saveReleaseApplication(appInput({ verifyImages: true }))
    const preview = await prepareRelease({ applicationId: app.id, imageTag: 'v2' })
    expect(preview.artifactChecks[0]?.digest).toBe(digest)
    const record = await executeRelease({ previewId: preview.previewId })
    const final = await waitForRelease(record.id)
    expect(final.imageDigests).toEqual([{ image: 'nginx:test', digest }])
  })

  it('镜像缺失时拒绝预检', async () => {
    state.artifactChecks = [
      { image: 'nginx:test', digest: null, status: 'missing', detail: '目标机不存在该镜像' }
    ]
    const app = await saveReleaseApplication(appInput({ verifyImages: true }))
    await expect(
      prepareRelease({ applicationId: app.id, imageTag: 'v2' })
    ).rejects.toThrow('镜像校验未通过')
  })
})

describe('批量/灰度发布', () => {
  it('按批次数分组并生成预览', async () => {
    const apps = await Promise.all([
      saveReleaseApplication(appInput({ name: '应用 A', project: 'a' })),
      saveReleaseApplication(appInput({ name: '应用 B', project: 'b' })),
      saveReleaseApplication(appInput({ name: '应用 C', project: 'c' }))
    ])
    const preview = await prepareReleaseBatch({
      name: '批量一',
      items: apps.map((item) => ({ applicationId: item.id, imageTag: 'v2' })),
      batchMode: 'count',
      batchCount: 2,
      batchPercent: 50,
      intervalMs: 0,
      stopOnFailure: true
    })
    expect(preview.batches.map((group) => group.itemIndexes.length)).toEqual([2, 1])
    expect(preview.items.map((item) => item.batchIndex)).toEqual([1, 1, 2])
  })

  it('拒绝跨环境、重复应用与进行中的发布', async () => {
    const testApp = await saveReleaseApplication(appInput({ name: '测试应用' }))
    state.connections.push(connection({ id: 'conn-prod', name: '生产机', env: 'prod' }))
    const prodApp = await saveReleaseApplication(
      appInput({ name: '生产应用', connectionId: 'conn-prod', env: 'prod', project: 'prod' })
    )
    await expect(
      prepareReleaseBatch({
        name: '跨环境',
        items: [
          { applicationId: testApp.id, imageTag: 'v2' },
          { applicationId: prodApp.id, imageTag: 'v2' }
        ],
        batchMode: 'count',
        batchCount: 1,
        batchPercent: 100,
        intervalMs: 0,
        stopOnFailure: true
      })
    ).rejects.toThrow('同一环境')

    await expect(
      prepareReleaseBatch({
        name: '重复',
        items: [
          { applicationId: testApp.id, imageTag: 'v2' },
          { applicationId: testApp.id, imageTag: 'v2' }
        ],
        batchMode: 'count',
        batchCount: 1,
        batchPercent: 100,
        intervalMs: 0,
        stopOnFailure: true
      })
    ).rejects.toThrow('不能重复')

    await upsertReleaseRecord(
      record({ applicationId: testApp.id, status: 'running', finishedAt: null })
    )
    await expect(
      prepareReleaseBatch({
        name: '占用中',
        items: [{ applicationId: testApp.id, imageTag: 'v2' }],
        batchMode: 'count',
        batchCount: 1,
        batchPercent: 100,
        intervalMs: 0,
        stopOnFailure: true
      })
    ).rejects.toThrow('进行中的发布')
  })

  it('顺序执行全部成功并记录批次', async () => {
    const apps = await Promise.all([
      saveReleaseApplication(appInput({ name: '应用 A', project: 'a' })),
      saveReleaseApplication(appInput({ name: '应用 B', project: 'b' }))
    ])
    const plan = await prepareReleaseBatch({
      name: '成功计划',
      items: apps.map((item) => ({ applicationId: item.id, imageTag: 'v2' })),
      batchMode: 'count',
      batchCount: 1,
      batchPercent: 100,
      intervalMs: 0,
      stopOnFailure: true
    })
    const started = await executeReleaseBatch({ previewId: plan.previewId })
    const final = await waitPlan(started.id)
    expect(final.status).toBe('succeeded')
    expect(final.items.every((item) => item.status === 'succeeded')).toBe(true)
    expect(final.items.every((item) => item.releaseId)).toBe(true)

    const records = await readReleaseRecords()
    expect(records.every((item) => item.planId === final.id)).toBe(true)
    expect(records.map((item) => item.planBatchIndex).sort()).toEqual([1, 1])
  })

  it('失败后停止后续批次，未开始项标记跳过', async () => {
    const apps = await Promise.all([
      saveReleaseApplication(appInput({ name: '应用 A', project: 'a' })),
      saveReleaseApplication(appInput({ name: '应用 B', project: 'b' })),
      saveReleaseApplication(appInput({ name: '应用 C', project: 'c' }))
    ])
    state.detailOverrides['deploy-2'] = { status: 'failed', healthStatus: 'failed' }
    const plan = await prepareReleaseBatch({
      name: '失败计划',
      items: apps.map((item) => ({ applicationId: item.id, imageTag: 'v2' })),
      batchMode: 'count',
      batchCount: 3,
      batchPercent: 100,
      intervalMs: 0,
      stopOnFailure: true
    })
    const started = await executeReleaseBatch({ previewId: plan.previewId })
    const final = await waitPlan(started.id)
    expect(final.status).toBe('failed')
    expect(final.items.map((item) => item.status)).toEqual(['succeeded', 'failed', 'skipped'])
  })

  it('关闭失败停止后继续执行，计划最终标记失败', async () => {
    const apps = await Promise.all([
      saveReleaseApplication(appInput({ name: '应用 A', project: 'a' })),
      saveReleaseApplication(appInput({ name: '应用 B', project: 'b' }))
    ])
    state.detailOverrides['deploy-2'] = { status: 'failed', healthStatus: 'failed' }
    const plan = await prepareReleaseBatch({
      name: '继续计划',
      items: apps.map((item) => ({ applicationId: item.id, imageTag: 'v2' })),
      batchMode: 'count',
      batchCount: 2,
      batchPercent: 100,
      intervalMs: 0,
      stopOnFailure: false
    })
    const started = await executeReleaseBatch({ previewId: plan.previewId })
    const final = await waitPlan(started.id)
    expect(final.status).toBe('failed')
    expect(final.items.map((item) => item.status)).toEqual(['succeeded', 'failed'])
  })

  it('生产批量执行要求逐项输入连接名', async () => {
    state.connections = [connection({ id: 'conn-prod', name: '生产机', env: 'prod' })]
    const app = await saveReleaseApplication(
      appInput({ name: '生产应用', connectionId: 'conn-prod', env: 'prod' })
    )
    const ticket = await createReleaseTicket({
      applicationId: app.id,
      imageTag: 'v2',
      reason: '批量生产'
    })
    await approveReleaseTicket({ ticketId: ticket.id })
    const plan = await prepareReleaseBatch({
      name: '生产计划',
      items: [{ applicationId: app.id, imageTag: 'v2', ticketId: ticket.id }],
      batchMode: 'count',
      batchCount: 1,
      batchPercent: 100,
      intervalMs: 0,
      stopOnFailure: true
    })
    await expect(executeReleaseBatch({ previewId: plan.previewId })).rejects.toThrow(
      '需输入连接名确认'
    )
  })
})
