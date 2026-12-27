import type {
  AiApprovalGrantLevel,
  AiApprovalRisk,
  AiAuditQueryInput,
  AiAuditRecord
} from '../../shared/api'
import { APPROVAL_GRANT_LEVEL_LABELS } from '../../shared/contracts/approval'
import { isSha256Hex } from '../services/change-preview.model'
import { maskSensitive } from './mask'

export type AiAuditEntry = AiAuditRecord

export const DEFAULT_AUDIT_LIMIT = 500
export const MAX_AUDIT_LIMIT = 1000

const MAX_ARGS_CHARS = 1000

/** 按会话过滤并保留最近 N 条；limit 超出范围时收敛。 */
export function selectAuditEntries(
  entries: readonly AiAuditEntry[],
  input?: AiAuditQueryInput
): AiAuditEntry[] {
  const requested =
    typeof input?.limit === 'number' && Number.isFinite(input.limit)
      ? Math.trunc(input.limit)
      : DEFAULT_AUDIT_LIMIT
  const limit = Math.max(1, Math.min(MAX_AUDIT_LIMIT, requested))
  const filtered = filterAuditScope(entries,input)
  return filtered.slice(-limit)
}

export function filterAuditScope(entries:readonly AiAuditEntry[],input?:AiAuditQueryInput) {
  for(const value of [input?.sessionId,input?.taskId]) {
    if(value!==undefined && (typeof value!=='string' || !value.trim())) throw Error('无效的审计查询范围')
  }
  return entries.filter(e=>(!input?.sessionId || e.sessionId===input.sessionId.trim()) &&
    (!input?.taskId || e.taskId===input.taskId.trim()))
}

const SOURCE_LABEL: Record<AiAuditEntry['source'], string> = {
  agent: 'Agent',
  user: '用户',
  diagnosis: '诊断剧本'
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

const VALID_APPROVAL_LEVELS = new Set<AiApprovalGrantLevel>([
  'once',
  'session',
  'denied',
  'timeout',
  'revise',
  'hard_blocked'
])

const VALID_RISKS = new Set<AiApprovalRisk>(['low', 'medium', 'high', 'critical'])

export const AUDIT_CSV_COLUMNS = [
  '时间',
  '来源',
  '会话ID',
  '工具',
  '连接ID',
  '状态',
  '审批',
  '确认人',
  '耗时(ms)',
  '参数',
  '错误',
  '任务ID'
] as const

/** 审计参数先脱敏再截断，避免 SQL 中的敏感字面量落盘。 */
export function summarizeAuditArgs(args: Record<string, unknown>): string {
  const text = JSON.stringify(args,(key,value)=>
    /^(password|passwd|pwd|secret|token|access[_-]?token|refresh[_-]?token|api[_-]?key|private[_-]?key|passphrase|authorization|cookie|kubeconfig|client[_-]?secret)$/i.test(key)?'***':typeof value==='string'?cleanText(value):value)
  return text.length > MAX_ARGS_CHARS ? `${text.slice(0, MAX_ARGS_CHARS)}…` : text
}

function cleanText(text:string) {
  return maskSensitive(text
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/gi,'***')
    .replace(/\b(?:authorization|cookie)\s*[:=][^\r\n]*/gi,'[凭据已隐藏]')
    .replace(/(["']?\b(?:passphrase|private[_-]?key|access[_-]?token|refresh[_-]?token|api[_-]?key|client[_-]?secret|password|passwd|pwd|secret|token)\b["']?\s*[:=]\s*)(?:"(?:[^"\\]|\\.)*"|'[^']*'|[^\s,;}]+)/gi,'$1***'))
}

/** 只复制审计契约字段，历史记录在查询与导出时也重新脱敏；64 位 hex 哈希豁免手机号误伤。 */
export function safeAuditEntry(entry:AiAuditEntry):AiAuditEntry {
  const text=(v:unknown)=>typeof v==='string'?cleanText(v).slice(0,512):undefined
  const hexHash=(v:unknown)=>isSha256Hex(v)?v.toLowerCase():undefined
  const risk=(v:unknown)=>typeof v==='string' && VALID_RISKS.has(v as AiApprovalRisk)?v as AiApprovalRisk:undefined
  const level=(v:unknown)=>typeof v==='string' && VALID_APPROVAL_LEVELS.has(v as AiApprovalGrantLevel)?v as AiApprovalGrantLevel:undefined
  let args:string|undefined
  if(typeof entry.args==='string') {
    try {
      const value=JSON.parse(entry.args)
      args=value && typeof value==='object'?summarizeAuditArgs(value):text(entry.args)
    } catch { args=text(entry.args) }
  }
  const approvalLevel = level(entry.approvalLevel)
  const staticRisk = risk(entry.staticRisk)
  const aiRisk = risk(entry.aiRisk)
  const finalRisk = risk(entry.finalRisk)
  const grantId = text(entry.grantId)
  const hardBlockRuleId = text(entry.hardBlockRuleId)
  const planHash = hexHash(entry.planHash)
  const actionHash = hexHash(entry.actionHash)
  const previewHash = hexHash(entry.previewHash)
  return {
    at:text(entry.at)??'',
    tool:text(entry.tool)??'',
    source:entry.source,
    status:entry.status,
    sessionId:text(entry.sessionId),
    taskId:text(entry.taskId),
    connectionId:text(entry.connectionId),
    durationMs:Number.isFinite(entry.durationMs)?Math.max(0,entry.durationMs):0,
    args,
    error:text(entry.error),
    approval:entry.approval && Object.hasOwn(APPROVAL_LABEL,entry.approval)?entry.approval:undefined,
    confirmedBy:text(entry.confirmedBy),
    ...(approvalLevel ? { approvalLevel } : {}),
    ...(staticRisk ? { staticRisk } : {}),
    ...(aiRisk ? { aiRisk } : {}),
    ...(finalRisk ? { finalRisk } : {}),
    ...(grantId ? { grantId } : {}),
    ...(hardBlockRuleId ? { hardBlockRuleId } : {}),
    ...(planHash ? { planHash } : {}),
    ...(actionHash ? { actionHash } : {}),
    ...(previewHash ? { previewHash } : {})
  }
}

export function formatAuditLine(entry: AiAuditEntry): string {
  return JSON.stringify(safeAuditEntry(entry))+'\n'
}

function csvCell(value: string | number | undefined): string {
  const raw = value === undefined ? '' : String(value)
  const text = /^[\s\uFEFF]*[=+\-@]/.test(raw) || /^[\t\r\n]/.test(raw) ? "'"+raw : raw
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

/** 审计 CSV：列顺序固定，供导出与单测复用。 */
export function buildAuditCsv(entries: readonly AiAuditEntry[]): string {
  const lines = [AUDIT_CSV_COLUMNS.join(',')]
  for (const raw of entries) {
    const entry=safeAuditEntry(raw)
    lines.push(
      [
        entry.at,
        SOURCE_LABEL[entry.source],
        entry.sessionId,
        entry.tool,
        entry.connectionId,
        STATUS_LABEL[entry.status],
        entry.approvalLevel
          ? APPROVAL_GRANT_LEVEL_LABELS[entry.approvalLevel]
          : entry.approval
            ? APPROVAL_LABEL[entry.approval]
            : '',
        entry.confirmedBy,
        entry.durationMs,
        entry.args,
        entry.error,
        entry.taskId
      ]
        .map(csvCell)
        .join(',')
    )
  }
  return lines.join('\r\n')
}
