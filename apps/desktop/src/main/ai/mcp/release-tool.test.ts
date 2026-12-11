import { beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  ReleaseApplication,
  ReleasePreview,
  ReleasePromotionPreview,
  ReleaseRecord,
  ReleaseRollbackPreview
} from '../../../shared/api'
import type { AgentApprovalInput, OpsToolOptions } from './tools'

const mocks = vi.hoisted(() => ({
  listApplications: vi.fn(),
  prepare: vi.fn(),
  execute: vi.fn(),
  wait: vi.fn(),
  get: vi.fn(),
  list: vi.fn(),
  prepareRollback: vi.fn(),
  executeRollback: vi.fn(),
  preparePromotion: vi.fn()
}))

vi.mock('electron', () => {
  const base: Record<string, unknown> = { app: { getPath: () => process.env.TEMP ?? '.' } }
  return new Proxy(base, {
    get: (target, prop) => (prop in target ? target[prop as string] : {})
  })
})

vi.mock('../../models/connection.repository', () => ({
  readConnections: vi.fn(async () => [
    {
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
      updatedAt: '2026-01-01T00:00:00.000Z'
    }
  ])
}))

vi.mock('../../services/release.service', () => ({
  listReleaseApplications: mocks.listApplications,
  prepareRelease: mocks.prepare,
  executeRelease: mocks.execute,
  waitForRelease: mocks.wait,
  getRelease: mocks.get,
  listReleases: mocks.list,
  prepareRollback: mocks.prepareRollback,
  executeRollback: mocks.executeRollback,
  preparePromotion: mocks.preparePromotion
}))

import { createOpsTools } from './tools'

const application: ReleaseApplication = {
  id: 'app-1',
  name: '订单服务',
  description: '订单 API',
  env: 'test',
  connectionId: 'conn-ssh',
  project: 'order-service',
  composeContent: 'services:\n  app:\n    image: nginx:${IMAGE_TAG}\n',
  envVars: [{ key: 'IMAGE_TAG', value: 'v1' }],
  health: { type: 'compose', windowMs: 60_000, intervalMs: 3_000 },
  artifactEnvKey: 'IMAGE_TAG',
  autoRollback: false,
  webhookProd: false,
  tagPatterns: [],
  registry: null,
  verifyImages: false,
  hasRegistrySecret: false,
  migrationNote: '',
  observation: {
    enabled: false,
    windowSec: 300,
    intervalSec: 15,
    httpUrl: '',
    maxErrorRatePercent: 5,
    maxLatencyMs: 2000,
    errorKeywords: ['ERROR']
  },
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z'
}

const deployPreview = {
  previewId: 'deploy-preview-1',
  expiresAt: '2026-01-01T00:01:00.000Z',
  connectionId: 'conn-ssh',
  connectionName: 'D3 Docker',
  env: 'test' as const,
  project: 'order-service',
  version: 4,
  composeContent: application.composeContent,
  images: ['nginx:v2'],
  ports: ['8080:80/tcp'],
  envKeys: ['IMAGE_TAG'],
  warnings: ['端口 8080 已被现有容器占用'],
  health: { type: 'compose' as const, windowMs: 60_000, intervalMs: 3_000 },
  timeoutMs: 300_000,
  contentHash: 'a'.repeat(64)
}

const preview: ReleasePreview = {
  previewId: 'release-preview-1',
  expiresAt: '2026-01-01T00:01:00.000Z',
  applicationId: 'app-1',
  applicationName: '订单服务',
  connectionId: 'conn-ssh',
  connectionName: 'D3 Docker',
  env: 'test',
  project: 'order-service',
  imageTag: 'v2',
  images: ['nginx:v2'],
  ports: ['8080:80/tcp'],
  envKeys: ['IMAGE_TAG'],
  warnings: ['端口 8080 已被现有容器占用'],
  ticketId: null,
  artifactChecks: [],
  deployPreview
}

const rollbackPreview: ReleaseRollbackPreview = {
  ...preview,
  previewId: 'rollback-preview-1',
  rollbackOf: 'release-old',
  targetDeployVersion: 3
}

const promotionPreview: ReleasePromotionPreview = {
  ...preview,
  previewId: 'promotion-preview-1',
  promotionOf: 'release-local',
  sourceApplicationName: '订单服务',
  sourceEnv: 'local'
}

