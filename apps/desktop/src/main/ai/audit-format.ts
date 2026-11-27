import { maskSensitive } from './mask'

export interface AiAuditEntry {
  at: string
  source: 'agent' | 'user'
  tool: string
  connectionId?: string
  status: 'ok' | 'error'
  durationMs: number
  args?: string
  error?: string
  approval?: 'allowed' | 'denied' | 'not_required'
  confirmedBy?: string
}

const MAX_ARGS_CHARS = 1000

const SOURCE_LABEL: Record<AiAuditEntry['source'], string> = {
  agent: 'Agent',
  user: '用户'
}

const STATUS_LABEL: Record<AiAuditEntry['status'], string> = {
  ok: '成功',
  error: '失败'
}

const APPROVAL_LABEL: Record<NonNullable<AiAuditEntry['approval']>, string> = {
  allowed: '允许',
  denied: '拒绝',
  not_required: '无需审批'
}

export const AUDIT_CSV_COLUMNS = [
  '时间',
  '来源',
  '工具',
  '连接ID',
  '状态',
  '审批',
  '确认人',
  '耗时(ms)',
  '参数',
  '错误'
] as const

/** 审计参数先脱敏再截断，避免 SQL 中的敏感字面量落盘。 */
export function summarizeAuditArgs(args: Record<string, unknown>): string {
  const text = maskSensitive(JSON.stringify(args))
  return text.length > MAX_ARGS_CHARS ? `${text.slice(0, MAX_ARGS_CHARS)}…` : text
}

export function formatAuditLine(entry: AiAuditEntry): string {
  return `${JSON.stringify(entry)}\n`
}

function csvCell(value: string | number | undefined): string {
  const text = value === undefined ? '' : String(value)
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

/** 审计 CSV：列顺序固定，供导出与单测复用。 */
export function buildAuditCsv(entries: readonly AiAuditEntry[]): string {
  const lines = [AUDIT_CSV_COLUMNS.join(',')]
  for (const entry of entries) {
    lines.push(
      [
        entry.at,
        SOURCE_LABEL[entry.source],
        entry.tool,
        entry.connectionId,
        STATUS_LABEL[entry.status],
        entry.approval ? APPROVAL_LABEL[entry.approval] : '',
        entry.confirmedBy,
        entry.durationMs,
        entry.args,
        entry.error
      ]
        .map(csvCell)
        .join(',')
    )
  }
  return lines.join('\r\n')
}
