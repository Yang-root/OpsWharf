import { describe, expect, it } from 'vitest'
import type { ScheduledRunRecord } from '../../shared/api'
import { selectRunHistory, summarizeRecentRunForConnection } from './history-context'

function run(overrides: Partial<ScheduledRunRecord> = {}): ScheduledRunRecord {
  return {
    id: 'r1',
    taskId: 't1',
    taskName: '夜间巡检',
    templateId: 'mysql-basic',
    templateName: 'MySQL 基础巡检',
    trigger: 'schedule',
    status: 'partial',
    startedAt: '2026-11-27T02:00:00.000Z',
    finishedAt: '2026-11-27T02:01:00.000Z',
    durationMs: 60_000,
    attempts: 1,
    successCount: 1,
    failureCount: 1,
    items: [
      { connectionId: 'c1', name: 'db1', ok: true, durationMs: 1000 },
      { connectionId: 'c2', name: 'db2', ok: false, durationMs: 1200, error: 'timeout' }
    ],
    ...overrides
  }
}

describe('selectRunHistory', () => {
  it('按作用域裁剪明细并重算成功失败数', () => {
    const result = selectRunHistory([run()], new Set(['c1']), { limit: 5 })
    expect(result.entries).toHaveLength(1)
    expect(result.entries[0].items.map((item) => item.connectionId)).toEqual(['c1'])
    expect(result.entries[0].successCount).toBe(1)
    expect(result.entries[0].failureCount).toBe(0)
    expect(result.hiddenConnections).toBe(1)
  })

  it('全部连接都在作用域外时整条隐藏', () => {
    const result = selectRunHistory([run()], new Set(['c3']), { limit: 5 })
    expect(result.entries).toEqual([])
    expect(result.hiddenRuns).toBe(1)
    expect(result.hiddenConnections).toBe(2)
  })

  it('连接过滤在作用域内生效', () => {
    const result = selectRunHistory([run()], null, { connectionId: 'c2', limit: 5 })
    expect(result.entries[0].items.map((item) => item.connectionId)).toEqual(['c2'])
    expect(result.entries[0].failureCount).toBe(1)
  })

  it('作用域外的连接过滤返回空，不泄露存在性', () => {
    const result = selectRunHistory([run()], new Set(['c1']), {
      connectionId: 'c2',
      limit: 5
    })
    expect(result.entries).toEqual([])
  })

  it('按开始时间倒序并限制条数', () => {
    const result = selectRunHistory(
      [
        run({ id: 'r1', startedAt: '2026-11-26T02:00:00.000Z' }),
        run({ id: 'r2', startedAt: '2026-11-28T02:00:00.000Z' })
      ],
      null,
      { limit: 1 }
    )
    expect(result.entries.map((item) => item.id)).toEqual(['r2'])
  })

  it('错误信息脱敏并截断', () => {
    const result = selectRunHistory(
      [
        run({
          items: [
            {
              connectionId: 'c1',
              name: 'db1',
              ok: false,
              durationMs: 10,
              error: "password='p@ss' 13812345678"
            }
          ]
        })
      ],
      null,
      { limit: 5 }
    )
    const error = result.entries[0].items[0].error ?? ''
    expect(error).not.toContain('p@ss')
    expect(error).not.toContain('13812345678')
  })

  it('有作用域时不返回无法判定范围的空明细运行', () => {
    const skipped = run({ id: 'skip', items: [], status: 'skipped', message: '已跳过' })
    expect(selectRunHistory([skipped], new Set(['c1']), { limit: 5 }).entries).toEqual([])
    expect(selectRunHistory([skipped], null, { limit: 5 }).entries).toHaveLength(1)
  })
})

describe('summarizeRecentRunForConnection', () => {
  it('优先选择失败或部分失败的运行', () => {
    const summary = summarizeRecentRunForConnection(
      [
        run({ id: 'ok', status: 'success', startedAt: '2026-11-28T02:00:00.000Z' }),
        run({ id: 'bad', status: 'failed', startedAt: '2026-11-27T02:00:00.000Z' })
      ],
      'c1',
      null
    )
    expect(summary?.status).toBe('failed')
  })

  it('没有失败记录时取最近一次运行', () => {
    const summary = summarizeRecentRunForConnection([run({ status: 'success' })], 'c1', null)
    expect(summary?.status).toBe('success')
    expect(summary?.taskName).toBe('夜间巡检')
  })

  it('连接不在作用域内或没有记录时返回 null', () => {
    expect(summarizeRecentRunForConnection([run()], 'c1', new Set(['c2']))).toBeNull()
    expect(summarizeRecentRunForConnection([], 'c1', null)).toBeNull()
  })
})
