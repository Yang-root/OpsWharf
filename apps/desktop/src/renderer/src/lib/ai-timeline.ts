import type { AiAuditRecord } from '@shared/api'

export interface TimelineMessageInput {
  id: string
  role: 'user' | 'assistant'
  text: string
  thought?: string
  at?: string
}

export type AiTimelineItem =
  | {
      kind: 'message'
      id: string
      at: string | null
      role: 'user' | 'assistant'
      text: string
      thought?: string
    }
  | { kind: 'tool'; id: string; at: string; record: AiAuditRecord }

export interface AuditFilterOptions {
  status: 'all' | 'error' | 'denied'
  keyword?: string
}

function normalizeKeyword(keyword: string | undefined): string {
  return (keyword ?? '').trim().toLowerCase()
}

function matchKeyword(term: string, values: Array<string | undefined>): boolean {
  if (!term) return true
  return values.some(
    (value) => typeof value === 'string' && value.toLowerCase().includes(term)
  )
}

function timeValue(at: string | null): number {
  if (!at) return Number.NaN
  return Date.parse(at)
}

/** 合并本地消息与审计事件，按时间倒序；无时间戳的旧消息排在末尾。 */
export function buildAiTimeline(
  messages: TimelineMessageInput[],
  audit: AiAuditRecord[],
  keyword?: string
): AiTimelineItem[] {
  const term = normalizeKeyword(keyword)
  const items: AiTimelineItem[] = []

  for (const message of messages) {
    if (!matchKeyword(term, [message.text, message.thought])) continue
    items.push({
      kind: 'message',
      id: `msg-${message.id}`,
      at: message.at ?? null,
      role: message.role,
      text: message.text,
      thought: message.thought
    })
  }

  audit.forEach((record, index) => {
    if (
      !matchKeyword(term, [
        record.taskId,
        record.tool,
        record.args,
        record.error,
        record.connectionId,
        record.sessionId
      ])
    ) {
      return
    }
    items.push({
      kind: 'tool',
      id: `audit-${index}-${record.at}`,
      at: record.at,
      record
    })
  })

  return items.sort((left, right) => {
    const leftTime = timeValue(left.at)
    const rightTime = timeValue(right.at)
    const leftInvalid = Number.isNaN(leftTime)
    const rightInvalid = Number.isNaN(rightTime)
    if (leftInvalid && rightInvalid) return 0
    if (leftInvalid) return 1
    if (rightInvalid) return -1
    return rightTime - leftTime
  })
}

/** 审计列表筛选；返回最新在前的顺序。 */
export function filterAuditRecords(
  audit: AiAuditRecord[],
  options: AuditFilterOptions
): AiAuditRecord[] {
  const term = normalizeKeyword(options.keyword)
  return audit
    .filter((record) => {
      if (
        options.status === 'error' &&
        record.status !== 'error' &&
        record.approval !== 'denied'
      ) {
        return false
      }
      if (options.status === 'denied' && record.approval !== 'denied') return false
      return matchKeyword(term, [
        record.taskId,
        record.tool,
        record.args,
        record.error,
        record.connectionId,
        record.sessionId
      ])
    })
    .reverse()
}

export function shortSessionId(value?: string | null): string {
  if (!value) return '未关联会话'
  return value.length > 14 ? `${value.slice(0, 8)}…${value.slice(-4)}` : value
}
