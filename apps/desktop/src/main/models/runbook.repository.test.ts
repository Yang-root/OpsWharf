import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { recoverRunbooks, reviewRunbook } from './runbook.repository'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { RunbookDefinition, RunbookRunDetail } from '../../shared/api'

const paths = vi.hoisted(() => ({ userData: '' }))

vi.mock('electron', () => ({
  app: {
    getPath: () => paths.userData
  }
}))

import {
  appendRunbookRun,
  appendRunbookVersion,
  getRunbookRunDetail,
  listRunbookRunSummaries,
  readCustomRunbooks,
  removeRunbookVersions
} from './runbook.repository'

function definition(version: number): RunbookDefinition {
  return {
    id: 'custom-1',
    name: '自定义手册',
    version,
    description: '',
    parameters: [],
    steps: [{ id: 's1', title: '指标', tool: 'ssh.metrics', params: {} }],
    builtin: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: `2026-01-0${Math.min(version, 9)}T00:00:00.000Z`
  }
}

function run(id: string): RunbookRunDetail {
  return {
    id,
    runbookId: 'custom-1',
    runbookName: '自定义手册',
    runbookVersion: 1,
    connectionId: 'c1',
    connectionName: 'D2 SSH',
    status: 'succeeded',
    steps: [],
    values: {},
    startedAt: '2026-01-01T00:00:00.000Z',
    finishedAt: '2026-01-01T00:00:01.000Z'
  }
}

describe('runbook.repository', () => {
  beforeAll(async () => {
    paths.userData = await mkdtemp(join(tmpdir(), 'opswharf-runbook-'))
  })

  afterAll(async () => {
    await rm(paths.userData, { recursive: true, force: true })
  })

  it('同一手册只保留最近 5 个版本', async () => {
    for (let version = 1; version <= 7; version += 1) {
      await appendRunbookVersion(definition(version))
    }
    const items = await readCustomRunbooks()
    expect(items.map((item) => item.version).sort((a, b) => b - a)).toEqual([7, 6, 5, 4, 3])
  })

  it('按手册 ID 删除全部版本', async () => {
    await removeRunbookVersions('custom-1')
    expect(await readCustomRunbooks()).toEqual([])
  })

  it('保存执行记录并读取详情', async () => {
    await appendRunbookRun(run('run-1'))
    await appendRunbookRun(run('run-2'))
    const summaries = await listRunbookRunSummaries()
    expect(summaries[0]?.id).toBe('run-2')
    expect(Object.keys(summaries[0] ?? {})).not.toContain('values')
    expect((await getRunbookRunDetail('run-1')).runbookName).toBe('自定义手册')
    await expect(getRunbookRunDetail('missing')).rejects.toThrow('执行记录不存在')
  })

  it('重启区分写入未知和验证中断，保留待核对记录直到人工确认', async () => {
    const action = { ...run('write'), status: 'running' as const, approvalSource: 'ui' as const,
      steps: [{ stepId: 's', title: '动作', tool: 'service.action' as const, status: 'running' as const }] }
    const verify = { ...run('verify'), status: 'running' as const, connectionId: 'other',
      steps: [{ stepId: 'v', title: '验证', tool: 'service.status' as const, status: 'running' as const }] }
    await writeFile(join(paths.userData,'runbook-runs.json'),
      JSON.stringify([action, verify, ...Array.from({length:200}, (_,i) => run(String(i)))]))
    await recoverRunbooks()
    expect((await getRunbookRunDetail('verify')).status).toBe('interrupted')
    await expect(appendRunbookRun({...action,id:'retry'})).rejects.toThrow('待核对')
    await appendRunbookRun(run('latest'))
    expect((await listRunbookRunSummaries(1))[0]).toMatchObject({id:'write',status:'needs-review'})
    await recoverRunbooks()
    expect((await reviewRunbook('write','confirmed')).status).toBe('interrupted')
    await expect(reviewRunbook('write','not-applied')).rejects.toThrow()
  })
})
