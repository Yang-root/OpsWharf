import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { DeployDetail } from '../../shared/api'

const paths = vi.hoisted(() => ({ userData: '' }))

vi.mock('electron', () => ({
  app: {
    getPath: () => paths.userData
  }
}))

import {
  archiveComposeVersion,
  getDeployRecord,
  listDeployRecords,
  MAX_DEPLOYMENTS,
  nextDeployVersion,
  readComposeVersion,
  recoverInterruptedDeployments,
  saveDeployRecord
} from './deploy.repository'

function detail(
  id: string,
  status: DeployDetail['status'] = 'succeeded',
  startedAt = '2026-01-01T00:00:00.000Z',
  stepStatus: DeployDetail['steps'][number]['status'] = 'succeeded'
): DeployDetail {
  return {
    id,
    connectionId: 'conn-ssh-1',
    connectionName: 'D3 Docker',
    env: 'test',
    project: 'shop',
    version: 1,
    contentHash: 'a'.repeat(64),
    status,
    healthStatus: status === 'succeeded' ? 'passed' : 'skipped',
    steps: [
      {
        id: 'deploy',
        label: '部署',
        status: stepStatus,
        startedAt,
        finishedAt: stepStatus === 'running' ? null : startedAt,
        detail: stepStatus === 'running' ? '' : 'ok'
      }
    ],
    origin: 'ui',
    startedAt,
    finishedAt: status === 'running' ? null : startedAt,
    durationMs: status === 'running' ? null : 1000,
    approvalId: null,
    logs: 'deploy output'
  }
}

describe('部署历史仓储', () => {
  beforeAll(async () => {
    paths.userData = await mkdtemp(join(tmpdir(), 'ops-deploy-'))
  })

  afterAll(async () => {
    if (paths.userData) await rm(paths.userData, { recursive: true, force: true })
  })

  it('保存后按倒序读取摘要与详情，超过 200 条裁剪最旧', async () => {
    for (let i = 0; i < MAX_DEPLOYMENTS + 2; i += 1) {
      const at = new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString()
      await saveDeployRecord(detail(`d-${i}`, 'succeeded', at))
    }

    const records = await listDeployRecords(MAX_DEPLOYMENTS)
    expect(records).toHaveLength(MAX_DEPLOYMENTS)
    expect(records[0].id).toBe(`d-${MAX_DEPLOYMENTS + 1}`)
    expect(records.map((item) => item.id)).not.toContain('d-0')
    expect(records[0]).not.toHaveProperty('logs')

    const record = await getDeployRecord(`d-${MAX_DEPLOYMENTS + 1}`)
    expect(record).toMatchObject({ logs: 'deploy output', status: 'succeeded' })
    await expect(getDeployRecord('missing')).resolves.toBeNull()
  }, 30_000)

  it('版本文件每个项目只保留最近 5 版', async () => {
    for (let version = 1; version <= 7; version += 1) {
      await archiveComposeVersion('conn-ssh-1', 'blog', version, `content-${version}`)
    }

    await expect(readComposeVersion('conn-ssh-1', 'blog', 1)).resolves.toBeNull()
    await expect(readComposeVersion('conn-ssh-1', 'blog', 2)).resolves.toBeNull()
    await expect(readComposeVersion('conn-ssh-1', 'blog', 3)).resolves.toBe('content-3')
    await expect(readComposeVersion('conn-ssh-1', 'blog', 7)).resolves.toBe('content-7')
  })

  it('版本号取历史与版本文件最大值加一', async () => {
    await archiveComposeVersion('conn-ssh-1', 'api', 3, 'compose')
    await expect(nextDeployVersion('conn-ssh-1', 'api')).resolves.toBe(4)

    await saveDeployRecord({
      ...detail('api-v10', 'succeeded', '2026-01-02T00:00:00.000Z'),
      project: 'api',
      version: 10
    })
    await expect(nextDeployVersion('conn-ssh-1', 'api')).resolves.toBe(11)
  })

  it('启动恢复把 running 改为 interrupted，running 步骤改为 failed', async () => {
    await saveDeployRecord(
      detail('running-1', 'running', '2026-01-02T00:00:00.000Z', 'running')
    )

    await expect(recoverInterruptedDeployments()).resolves.toBe(1)

    const record = await getDeployRecord('running-1')
    expect(record).toMatchObject({ status: 'interrupted' })
    expect(record?.steps[0].status).toBe('failed')
    expect(record?.steps[0].detail).toBe('进程中断')
    expect(record?.finishedAt).not.toBeNull()

    // 再次启动恢复不应重复修改
    await expect(recoverInterruptedDeployments()).resolves.toBe(0)
  })
  it('并发预览同一版本时只允许一次初始写入，过期版本不覆盖历史', async () => {
    const first = { ...detail('reserve-a', 'running', '2030-01-01'), project: 'reserve' }
    const results = await Promise.allSettled([saveDeployRecord(first, true),
      saveDeployRecord({ ...first, id: 'reserve-b' }, true)])
    expect(results.map(r => r.status)).toEqual(['fulfilled', 'rejected'])
    expect(await getDeployRecord('reserve-b')).toBeNull()
    expect(await nextDeployVersion(first.connectionId, first.project)).toBe(2)
  })
})
