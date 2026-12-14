import { describe, expect, it, vi } from 'vitest'
import type { ScriptRunDetail, ScriptRunPreview } from '../../shared/api'
import type { SshCommandResult } from '../connectors/ssh.connector'
import {
  executeStorageCleanup,
  prepareStorageCleanup,
  scanStorage,
  type StorageDeps,
  type StorageRemote
} from './storage-governance.service'

const NOW = Date.parse('2026-12-11T12:00:00.000Z')
const DAY = 86_400_000
const MB = 1024 * 1024

function commandResult(
  stdout = '',
  overrides: Partial<SshCommandResult> = {}
): SshCommandResult {
  return { stdout, stderr: '', exitCode: 0, truncated: false, ...overrides }
}

function findRecord(path: string, size: number, daysAgo: number): string {
  return `f\t${size}\t${(NOW - daysAgo * DAY) / 1000}\t${path}\0`
}

function fakeRemote(
  responses: SshCommandResult[],
  info: StorageRemote['info'] = {
    connectionId: 'conn-a',
    connectionName: '主机 A',
    env: 'test'
  }
): StorageRemote {
  return {
    info,
    run: async () => {
      const next = responses.shift()
      if (!next) throw new Error('没有预置更多命令响应')
      return next
    },
    close: () => {}
  }
}

function makeDeps(overrides: Partial<StorageDeps> = {}): StorageDeps {
  return {
    openRemote: async () => {
      throw new Error('未配置 openRemote')
    },
    resolveConnection: async () => ({ id: 'conn-a', name: '主机 A', env: 'test' }),
    prepareScript: async () => {
      throw new Error('未配置 prepareScript')
    },
    executeScript: async () => {
      throw new Error('未配置 executeScript')
    },
    waitForRun: async () => {},
    getRun: async () => null,
    audit: async () => {},
    now: () => NOW,
    ...overrides
  }
}

describe('scanStorage', () => {
  it('逐目录采集并汇总候选与增长近似', async () => {
    const responses = [
      commandResult(`${100 * 1024}\t/var/log\n`),
      commandResult(
        findRecord('/var/log/app.log', 10 * MB, 8) +
          `l\t0\t${NOW / 1000}\t/var/log/current\0`
      ),
      commandResult(`${50 * 1024}\t/data\n`),
      commandResult(findRecord('/data/big.bin', 600 * MB, 8))
    ]

    const report = await scanStorage(
      { connectionId: 'conn-a', roots: ['/var/log', '/data'] },
      {
        deps: makeDeps({ openRemote: async () => fakeRemote(responses) })
      }
    )

    expect(report.connectionName).toBe('主机 A')
    expect(report.roots).toHaveLength(2)
    expect(report.summary.fileCount).toBe(2)
    expect(report.summary.symlinkCount).toBe(1)
    expect(report.summary.candidateCount).toBe(2)
    expect(report.summary.candidateBytes).toBe(610 * MB)
    expect(report.summary.totalBytes).toBe(150 * MB)
    expect(report.warnings).toHaveLength(0)
  })

  it('单个目录权限不足时保留其他目录并标记 partial', async () => {
    const responses = [
      commandResult(`${100 * 1024}\t/var/log\n`, { stderr: 'du: cannot read directory /var/log/private' }),
      commandResult(findRecord('/var/log/app.log', 10 * MB, 8), {
        stderr: 'find: /var/log/private: Permission denied',
        exitCode: 1
      })
    ]

    const report = await scanStorage(
      { connectionId: 'conn-a', roots: ['/var/log'] },
      { deps: makeDeps({ openRemote: async () => fakeRemote(responses) }) }
    )

    expect(report.roots[0].status).toBe('partial')
    expect(report.roots[0].error).toContain('Permission denied')
    expect(report.summary.candidateCount).toBe(1)
    expect(report.headline).toContain('不完整')
    expect(report.warnings.length).toBeGreaterThan(0)
  })

  it('find 命令抛错时不阻断扫描，目录标记为 failed', async () => {
    const responses = [
      commandResult('', { stderr: 'du: cannot access', exitCode: 1 }),
      commandResult('', { stderr: 'find: not found', exitCode: 127 })
    ]

    const report = await scanStorage(
      { connectionId: 'conn-a', roots: ['/var/log'] },
      { deps: makeDeps({ openRemote: async () => fakeRemote(responses) }) }
    )

    expect(report.roots[0].status).toBe('failed')
    expect(report.summary.failedRoots).toBe(1)
    expect(report.headline).toContain('扫描失败')
  })

  it('scope 外的连接在连接目标机前直接拒绝', async () => {
    const openRemote = vi.fn()
    await expect(
      scanStorage(
        { connectionId: 'conn-a', roots: ['/var/log'] },
        { deps: makeDeps({ openRemote }), scope: new Set(['conn-b']) }
      )
    ).rejects.toThrow('授权范围')
    expect(openRemote).not.toHaveBeenCalled()
  })
})

