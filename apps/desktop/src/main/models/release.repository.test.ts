import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type {
  ReleaseApplication,
  ReleaseBatchRecord,
  ReleaseFreezeWindow,
  ReleaseRecord,
  ReleaseTicket,
  ReleaseWebhookConfig
} from '../../shared/api'

const paths = vi.hoisted(() => ({ userData: '' }))

vi.mock('electron', () => ({
  app: {
    getPath: () => paths.userData
  }
}))

import {
  appendReleaseWebhookLog,
  defaultReleaseWebhookConfig,
  findLastSuccessfulRelease,
  getReleaseBatchRecord,
  getReleaseRecord,
  readReleaseApplications,
  readReleaseBatchRecords,
  readReleaseFreezeWindows,
  readReleaseRecords,
  readReleaseTickets,
  readReleaseWebhookConfig,
  readReleaseWebhookLogs,
  upsertReleaseBatchRecord,
  upsertReleaseRecord,
  upsertReleaseTicket,
  writeReleaseApplications,
  writeReleaseFreezeWindows,
  writeReleaseRecords,
  writeReleaseWebhookConfig
} from './release.repository'

function application(id: string): ReleaseApplication {
  return {
    id,
    name: `应用 ${id}`,
    description: '',
    env: 'test',
    connectionId: 'conn-ssh-1',
    project: 'shop',
    composeContent: 'services:\n  app:\n    image: nginx:1.0\n',
    envVars: [],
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
}

function record(
  id: string,
  overrides: Partial<ReleaseRecord> = {}
): ReleaseRecord {
  return {
    id,
    applicationId: 'app-1',
    applicationName: '应用 app-1',
    env: 'test',
    connectionId: 'conn-ssh-1',
    connectionName: 'D3 Docker',
    project: 'shop',
    imageTag: 'v1',
    deployId: `deploy-${id}`,
    deployVersion: 1,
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

describe('发布应用与发布记录仓储', () => {
  beforeAll(async () => {
    paths.userData = await mkdtemp(join(tmpdir(), 'ops-release-'))
  })

  afterAll(async () => {
    if (paths.userData) await rm(paths.userData, { recursive: true, force: true })
  })

  it('应用读写并过滤结构不完整的数据', async () => {
    await writeReleaseApplications([application('app-1'), application('app-2')])
    expect((await readReleaseApplications()).map((item) => item.id)).toEqual(['app-1', 'app-2'])

    await writeReleaseApplications([
      application('app-1'),
      { id: 'broken' } as unknown as ReleaseApplication
    ])
    expect((await readReleaseApplications()).map((item) => item.id)).toEqual(['app-1'])
  })

  it('发布记录按倒序保存，超限裁剪最旧', async () => {
    // 一次写满容量，随后逐次验证越界插入，避免重复写盘拖慢整个套件。
    await writeReleaseRecords(Array.from({ length: 200 }, (_, i) => record(`r-${199 - i}`)))
    for (let index = 200; index < 202; index += 1) {
      await upsertReleaseRecord(record(`r-${index}`))
    }
    const items = await readReleaseRecords()
    expect(items).toHaveLength(200)
    expect(items[0].id).toBe('r-201')
    expect(items.some((item) => item.id === 'r-0')).toBe(false)
    expect(items.some((item) => item.id === 'r-1')).toBe(false)
  })

  it('按 id 查记录，不存在时明确报错', async () => {
    await writeReleaseRecords([record('r-1'), record('r-2')])
    expect((await getReleaseRecord('r-2')).id).toBe('r-2')
    await expect(getReleaseRecord('missing')).rejects.toThrow('发布记录不存在')
  })

  it('回滚目标只取该应用最近一次成功发布', async () => {
    await writeReleaseRecords([
      record('r-latest-failed', { status: 'failed' }),
      record('r-success', { deployVersion: 3, imageTag: 'v3' }),
      record('r-other-app', { applicationId: 'app-2' })
    ])
    const last = await findLastSuccessfulRelease('app-1')
    expect(last?.id).toBe('r-success')
    expect(last?.deployVersion).toBe(3)
    expect(await findLastSuccessfulRelease('app-missing')).toBeNull()
  })

  it('旧发布记录读取时补默认来源与晋升字段', async () => {
    await writeReleaseRecords([
      {
        ...record('r-legacy'),
        promotionOf: undefined,
        trigger: undefined,
        autoRollback: undefined
      } as unknown as ReleaseRecord
    ])
    const [legacy] = await readReleaseRecords()
    expect(legacy).toMatchObject({ promotionOf: null, trigger: 'ui', autoRollback: false })
  })

  it('冻结窗口读写并过滤结构不完整的数据', async () => {
    const window: ReleaseFreezeWindow = {
      id: 'fw-1',
      env: 'prod',
      weekdays: [1, 2],
      startTime: '22:00',
      endTime: '06:00',
      reason: '封网',
      enabled: true,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z'
    }
    await writeReleaseFreezeWindows([
      window,
      { id: 'broken' } as unknown as ReleaseFreezeWindow
    ])
    expect((await readReleaseFreezeWindows()).map((item) => item.id)).toEqual(['fw-1'])
  })

  it('Webhook 配置默认值、保存与日志裁剪', async () => {
    expect(defaultReleaseWebhookConfig()).toMatchObject({ enabled: false, port: 3210 })
    expect(await readReleaseWebhookConfig()).toMatchObject({ enabled: false, port: 3210 })

    const config: ReleaseWebhookConfig = {
      enabled: true,
      port: 3211,
      token: 'token-abc',
      remoteEnabled: false,
      hasHmacSecret: false,
      updatedAt: '2026-01-01T00:00:00.000Z'
    }
    await writeReleaseWebhookConfig(config)
    expect(await readReleaseWebhookConfig()).toMatchObject(config)

    for (let index = 0; index < 102; index += 1) {
      await appendReleaseWebhookLog({
        at: `2026-01-01T00:00:${String(index % 60).padStart(2, '0')}.000Z`,
        applicationId: 'app-1',
        applicationName: '应用 app-1',
        env: 'test',
        imageTag: `v${index}`,
        action: 'deploy',
        result: 'success',
        message: `第 ${index} 次`
      })
    }
    const logs = await readReleaseWebhookLogs(200)
    expect(logs).toHaveLength(100)
    expect(logs[0].imageTag).toBe('v101')
  })

  it('工单与批量计划持久化、旧数据归一', async () => {
    const ticket: ReleaseTicket = {
      id: 'ticket-1',
      applicationId: 'app-1',
      applicationName: '订单服务',
      env: 'prod',
      connectionId: 'conn-prod',
      imageTag: 'v2',
      reason: '修复',
      requester: '张三',
      status: 'approved',
      approver: '李四',
      reviewNote: '',
      createdAt: '2026-01-01T00:00:00.000Z',
      decidedAt: '2026-01-01T00:00:00.000Z',
      expiresAt: '2026-01-02T00:00:00.000Z',
      validHours: 24,
      releaseId: null
    }
    await upsertReleaseTicket(ticket)
    await upsertReleaseTicket({ ...ticket, id: 'ticket-2', status: 'pending' })
    const tickets = await readReleaseTickets()
    expect(tickets.map((item) => item.id)).toEqual(['ticket-2', 'ticket-1'])

    const batch: ReleaseBatchRecord = {
      id: 'plan-1',
      name: '批量一',
      env: 'test',
      trigger: 'ui',
      status: 'running',
      stopOnFailure: true,
      intervalMs: 0,
      batches: [{ index: 1, itemIndexes: [0] }],
      items: [
        {
          applicationId: 'app-1',
          applicationName: '订单服务',
          env: 'test',
          connectionId: 'conn-1',
          imageTag: 'v2',
          batchIndex: 1,
          releaseId: null,
          status: 'pending',
          message: ''
        }
      ],
      message: '批量发布中',
      createdAt: '2026-01-01T00:00:00.000Z',
      startedAt: '2026-01-01T00:00:00.000Z',
      finishedAt: null
    }
    await upsertReleaseBatchRecord(batch)
    batch.status = 'succeeded'
    await upsertReleaseBatchRecord(batch)
    const plans = await readReleaseBatchRecords()
    expect(plans).toHaveLength(1)
    expect(plans[0].status).toBe('succeeded')
    expect((await getReleaseBatchRecord('plan-1')).name).toBe('批量一')
    await expect(getReleaseBatchRecord('missing')).rejects.toThrow('不存在')

    await writeReleaseApplications([
      {
        ...application('app-1'),
        tagPatterns: undefined,
        registry: undefined,
        verifyImages: undefined,
        hasRegistrySecret: undefined
      } as unknown as ReleaseApplication
    ])
    const apps = await readReleaseApplications()
    expect(apps[0]).toMatchObject({
      tagPatterns: [],
      registry: null,
      verifyImages: false,
      hasRegistrySecret: false
    })

    await writeReleaseRecords([
      {
        ...record('rel-old'),
        planId: undefined,
        planBatchIndex: undefined,
        ticketId: undefined,
        imageDigests: undefined
      } as unknown as ReleaseRecord
    ])
    const records = await readReleaseRecords()
    expect(records[0]).toMatchObject({
      planId: null,
      planBatchIndex: null,
      ticketId: null,
      imageDigests: []
    })
  })
})
