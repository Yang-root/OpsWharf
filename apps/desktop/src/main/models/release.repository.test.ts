import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { ReleaseApplication, ReleaseRecord } from '../../shared/api'

const paths = vi.hoisted(() => ({ userData: '' }))

vi.mock('electron', () => ({
  app: {
    getPath: () => paths.userData
  }
}))

import {
  findLastSuccessfulRelease,
  getReleaseRecord,
  readReleaseApplications,
  readReleaseRecords,
  upsertReleaseRecord,
  writeReleaseApplications,
  writeReleaseRecords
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
    await writeReleaseRecords([])
    for (let index = 0; index < 202; index += 1) {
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
})