const running: ReleaseRecord = {
  id: 'release-1',
  applicationId: 'app-1',
  applicationName: '订单服务',
  env: 'test',
  connectionId: 'conn-ssh',
  connectionName: 'D3 Docker',
  project: 'order-service',
  imageTag: 'v2',
  deployId: 'deploy-1',
  deployVersion: 4,
  status: 'running',
  healthStatus: 'skipped',
  rollbackOf: null,
  promotionOf: null,
  planId: null,
  planBatchIndex: null,
  ticketId: null,
  imageDigests: [],
  trigger: 'ui',
  autoRollback: false,
  message: '发布中',
  startedAt: '2026-01-01T00:00:00.000Z',
  finishedAt: null
}

const succeeded: ReleaseRecord = {
  ...running,
  status: 'succeeded',
  healthStatus: 'passed',
  message: '发布成功',
  finishedAt: '2026-01-01T00:00:10.000Z'
}

function buildOptions(overrides: Partial<OpsToolOptions> = {}): OpsToolOptions {
  return {
    scope: () => new Set(['conn-ssh']),
    audit: vi.fn(),
    requestApproval: vi.fn(async () => false),
    ...overrides
  }
}

function toolOf(options: OpsToolOptions, name: string) {
  const tool = createOpsTools(options).find((item) => item.name === name)
  if (!tool) throw new Error(`未找到 ${name}`)
  return tool
}

