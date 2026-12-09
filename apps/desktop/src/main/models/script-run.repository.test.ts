import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { ScriptRunDetail } from '../../shared/api'

const paths = vi.hoisted(() => ({ userData: '' }))

vi.mock('electron', () => ({
  app: {
    getPath: () => paths.userData
  }
}))

import { appendScriptRun, MAX_SCRIPT_RUNS, readScriptRun, readScriptRuns } from './script-run.repository'

function detail(id: string, status: ScriptRunDetail['status'] = 'succeeded'): ScriptRunDetail {
  return {
    id,
    scriptId: 's1',
    scriptName: '检查脚本',
    connectionId: 'conn-ssh',
    connectionName: 'D2 SSH',
    env: 'test',
    interpreter: 'bash',
    contentHash: 'a'.repeat(64),
    status,
    exitCode: status === 'succeeded' ? 0 : 1,
    startedAt: '2026-01-01T00:00:00.000Z',
    finishedAt: '2026-01-01T00:00:01.000Z',
    durationMs: 1000,
    outputTruncated: false,
    verifyStatus: 'skipped',
    approvalId: null,
    origin: 'ui',
    stdout: 'ok',
    stderr: '',
    verifyOutput: '',
    cleanupWarning: null
  }
}

describe('脚本运行历史仓储', () => {
  beforeAll(async () => {
    paths.userData = await mkdtemp(join(tmpdir(), 'ops-script-runs-'))
  })

  afterAll(async () => {
    if (paths.userData) await rm(paths.userData, { recursive: true, force: true })
  })

  it('追加后按倒序读取摘要与详情', async () => {
    await appendScriptRun(detail('run-1'))
    await appendScriptRun(detail('run-2', 'failed'))

    const runs = await readScriptRuns(10)
    expect(runs.map((item) => item.id)).toEqual(['run-2', 'run-1'])
    expect(runs[0]).not.toHaveProperty('stdout')

    await expect(readScriptRun('run-1')).resolves.toMatchObject({ stdout: 'ok', status: 'succeeded' })
    await expect(readScriptRun('missing')).resolves.toBeNull()
  })

  it('限制读取条数并收敛到上限', async () => {
    const runs = await readScriptRuns(1)
    expect(runs).toHaveLength(1)
    expect(runs[0].id).toBe('run-2')
  })

  it('超过 500 条时只保留最新记录', async () => {
    for (let i = 0; i < MAX_SCRIPT_RUNS + 2; i += 1) {
      await appendScriptRun(detail(`cap-${i}`))
    }

    const runs = await readScriptRuns(MAX_SCRIPT_RUNS)
    expect(runs).toHaveLength(MAX_SCRIPT_RUNS)
    expect(runs[0].id).toBe(`cap-${MAX_SCRIPT_RUNS + 1}`)
    expect(runs.map((item) => item.id)).not.toContain('run-1')
    expect(runs.map((item) => item.id)).not.toContain('run-2')
  }, 30_000)
})
