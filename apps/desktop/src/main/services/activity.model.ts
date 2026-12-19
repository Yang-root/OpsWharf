import type { ActivitySummary } from '../../shared/api'

export interface ActivitySourceData {
  audit: readonly unknown[]
  scheduledRuns: readonly unknown[]
  deployments: readonly unknown[]
  runbookRuns: readonly unknown[]
  scriptRuns: readonly unknown[]
}

/** 不属于运维操作或由专门执行记录统一统计的审计工具，避免阅读类调用与重复计数。 */
const IGNORED_AUDIT_TOOLS = new Set([
  'ops_list_connections',
  'ops_knowledge_search',
  'ops_render_chart',
  'ops_task_history',
  'ops_handover_report',
  'ops_collaborate',
  'ops_postmortem_draft',
  'ops_create_inspection_plan',
  'ops_ssh_list_dir',
  // 以下操作已有独立持久化执行记录，改由对应记录计数
  'ops_docker_deploy',
  'ops_release_deploy',
  'ops_release_rollback',
  'ops_release_promote',
  'ops_release_batch',
  'ops_release_observation',
  'ops_runbook_run',
  'ops_ssh_run_script',
  'ops_workflow_start',
  'ops_run_diagnosis'
])

const READ_ONLY_TOOL_SUFFIX = /(_list|_detail|_tickets|_history)$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** 把 ISO 时间戳转为本地日期键 YYYY-MM-DD；无效时间返回 null。 */
export function localDateKey(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return null
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

/** 判断一条审计记录是否代表一次真实执行的自动化运维操作。 */
export function isCountedAuditEntry(value: unknown): value is Record<string, unknown> & { at: string } {
  if (!isRecord(value)) return false
  if (typeof value.at !== 'string' || typeof value.tool !== 'string') return false
  const tool = value.tool
  if (!tool || tool.startsWith('ui_')) return false
  if (tool.startsWith('diagnosis:')) return true
  if (!tool.startsWith('ops_')) return false
  if (IGNORED_AUDIT_TOOLS.has(tool) || READ_ONLY_TOOL_SUFFIX.test(tool)) return false
  return true
}

function addCount(counts: Record<string, number>, value: unknown): void {
  const key = localDateKey(value)
  if (!key) return
  counts[key] = (counts[key] ?? 0) + 1
}

/**
 * 聚合真实执行记录：
 * - ai-audit.jsonl：Agent 自动化运维工具调用、诊断剧本与手动巡检
 * - scheduled-task-runs.json：定时任务执行（跳过 skipped）
 * - deployments.json：自动化部署
 * - runbook-runs.json：运维手册执行
 * - script-runs.jsonl：受控脚本执行
 */
export function buildActivitySummary(
  data: ActivitySourceData,
  now: Date = new Date()
): ActivitySummary {
  const counts: Record<string, number> = {}

  for (const entry of data.audit) {
    if (isCountedAuditEntry(entry)) addCount(counts, entry.at)
  }
  for (const run of data.scheduledRuns) {
    if (isRecord(run) && run.status !== 'skipped') addCount(counts, run.startedAt)
  }
  for (const deployment of data.deployments) {
    if (isRecord(deployment)) addCount(counts, deployment.startedAt)
  }
  for (const run of data.runbookRuns) {
    if (isRecord(run)) addCount(counts, run.startedAt)
  }
  for (const run of data.scriptRuns) {
    if (isRecord(run)) addCount(counts, run.startedAt ?? run.at)
  }

  return { counts, updatedAt: now.toISOString() }
}