import { describe, expect, it } from 'vitest'
import type { AiAuditRecord } from '@shared/api'
import {
  buildAiTimeline,
  filterAuditRecords,
  shortSessionId,
  type TimelineMessageInput
} from './ai-timeline'

function audit(overrides: Partial<AiAuditRecord> = {}): AiAuditRecord {
  return {
    at: '2026-01-01T10:00:00.000Z',
    source: 'agent',
    tool: 'ops_mysql_query',
    sessionId: 'session-abcdefgh-1234',
    status: 'ok',
    durationMs: 12,
    args: '{"sql":"select 1"}',
    ...overrides
  }
}

const messages: TimelineMessageInput[] = [
  { id: 'm1', role: 'user', text: '帮我排查慢查询', at: '2026-01-01T10:00:00.000Z' },
  {
    id: 'm2',
    role: 'assistant',
    text: '正在查询',
    at: '2026-01-01T10:00:02.000Z'
  },
  { id: 'm3', role: 'user', text: '旧消息没有时间戳' }
]

describe('buildAiTimeline', () => {
  it('按时间倒序合并消息与工具事件，旧消息排末尾', () => {
    const items = buildAiTimeline(messages, [
      audit({ at: '2026-01-01T10:00:01.000Z', tool: 'ops_mysql_query' }),
      audit({ at: '2026-01-01T10:00:03.000Z', tool: 'ops_redis_scan' })
    ])

    expect(items.map((item) => (item.kind === 'tool' ? item.record.tool : item.id))).toEqual([
      'ops_redis_scan',
      'msg-m2',
      'ops_mysql_query',
      'msg-m1',
      'msg-m3'
    ])
  })

  it('关键字匹配消息正文与审计参数', () => {
    const items = buildAiTimeline(messages, [audit()], 'select')
    expect(items).toHaveLength(1)
    expect(items[0].kind).toBe('tool')

    const messageItems = buildAiTimeline(messages, [audit()], '慢查询')
    expect(messageItems).toHaveLength(1)
    expect(messageItems[0].kind).toBe('message')
  })
})

describe('filterAuditRecords', () => {
  it('失败包含拒绝，拒绝仅保留 denied', () => {
    const records = [
      audit({ at: '2026-01-01T10:00:00.000Z', status: 'ok' }),
      audit({ at: '2026-01-01T10:00:01.000Z', status: 'error', tool: 'ops_mysql_write' }),
      audit({
        at: '2026-01-01T10:00:02.000Z',
        status: 'ok',
        approval: 'denied',
        tool: 'approval'
      })
    ]

    expect(filterAuditRecords(records, { status: 'all' }).map((item) => item.tool)).toEqual([
      'approval',
      'ops_mysql_write',
      'ops_mysql_query'
    ])
    expect(filterAuditRecords(records, { status: 'error' }).map((item) => item.tool)).toEqual([
      'approval',
      'ops_mysql_write'
    ])
    expect(filterAuditRecords(records, { status: 'denied' }).map((item) => item.tool)).toEqual([
      'approval'
    ])
  })

  it('关键字过滤工具与参数', () => {
    const records = [
      audit({ tool: 'ops_mysql_query', args: '{"sql":"select * from orders"}' }),
      audit({ tool: 'ops_redis_scan', args: '{"pattern":"user:*"}' })
    ]
    expect(
      filterAuditRecords(records, { status: 'all', keyword: 'ORDERS' }).map((item) => item.tool)
    ).toEqual(['ops_mysql_query'])
  })
})

describe('shortSessionId', () => {
  it('为空显示未关联，较长时中间省略', () => {
    expect(shortSessionId(undefined)).toBe('未关联会话')
    expect(shortSessionId('short')).toBe('short')
    expect(shortSessionId('1234567890abcdef')).toBe('12345678…cdef')
  })
})
