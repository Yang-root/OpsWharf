import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  ReleaseApplication,
  ReleaseWebhookConfig,
  ReleaseWebhookLogEntry
} from '../../shared/api'

const paths = vi.hoisted(() => ({ userData: '' }))
const state = vi.hoisted(() => ({
  config: {
    enabled: true,
    port: 33991,
    token: 'secret-token',
    updatedAt: '2026-01-01T00:00:00.000Z'
  } as ReleaseWebhookConfig,
  applications: [] as ReleaseApplication[],
  logs: [] as ReleaseWebhookLogEntry[],
  running: false,
  prepare: async (_input: unknown): Promise<unknown> => ({
    previewId: 'preview-1',
    connectionName: 'D3 Docker'
  }),
  execute: async (_input: unknown): Promise<unknown> => ({
    id: 'release-1',
    status: 'running'
  }),
  wait: async (_id: string): Promise<unknown> => ({
    id: 'release-1',
    status: 'succeeded',
    healthStatus: 'passed',
    message: '发布成功',
    imageTag: 'v2',
    deployVersion: 1
  })
}))

vi.mock('electron', () => ({
  app: {
    getPath: () => paths.userData,
    once: vi.fn()
  }
}))

vi.mock('../models/release.repository', () => ({
  readReleaseApplications: vi.fn(async () => state.applications),
  readReleaseWebhookConfig: vi.fn(async () => state.config),
  writeReleaseWebhookConfig: vi.fn(async (config: ReleaseWebhookConfig) => {
    state.config = config
  }),
  readReleaseWebhookLogs: vi.fn(async () => state.logs),
  appendReleaseWebhookLog: vi.fn(async (entry: ReleaseWebhookLogEntry) => {
    state.logs.unshift(entry)
  })
}))

vi.mock('./release.service', () => ({
  prepareRelease: vi.fn(async (input: unknown) => state.prepare(input)),
  executeRelease: vi.fn(async (input: unknown) => state.execute(input)),
  waitForRelease: vi.fn(async (id: string) => state.wait(id)),
  listReleases: vi.fn(async () => (state.running ? [{ status: 'running' }] : []))
}))

import { initializeReleaseWebhook, saveReleaseWebhookConfig } from './release.webhook'

const PORT = 33991

function application(overrides: Partial<ReleaseApplication> = {}): ReleaseApplication {
  return {
    id: 'app-test',
    name: '订单服务',
    description: '',
    env: 'test',
    connectionId: 'conn-ssh',
    project: 'shop',
    composeContent: 'services:\n  app:\n    image: nginx:${IMAGE_TAG}\n',
    envVars: [],
    health: { type: 'compose', windowMs: 60_000, intervalMs: 3_000 },
    artifactEnvKey: 'IMAGE_TAG',
    autoRollback: false,
    webhookProd: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides
  }
}

async function post(
  body: unknown,
  token?: string
): Promise<{ status: number; json: Record<string, unknown> }> {
  const response = await fetch(`http://127.0.0.1:${PORT}/api/release/webhook`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { 'x-release-token': token } : {})
    },
    body: JSON.stringify(body)
  })
  return { status: response.status, json: (await response.json()) as Record<string, unknown> }
}

beforeAll(async () => {
  paths.userData = await mkdtemp(join(tmpdir(), 'ops-release-webhook-'))
  state.applications = [
    application(),
    application({ id: 'app-prod', env: 'prod' }),
    application({ id: 'app-prod-ok', env: 'prod', webhookProd: true })
  ]
  await initializeReleaseWebhook()
})

afterAll(async () => {
  if (paths.userData) await rm(paths.userData, { recursive: true, force: true })
})

beforeEach(() => {
  state.logs = []
  state.running = false
  state.prepare = async () => ({ previewId: 'preview-1', connectionName: 'D3 Docker' })
  state.execute = async () => ({ id: 'release-1', status: 'running' })
  state.wait = async () => ({
    id: 'release-1',
    status: 'succeeded',
    healthStatus: 'passed',
    message: '发布成功',
    imageTag: 'v2',
    deployVersion: 1
  })
})

describe('CI/CD Webhook', () => {
  it('缺少或错误令牌返回 401 并记录拒绝', async () => {
    const missing = await post({ applicationId: 'app-test', imageTag: 'v2' })
    expect(missing.status).toBe(401)
    expect(missing.json).toMatchObject({ ok: false, message: '令牌无效' })

    const wrong = await post({ applicationId: 'app-test', imageTag: 'v2' }, 'bad-token')
    expect(wrong.status).toBe(401)
    expect(state.logs[0]).toMatchObject({ result: 'rejected', message: '令牌无效' })
  })

  it('生产应用未开启 webhookProd 时拒绝', async () => {
    const result = await post({ applicationId: 'app-prod', imageTag: 'v2' }, 'secret-token')
    expect(result.status).toBe(403)
    expect(result.json).toMatchObject({ ok: false })
    expect(state.logs[0]).toMatchObject({
      applicationId: 'app-prod',
      result: 'rejected',
      message: '生产应用未授权 Webhook 发布'
    })
  })

  it('非生产应用触发发布并同步返回结果', async () => {
    const result = await post({ applicationId: 'app-test', imageTag: 'v2' }, 'secret-token')
    expect(result.status).toBe(200)
    expect(result.json).toMatchObject({
      ok: true,
      releaseId: 'release-1',
      status: 'succeeded',
      imageTag: 'v2'
    })
    expect(state.logs[0]).toMatchObject({ result: 'success', releaseId: 'release-1' })
  })

  it('生产应用授权后允许触发；发布失败返回 ok=false', async () => {
    state.wait = async () => ({
      id: 'release-2',
      status: 'failed',
      healthStatus: 'skipped',
      message: '部署失败',
      imageTag: 'v2',
      deployVersion: 2
    })
    const result = await post({ applicationId: 'app-prod-ok', imageTag: 'v2' }, 'secret-token')
    expect(result.status).toBe(200)
    expect(result.json).toMatchObject({ ok: false, status: 'failed' })
    expect(state.logs[0]).toMatchObject({ result: 'failed', message: '部署失败' })
  })

  it('按名称与环境解析应用；预检拒绝时返回 409', async () => {
    state.prepare = async () => {
      throw new Error('发布已冻结：周一 02:00-06:00（封网）')
    }
    const result = await post(
      { name: '订单服务', env: 'test', imageTag: 'v2' },
      'secret-token'
    )
    expect(result.status).toBe(409)
    expect(result.json).toMatchObject({ ok: false, message: expect.stringContaining('发布已冻结') })
    expect(state.logs[0]).toMatchObject({ result: 'rejected' })
  })

  it('应用不存在返回 404，进行中的发布返回 409', async () => {
    const missing = await post({ applicationId: 'missing', imageTag: 'v2' }, 'secret-token')
    expect(missing.status).toBe(404)

    state.running = true
    const busy = await post({ applicationId: 'app-test', imageTag: 'v2' }, 'secret-token')
    expect(busy.status).toBe(409)
    expect(busy.json).toMatchObject({ ok: false, message: '应用有进行中的发布' })
  })

  it('停用后关闭监听', async () => {
    const config = await saveReleaseWebhookConfig({ enabled: false, port: PORT })
    expect(config.enabled).toBe(false)
    await expect(
      post({ applicationId: 'app-test', imageTag: 'v2' }, 'secret-token')
    ).rejects.toThrow()
  })
})