describe('prepareStorageCleanup', () => {
  const inspectRaw =
    `meta\t${NOW / 1000}\t\t-\0` +
    `ready\t${10 * MB}\t${(NOW - 8 * DAY) / 1000}\t/var/log/a.log\0` +
    'skip\t0\tactive\t/var/log/b.log\0' +
    'skip\t0\tsymlink\t/var/log/c.log\0'

  it('只把通过检查的文件放入预览，拒绝项单独返回', async () => {
    const preview = await prepareStorageCleanup(
      { connectionId: 'conn-a', roots: ['/var/log'], paths: ['/var/log/a.log', '/var/log/b.log', '/var/log/c.log'] },
      {
        origin: 'ui',
        deps: makeDeps({ openRemote: async () => fakeRemote([commandResult(inspectRaw)]) })
      }
    )

    expect(preview.targets).toEqual([
      { path: '/var/log/a.log', size: 10 * MB, modifiedAt: new Date(NOW - 8 * DAY).toISOString() }
    ])
    expect(preview.rejected).toEqual([
      { path: '/var/log/b.log', reason: '文件仍在活跃修改期' },
      { path: '/var/log/c.log', reason: '符号链接，已拒绝' }
    ])
    expect(preview.totalBytes).toBe(10 * MB)
    expect(preview.script).toContain("inspect_one '/var/log/a.log'")
    expect(preview.env).toBe('test')
  })

  it('检查输出缺失的文件进入拒绝清单', async () => {
    const preview = await prepareStorageCleanup(
      { connectionId: 'conn-a', roots: ['/var/log'], paths: ['/var/log/a.log'] },
      {
        origin: 'ui',
        deps: makeDeps({ openRemote: async () => fakeRemote([commandResult('')]) })
      }
    )
    expect(preview.targets).toHaveLength(0)
    expect(preview.rejected[0].reason).toContain('缺少')
  })

  it('扫描目录外的路径在打开连接前被拒绝', async () => {
    const openRemote = vi.fn()
    await expect(
      prepareStorageCleanup(
        { connectionId: 'conn-a', roots: ['/var/log'], paths: ['/etc/passwd'] },
        { origin: 'ui', deps: makeDeps({ openRemote }) }
      )
    ).rejects.toThrow('受保护')
    expect(openRemote).not.toHaveBeenCalled()
  })
})