describe('Agent 发布中心工具', () => {
  beforeEach(() => {
    for (const mock of Object.values(mocks)) mock.mockReset()
    mocks.listApplications.mockResolvedValue([application])
    mocks.list.mockResolvedValue([succeeded])
    mocks.prepare.mockResolvedValue(preview)
    mocks.execute.mockResolvedValue(running)
    mocks.wait.mockResolvedValue(succeeded)
    mocks.get.mockResolvedValue(succeeded)
    mocks.prepareRollback.mockResolvedValue(rollbackPreview)
    mocks.preparePromotion.mockResolvedValue(promotionPreview)
    mocks.executeRollback.mockResolvedValue({
      ...running,
      rollbackOf: 'release-old',
      imageTag: 'v1'
    })
  })

  it('ops_release_list 过滤作用域外应用并附最近发布', async () => {
    const other: ReleaseApplication = { ...application, id: 'app-2', connectionId: 'conn-other' }
    mocks.listApplications.mockResolvedValue([application, other])
    const options = buildOptions()
    const result = (await toolOf(options, 'ops_release_list').handler({})) as {
      applications: Array<Record<string, unknown>>
    }

    expect(result.applications).toHaveLength(1)
    expect(result.applications[0]).toMatchObject({
      id: 'app-1',
      connectionName: 'D3 Docker',
      envKeys: ['IMAGE_TAG'],
      lastRelease: expect.objectContaining({ status: 'succeeded' })
    })
    expect(options.audit).toHaveBeenCalledWith(
      expect.objectContaining({ tool: 'ops_release_list', status: 'ok' })
    )
  })

  it('ops_release_detail 按应用返回历史，按记录返回详情', async () => {
    const options = buildOptions()
    const byApp = (await toolOf(options, 'ops_release_detail').handler({
      applicationId: 'app-1'
    })) as Record<string, unknown>
    expect(byApp.application).toMatchObject({ id: 'app-1', name: '订单服务' })
    expect(byApp.releases).toHaveLength(1)

    const byRecord = (await toolOf(options, 'ops_release_detail').handler({
      releaseId: 'release-1'
    })) as Record<string, unknown>
    expect(byRecord).toMatchObject({ id: 'release-1', status: 'succeeded' })
  })

  it('ops_release_observation 只读返回检查门禁与观察结论', async () => {
    mocks.get.mockResolvedValue({
      ...succeeded,
      precheck: {
        gate: 'manual',
        items: [
          { id: 'migration', label: '迁移步骤', status: 'manual', detail: '需人工确认' }
        ],
        baseline: null,
        checkedAt: '2026-01-01T00:00:00.000Z',
        durationMs: 10
      },
      observation: {
        status: 'failed',
        config: {
          enabled: true,
          windowSec: 120,
          intervalSec: 15,
          httpUrl: '',
          maxErrorRatePercent: 5,
          maxLatencyMs: 2000,
          errorKeywords: ['ERROR']
        },
        startedAt: '2026-01-01T00:00:00.000Z',
        finishedAt: '2026-01-01T00:02:00.000Z',
        samples: [],
        errorRatePercent: 50,
        latencyAvgMs: null,
        latencyMaxMs: null,
        errorLogHits: 0,
        errorLogMatches: [],
        warnings: [],
        recommendation: 'rollback',
        message: '观察失败：容器异常，建议回滚'
      }
    })
    const options = buildOptions()
    const result = (await toolOf(options, 'ops_release_observation').handler({
      releaseId: 'release-1'
    })) as Record<string, unknown>

    expect(result).toMatchObject({
      releaseId: 'release-1',
      precheck: { gate: 'manual' },
      observation: { status: 'failed', recommendation: 'rollback' }
    })
    expect(mocks.prepare).not.toHaveBeenCalled()
    expect(options.audit).toHaveBeenCalledWith(
      expect.objectContaining({ tool: 'ops_release_observation', status: 'ok' })
    )
  })

  it('ops_release_deploy 在 scope 外不生成预览、不请求审批', async () => {
    const options = buildOptions({ scope: () => new Set(['conn-other']) })
    await expect(
      toolOf(options, 'ops_release_deploy').handler({
        applicationId: 'app-1',
        imageTag: 'v2'
      })
    ).rejects.toThrow('范围')

    expect(mocks.prepare).not.toHaveBeenCalled()
    expect(options.requestApproval).not.toHaveBeenCalled()
  })

  it('ops_release_deploy 用户拒绝时不执行，并记录 denied', async () => {
    const options = buildOptions({ requestApproval: vi.fn(async () => false) })
    await expect(
      toolOf(options, 'ops_release_deploy').handler({
        applicationId: 'app-1',
        imageTag: 'v2'
      })
    ).rejects.toThrow('用户拒绝执行发布')

    expect(mocks.execute).not.toHaveBeenCalled()
    expect(options.audit).toHaveBeenCalledWith(
      expect.objectContaining({ tool: 'ops_release_deploy', approval: 'denied', status: 'error' })
    )
  })

  it('ops_release_deploy 审批通过后执行并等待终态', async () => {
    const options = buildOptions({ requestApproval: vi.fn(async () => true) })
    const result = (await toolOf(options, 'ops_release_deploy').handler({
      applicationId: 'app-1',
      imageTag: 'v2'
    })) as Record<string, unknown>

    expect(mocks.execute).toHaveBeenCalledWith({
      previewId: 'release-preview-1',
      approvalId: expect.any(String),
      confirmedName: 'D3 Docker'
    })
    expect(mocks.wait).toHaveBeenCalledWith('release-1')
    expect(result).toMatchObject({ status: 'succeeded', healthStatus: 'passed' })

    const approval = (options.requestApproval as ReturnType<typeof vi.fn>).mock
      .calls[0][0] as AgentApprovalInput
    expect(approval.title).toContain('订单服务')
    expect(approval.detail).toContain('D3 Docker（test）')
    expect(approval.detail).toContain('镜像 tag：v2')
    expect(approval.detail).toContain('端口 8080 已被现有容器占用')
  })

  it('ops_release_rollback 审批详情包含目标部署版本', async () => {
    mocks.wait.mockResolvedValue({ ...succeeded, rollbackOf: 'release-old', imageTag: 'v1' })
    const options = buildOptions({ requestApproval: vi.fn(async () => true) })
    const result = (await toolOf(options, 'ops_release_rollback').handler({
      applicationId: 'app-1'
    })) as Record<string, unknown>

    expect(mocks.prepareRollback).toHaveBeenCalledWith('app-1', { origin: 'agent' })
    expect(mocks.executeRollback).toHaveBeenCalledWith({
      previewId: 'rollback-preview-1',
      approvalId: expect.any(String),
      confirmedName: 'D3 Docker'
    })
    expect(result).toMatchObject({ rollbackOf: 'release-old' })

    const approval = (options.requestApproval as ReturnType<typeof vi.fn>).mock
      .calls[0][0] as AgentApprovalInput
    expect(approval.detail).toContain('回滚目标部署版本：v3')
  })

  it('ops_release_promote 审批详情包含晋升来源并执行', async () => {
    const options = buildOptions({ requestApproval: vi.fn(async () => true) })
    const result = (await toolOf(options, 'ops_release_promote').handler({
      sourceReleaseId: 'release-local',
      targetApplicationId: 'app-1'
    })) as Record<string, unknown>

    expect(mocks.preparePromotion).toHaveBeenCalledWith(
      { sourceReleaseId: 'release-local', targetApplicationId: 'app-1' },
      { origin: 'agent' }
    )
    expect(mocks.execute).toHaveBeenCalledWith({
      previewId: 'promotion-preview-1',
      approvalId: expect.any(String),
      confirmedName: 'D3 Docker'
    })
    expect(result).toMatchObject({ status: 'succeeded' })

    const approval = (options.requestApproval as ReturnType<typeof vi.fn>).mock
      .calls[0][0] as AgentApprovalInput
    expect(approval.title).toContain('local → test')
    expect(approval.detail).toContain('晋升来源：订单服务（local）发布 release-local')
  })
})
