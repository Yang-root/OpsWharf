import { describe, expect, it } from 'vitest'
import {
  buildAuditCsv,
  formatAuditLine,
  selectAuditEntries,
  summarizeAuditArgs,
  type AiAuditEntry
} from './audit-format'

describe('audit format', () => {
  it('参数脱敏', () => {
    const text = summarizeAuditArgs({ connectionId: 'c1', sql: "SELECT * FROM u WHERE password='x'" })
    expect(text).not.toContain("password='x'")
    expect(text).toContain('connectionId')
  })

  it('参数截断', () => {
    const text = summarizeAuditArgs({ sql: 'a'.repeat(2000) })
    expect(text.length).toBeLessThanOrEqual(1001)
    expect(text.endsWith('…')).toBe(true)
  })

  it('输出单行 JSONL 且不含换行', () => {
    const entry: AiAuditEntry = {
      at: '2026-11-27T00:00:00.000Z',
      source: 'agent',
      tool: 'ops_mysql_query',
      connectionId: 'c1',
      status: 'ok',
      durationMs: 12,
      args: '{"connectionId":"c1"}'
    }
    const line = formatAuditLine(entry)
    expect(line.endsWith('\n')).toBe(true)
    expect(JSON.parse(line.trim())).toEqual(entry)
  })

  it('导出 CSV 列顺序与转义', () => {
    const entries: AiAuditEntry[] = [
      {
        at: '2026-11-27T00:00:00.000Z',
        source: 'user',
        tool: 'ui_mysql_write',
        connectionId: 'c1',
        status: 'ok',
        durationMs: 12,
        approval: 'allowed',
        confirmedBy: 'local-user',
        args: '{"sql":"UPDATE t SET a=1 WHERE b=2"}'
      }
    ]
    const lines = buildAuditCsv(entries).split('\r\n')
    expect(lines[0]).toBe('时间,来源,会话ID,工具,连接ID,状态,审批,确认人,耗时(ms),参数,错误,任务ID')
    expect(lines[1]).toContain('用户,,ui_mysql_write,c1,成功,允许,local-user,12')
    expect(lines[1]).toContain('"{""sql"":""UPDATE t SET a=1 WHERE b=2""}"')
  })

  it('按会话过滤并保留最近 N 条', () => {
    const entries: AiAuditEntry[] = [
      { at: '2026-01-01T00:00:00.000Z', source: 'agent', tool: 'a', sessionId: 's1', status: 'ok', durationMs: 1 },
      { at: '2026-01-01T00:00:01.000Z', source: 'agent', tool: 'b', sessionId: 's2', status: 'ok', durationMs: 1 },
      { at: '2026-01-01T00:00:02.000Z', source: 'agent', tool: 'c', sessionId: 's1', status: 'ok', durationMs: 1 },
      { at: '2026-01-01T00:00:03.000Z', source: 'user', tool: 'd', status: 'ok', durationMs: 1 }
    ]
    expect(selectAuditEntries(entries, { sessionId: 's1' }).map((item) => item.tool)).toEqual([
      'a',
      'c'
    ])
    expect(selectAuditEntries(entries, { limit: 2 }).map((item) => item.tool)).toEqual([
      'c',
      'd'
    ])
    expect(selectAuditEntries(entries, { limit: 5000 })).toHaveLength(4)
    expect(selectAuditEntries(entries, { limit: 0 })).toHaveLength(1)
  })

  it('CSV 对逗号与引号做转义', () => {
    const csv = buildAuditCsv([
      {
        at: '2026-11-27T00:00:00.000Z',
        source: 'agent',
        tool: 'ops_mysql_write',
        status: 'error',
        durationMs: 5,
        approval: 'denied',
        args: '{"sql":"SELECT 1,2"}'
      }
    ])
    expect(csv).toContain('"{""sql"":""SELECT 1,2""}"')
    expect(csv).toContain('失败,拒绝')
  })
})