describe('executeStorageCleanup', () => {
  const inspectRaw =
    `meta\t${NOW / 1000}\t\t-\0` +
    `ready\t${10 * MB}\t${(NOW - 8 * DAY) / 1000}\t/var/log/a.log\0`

  async function prepare(
    env: 'test' | 'prod' = 'test'
  ): Promise<{ cleanupId: string; deps: StorageDeps; audit: ReturnType<typeof vi.fn> }> {
    const audit = vi.fn(async () => {})
    const deps = makeDeps({
      openRemote: async () =>
        fakeRemote([commandResult(inspectRaw)], {
          connectionId: 'conn-a',
          connectionName: '主机 A',
          env
        }),
      resolveConnection: async () => ({ id: 'conn-a', name: '主机 A', env }),
      audit
    })
    const preview = await prepareStorageCleanup(
      { connectionId: 'conn-a', roots: ['/var/log'], paths: ['/var/log/a.log'] },
      { origin: 'ui', deps }
    )
    return { cleanupId: preview.cleanupId, deps, audit }
  }

  it('复用脚本执行、解析逐项结果并重新扫描复查', async () => {
    const { cleanupId, deps, audit } = await prepare()
    const prepareScript = vi.fn(async () => ({ previewId: 'pv-1' }) as ScriptRunPreview)
    const executeScript = vi.fn(async () => ({ runId: 'run-1' }))
    const getRun = vi.fn(
      async () =>
        ({
          id: 'run-1',
          status: 'succeeded',
          exitCode: 0,
          stdout: `removed\t${10 * MB}\t\t/var/log/a.log\0`
        }) as ScriptRunDetail
    )
    const recheckResponses = [commandResult('90\t/var/log\n'), commandResult('')]
    const openRemote = vi.fn(async () => fakeRemote(recheckResponses))

    const result = await executeStorageCleanup(
      { cleanupId },
      {
        deps: {
          ...deps,
          prepareScript,
          executeScript,
          getRun,
          openRemote
        }
      }
    )

    expect(prepareScript).toHaveBeenCalledWith(
      expect.objectContaining({
        origin: 'ui',
        definition: expect.objectContaining({
          connectionId: 'conn-a',
          interpreter: 'bash'
        })
      })
    )
    expect(result.status).toBe('succeeded')
    expect(result.removedCount).toBe(1)
    expect(result.removedBytes).toBe(10 * MB)
    expect(result.recheck?.summary.candidateCount).toBe(0)
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ tool: 'ops_storage_cleanup', status: 'ok' })
    )
  })

  it('脚本失败时不标记成功并保留复查', async () => {
    const { cleanupId, deps } = await prepare()
    const openRemote = vi.fn(async () =>
      fakeRemote([commandResult('90\t/var/log\n'), commandResult(findRecord('/var/log/a.log', 10 * MB, 8))])
    )

    const result = await executeStorageCleanup(
      { cleanupId },
      {
        deps: {
          ...deps,
          openRemote,
          prepareScript: async () => ({ previewId: 'pv-1' }) as ScriptRunPreview,
          executeScript: async () => ({ runId: 'run-1' }),
          getRun: async () =>
            ({
              id: 'run-1',
              status: 'failed',
              exitCode: 1,
              stdout: ''
            }) as ScriptRunDetail
        }
      }
    )

    expect(result.status).toBe('failed')
    expect(result.note).toContain('人工核对')
    expect(result.recheck?.summary.candidateCount).toBe(1)
  })

  it('生产连接必须输入连接名', async () => {
    const { cleanupId, deps } = await prepare('prod')
    await expect(executeStorageCleanup({ cleanupId }, { deps })).rejects.toThrow('生产连接')
  })

  it('Agent 执行缺少审批标识时拒绝', async () => {
    const deps = makeDeps({
      openRemote: async () =>
        fakeRemote([commandResult(inspectRaw)], {
          connectionId: 'conn-a',
          connectionName: '主机 A',
          env: 'test'
        })
    })
    const preview = await prepareStorageCleanup(
      { connectionId: 'conn-a', roots: ['/var/log'], paths: ['/var/log/a.log'] },
      { origin: 'agent', deps }
    )
    await expect(
      executeStorageCleanup({ cleanupId: preview.cleanupId }, { deps })
    ).rejects.toThrow('审批标识')
  })

  it('预览一次性使用', async () => {
    const { cleanupId, deps } = await prepare()
    const fullDeps = {
      ...deps,
      openRemote: async () => fakeRemote([commandResult('90\t/var/log\n'), commandResult('')]),
      prepareScript: async () => ({ previewId: 'pv-1' }) as ScriptRunPreview,
      executeScript: async () => ({ runId: 'run-1' }),
      getRun: async () =>
        ({
          id: 'run-1',
          status: 'succeeded',
          exitCode: 0,
          stdout: `removed\t${10 * MB}\t\t/var/log/a.log\0`
        }) as ScriptRunDetail
    }

    await executeStorageCleanup({ cleanupId }, { deps: fullDeps })
    await expect(executeStorageCleanup({ cleanupId }, { deps: fullDeps })).rejects.toThrow(
      '不存在或已执行'
    )
  })
})
