import { describe, expect, it } from 'vitest'
import { buildActivitySummary, isCountedAuditEntry, localDateKey } from './activity.model'

describe('activity.model', () => {
  it('把 ISO 时间转换为本地日期键', () => {
    const date = new Date(2026, 11, 18, 9, 30, 0)
    expect(localDateKey(date.toISOString())).toBe('2026-12-18')
    expect(localDateKey('not-a-date')).toBeNull()
    expect(localDateKey(undefined)).toBeNull()
  })

  it('只统计真实运维操作，排除只读工具、UI 操作与已单独计数的工具', () => {
    expect(isCountedAuditEntry({ at: '2026-12-18T01:00:00.000Z', tool: 'ops_mysql_query' })).toBe(true)
    expect(isCountedAuditEntry({ at: '2026-12-18T01:00:00.000Z', tool: 'diagnosis:ssh-metrics' })).toBe(true)
    expect(isCountedAuditEntry({ at: '2026-12-18T01:00:00.000Z', tool: 'ops_inspection_run' })).toBe(true)
    expect(isCountedAuditEntry({ at: '2026-12-18T01:00:00.000Z', tool: 'ops_list_connections' })).toBe(false)
    expect(isCountedAuditEntry({ at: '2026-12-18T01:00:00.000Z', tool: 'ops_release_detail' })).toBe(false)
    expect(isCountedAuditEntry({ at: '2026-12-18T01:00:00.000Z', tool: 'ui_mysql_write' })).toBe(false)
    expect(isCountedAuditEntry({ at: '2026-12-18T01:00:00.000Z', tool: 'ops_docker_deploy' })).toBe(false)
    expect(isCountedAuditEntry({ at: '2026-12-18T01:00:00.000Z', tool: 'ops_ssh_run_script' })).toBe(false)
  })

  it('合并审计、定时任务、部署、手册与脚本执行记录并按天累加', () => {
    const at = new Date(2026, 11, 18, 10, 0, 0).toISOString()
    const summary = buildActivitySummary(
      {
        audit: [
          { at, tool: 'ops_mysql_query' },
          { at, tool: 'ops_docker_deploy' },
          { at, tool: 'diagnosis:ssh-metrics' }
        ],
        scheduledRuns: [
          { startedAt: at, status: 'success' },
          { startedAt: at, status: 'skipped' }
        ],
        deployments: [{ startedAt: at }],
        runbookRuns: [{ startedAt: at }],
        scriptRuns: [{ startedAt: at }]
      },
      new Date(2026, 11, 18, 12, 0, 0)
    )
    expect(summary.counts).toEqual({ '2026-12-18': 6 })
    expect(summary.updatedAt).toBe(new Date(2026, 11, 18, 12, 0, 0).toISOString())
  })

  it('记录缺失或损坏时返回空统计', () => {
    const summary = buildActivitySummary({
      audit: [null, {}, { at: 'bad', tool: 'ops_mysql_query' }],
      scheduledRuns: [],
      deployments: [],
      runbookRuns: [],
      scriptRuns: []
    })
    expect(summary.counts).toEqual({})
  })
})