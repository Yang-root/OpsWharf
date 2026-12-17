import type {
  AiAuditRecord,
  AlertNotification,
  Environment,
  FaultEventDetail,
  FaultEventStatus,
  FaultEvidenceItem,
  PostmortemDraft,
  PostmortemDraftSummary,
  PostmortemEvidenceRef,
  PostmortemFollowUp,
  PostmortemGenerateInput,
  PostmortemKnowledgeEntry,
  PostmortemKnowledgeQueryInput,
  PostmortemQueryInput,
  PostmortemReviewInput,
  PostmortemSourceId,
  PostmortemSourceState,
  PostmortemStatement,
  PostmortemTimelineEntry,
  ReleaseRecord,
  ScriptRunSummary
} from '../../shared/api'
import { isTerminalFaultStatus } from './fault.model'

export const POSTMORTEM_LOOKBACK_DEFAULT_HOURS = 24
export const POSTMORTEM_LOOKBACK_MIN_HOURS = 1
export const POSTMORTEM_LOOKBACK_MAX_HOURS = 168

export const POSTMORTEM_MAX_DRAFTS = 100
export const POSTMORTEM_MAX_KNOWLEDGE = 200
export const POSTMORTEM_MAX_TIMELINE = 60
export const POSTMORTEM_MAX_STATEMENTS = 20
export const POSTMORTEM_MAX_FOLLOWUPS = 12
export const POSTMORTEM_MAX_EVIDENCE_REFS = 5
export const POSTMORTEM_MAX_ENTRY_REFS = 30
export const POSTMORTEM_TEXT_LIMIT = 240

const HOUR_MS = 3_600_000

const EVENT_STATUS_LABEL: Record<FaultEventStatus, string> = {
  open: '待诊断',
  diagnosing: '诊断中',
  'waiting-confirm': '待确认',
  recovering: '恢复中',
  verifying: '验证中',
  recovered: '已恢复',
  failed: '未恢复',
  stopped: '已停止',
  interrupted: '已中断'
}

const FAULT_SOURCE_LABEL: Record<string, string> = {
  manual: '手动',
  deploy: '部署',
  monitor: '健康观察',
  inspection: '巡检'
}

const ENV_LABEL: Record<Environment, string> = {
  prod: '生产',
  test: '测试',
  local: '本地'
}

export type PostmortemDraftBody = Omit<
  PostmortemDraft,
  'id' | 'status' | 'createdAt' | 'updatedAt' | 'review'
>

export interface PostmortemWindow {
  startMs: number
  endMs: number
  start: string
  end: string
}

export interface PostmortemBuildInput {
  event: FaultEventDetail
  lookbackHours: number
  releases: ReleaseRecord[]
  notifications: AlertNotification[]
  scriptRuns: ScriptRunSummary[]
  audits: AiAuditRecord[]
  sourceErrors?: Partial<Record<PostmortemSourceId, string>>
}

export interface NormalizedPostmortemGenerateInput {
  eventId: string
  lookbackHours: number
}

export interface NormalizedPostmortemQuery {
  eventId: string | null
  status: PostmortemDraft['status'] | null
  limit: number
}

export interface NormalizedPostmortemKnowledgeQuery {
  eventId: string | null
  status: PostmortemKnowledgeEntry['status'] | null
  limit: number
}

export interface NormalizedPostmortemReviewInput {
  draftId: string
  decision: 'approved' | 'rejected'
  reviewer: string
  comment: string
  applicableConditions: string[]
}

export interface PostmortemReviewOutcome {
  draft: PostmortemDraft
  entry: PostmortemKnowledgeEntry | null
  superseded: PostmortemKnowledgeEntry[]
}

function timeOf(value: string | null | undefined): number {
  if (!value) return Number.NaN
  return Date.parse(value)
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function clip(value: string, limit = POSTMORTEM_TEXT_LIMIT): string {
  const text = value.replace(/\s+/g, ' ').trim()
  return text.length > limit ? `${text.slice(0, limit)}…` : text
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  const rounded = Math.trunc(value)
  if (rounded < min) return min
  if (rounded > max) return max
  return rounded
}

function evidenceRef(
  type: PostmortemEvidenceRef['type'],
  id: string,
  label: string,
  at: string | null
): PostmortemEvidenceRef {
  return { type, id, label: clip(label, 80), at }
}

function uniqueRefs(
  items: PostmortemEvidenceRef[],
  limit = POSTMORTEM_MAX_EVIDENCE_REFS
): PostmortemEvidenceRef[] {
  const seen = new Set<string>()
  const result: PostmortemEvidenceRef[] = []
  for (const item of items) {
    const key = `${item.type}:${item.id}`
    if (seen.has(key)) continue
    seen.add(key)
    result.push(item)
    if (result.length >= limit) break
  }
  return result
}

function inWindow(value: string | null | undefined, window: PostmortemWindow): boolean {
  const time = timeOf(value)
  return Number.isFinite(time) && time >= window.startMs && time <= window.endMs
}

function sourceState(
  id: PostmortemSourceId,
  label: string,
  count: number,
  error: string | undefined
): PostmortemSourceState {
  if (error) {
    return {
      id,
      status: 'failed',
      count: 0,
      detail: `${label}读取失败，无法判断是否存在相关内容`,
      error: clip(error)
    }
  }
  return {
    id,
    status: count > 0 ? 'ok' : 'empty',
    count,
    detail: count > 0 ? `${label} ${count} 条` : `窗口内没有${label}`
  }
}

export function normalizePostmortemGenerateInput(
  input: PostmortemGenerateInput | undefined
): NormalizedPostmortemGenerateInput {
  const eventId = typeof input?.eventId === 'string' ? input.eventId.trim() : ''
  if (!eventId) throw new Error('事件 ID 不能为空')
  if (eventId.length > 128) throw new Error('事件 ID 过长')
  return {
    eventId,
    lookbackHours: clampInt(
      input?.lookbackHours,
      POSTMORTEM_LOOKBACK_DEFAULT_HOURS,
      POSTMORTEM_LOOKBACK_MIN_HOURS,
      POSTMORTEM_LOOKBACK_MAX_HOURS
    )
  }
}

export function normalizePostmortemQuery(
  input: PostmortemQueryInput | undefined
): NormalizedPostmortemQuery {
  const eventId = typeof input?.eventId === 'string' ? input.eventId.trim() : ''
  const status =
    input?.status === 'draft' || input?.status === 'approved' || input?.status === 'rejected'
      ? input.status
      : null
  return {
    eventId: eventId || null,
    status,
    limit: clampInt(input?.limit, 50, 1, POSTMORTEM_MAX_DRAFTS)
  }
}

export function normalizePostmortemKnowledgeQuery(
  input: PostmortemKnowledgeQueryInput | undefined
): NormalizedPostmortemKnowledgeQuery {
  const eventId = typeof input?.eventId === 'string' ? input.eventId.trim() : ''
  const status =
    input?.status === 'active' || input?.status === 'superseded' ? input.status : null
  return {
    eventId: eventId || null,
    status,
    limit: clampInt(input?.limit, 100, 1, POSTMORTEM_MAX_KNOWLEDGE)
  }
}

/** 窗口截止到事件最后更新时间；时间不可解析时退化为事件建立时间。 */
export function computePostmortemWindow(
  event: Pick<FaultEventDetail, 'createdAt' | 'updatedAt'>,
  lookbackHours: number
): PostmortemWindow {
  const created = timeOf(event.createdAt)
  const base = Number.isFinite(created) ? created : Date.now()
  const updated = timeOf(event.updatedAt)
  const endMs = Number.isFinite(updated) && updated >= base ? updated : base
  const startMs = base - lookbackHours * HOUR_MS
  return {
    startMs,
    endMs,
    start: new Date(startMs).toISOString(),
    end: new Date(endMs).toISOString()
  }
}

export function defaultPostmortemConditions(
  event: Pick<FaultEventDetail, 'env' | 'connectionName' | 'targetContainerName' | 'project'>
): string[] {
  return [
    `环境=${ENV_LABEL[event.env] ?? event.env}`,
    `连接=${event.connectionName}`,
    `容器=${event.targetContainerName}`,
    ...(event.project ? [`项目=${event.project}`] : [])
  ]
}

interface StatementSink {
  facts: PostmortemStatement[]
  assumptions: PostmortemStatement[]
  gaps: PostmortemStatement[]
  truncated: boolean
}

function addStatement(
  sink: StatementSink,
  kind: PostmortemStatement['kind'],
  statement: Omit<PostmortemStatement, 'kind'>
): void {
  const bucket =
    kind === 'fact' ? sink.facts : kind === 'assumption' ? sink.assumptions : sink.gaps
  if (bucket.some((item) => item.id === statement.id)) return
  if (bucket.length >= POSTMORTEM_MAX_STATEMENTS) {
    sink.truncated = true
    return
  }
  bucket.push({ ...statement, kind })
}

export function verificationPassed(event: FaultEventDetail): boolean {
  return event.status === 'recovered' && event.verification?.result === 'recovered' &&
    Number.isSafeInteger(event.verification.attempts) && event.verification.attempts > 0
}

function verifyStatusText(event: FaultEventDetail): string {
  const verification = event.verification
  if (verification.result === 'recovered') return verificationPassed(event) ? '已恢复' : '待核实'
  if (verification.result === 'not-recovered') return '未恢复'
  if (verification.result === 'uncertain') return '结果不确定'
  if (verification.result === 'stopped') return '已停止'
  return '未完成'
}

function collectEventStatements(
  event: FaultEventDetail,
  sink: StatementSink,
  eventRef: PostmortemEvidenceRef,
  evidenceRefsById: Map<string, PostmortemEvidenceRef>
): void {
  const evidenceOf = (ids: string[]): PostmortemEvidenceRef[] =>
    uniqueRefs(ids.map((id) => evidenceRefsById.get(id)).filter(Boolean) as PostmortemEvidenceRef[])

  addStatement(sink, 'fact', {
    id: 'event-created',
    title: '事件建立',
    detail: `${FAULT_SOURCE_LABEL[event.source] ?? event.source}触发，目标容器「${event.targetContainerName}」${
      event.project ? `（项目 ${event.project}）` : ''
    }；事件状态为${EVENT_STATUS_LABEL[event.status]}。`,
    evidence: [eventRef]
  })

  if (event.conclusion.trim()) {
    addStatement(sink, 'fact', {
      id: 'event-conclusion',
      title: '诊断结论',
      detail: clip(event.conclusion),
      evidence: [eventRef]
    })
  }

  for (const finding of event.findings) {
    const refs = evidenceOf(finding.evidenceIds)
    const evidence = refs.length > 0 ? refs : [eventRef]
    if (finding.kind === 'confirmed') {
      addStatement(sink, 'fact', {
        id: `finding-${finding.id}`,
        title: `已确认：${clip(finding.title, 80)}`,
        detail: clip(finding.detail),
        evidence
      })
    } else if (finding.kind === 'suspected') {
      addStatement(sink, 'assumption', {
        id: `finding-${finding.id}`,
        title: `推测：${clip(finding.title, 80)}`,
        detail: `${clip(finding.detail)}；该判断尚未验证，需要补充证据或实验确认。`,
        evidence
      })
    } else {
      addStatement(sink, 'gap', {
        id: `finding-${finding.id}`,
        title: `待验证：${clip(finding.title, 80)}`,
        detail: `${clip(finding.detail)}；当前缺少可用于判定的证据。`,
        evidence
      })
    }
  }

  const okEvidence = event.evidence.filter((item) => item.status === 'ok')
  if (okEvidence.length > 0) {
    addStatement(sink, 'fact', {
      id: 'evidence-collected',
      title: '证据采集',
      detail: `已采集 ${okEvidence.length} 项证据：${clip(
        okEvidence.map((item) => item.title).join('、'),
        160
      )}。`,
      evidence: uniqueRefs(okEvidence.map((item) => evidenceRefsById.get(item.id) as PostmortemEvidenceRef))
    })
  } else if (event.evidence.length === 0) {
    addStatement(sink, 'gap', {
      id: 'evidence-missing',
      title: '缺少证据',
      detail: '事件没有任何证据记录，无法区分事实与推断，结论不可用于知识沉淀。',
      evidence: [eventRef]
    })
  }

  for (const item of event.evidence) {
    if (item.status !== 'failed' && item.status !== 'denied') continue
    addStatement(sink, 'gap', {
      id: `evidence-${item.id}`,
      title: `证据缺口：${clip(item.title, 80)}`,
      detail: `${item.status === 'denied' ? '权限不足' : '采集失败'}${
        item.error ? `：${item.error}` : ''
      }；不能据此判断服务正常。`,
      evidence: uniqueRefs([
        evidenceRefsById.get(item.id) as PostmortemEvidenceRef,
        eventRef
      ])
    })
  }

  if (event.plan) {
    addStatement(sink, 'fact', {
      id: 'recovery-action',
      title: '恢复动作',
      detail: `对容器「${event.plan.containerName}」执行 ${event.plan.action}（第 ${event.plan.attempt} 次尝试，${
        event.plan.policyId ? '由策略触发' : '由人工确认'
      }）。`,
      evidence: [
        evidenceRef('timeline', 'recover', '恢复步骤', null),
        eventRef
      ]
    })
  }

  if (verificationPassed(event)) {
    addStatement(sink, 'fact', {
      id: 'verification-passed',
      title: '恢复验证通过',
      detail: `验证结果为已恢复：${clip(event.verification.detail || '观察窗口内探测通过')}（探测 ${
        event.verification.attempts
      } 次）。`,
      evidence: [
        evidenceRef('timeline', 'verify', '验证步骤', event.verification.lastProbeAt),
        eventRef
      ]
    })
  } else if (event.verification.result !== null) {
    addStatement(sink, 'gap', {
      id: 'verification-failed',
      title: event.verification.result === 'recovered' ? '恢复验证待核实' : '恢复验证未通过',
      detail: `验证结果为${verifyStatusText(event)}：${clip(
        event.verification.detail || '未达到恢复判定条件'
      )}（探测 ${event.verification.attempts} 次），需要人工接管或补充验证。`,
      evidence: [
        evidenceRef('timeline', 'verify', '验证步骤', event.verification.lastProbeAt),
        eventRef
      ]
    })
  } else if (
    isTerminalFaultStatus(event.status) &&
    event.verification.attempts === 0
  ) {
    addStatement(sink, 'gap', {
      id: 'verification-missing',
      title: '未执行恢复验证',
      detail: '事件已结束但没有验证记录，无法确认服务是否实际恢复。',
      evidence: [eventRef]
    })
  }

  if (event.autoRecovered) {
    addStatement(sink, 'fact', {
      id: 'auto-recovered',
      title: '自动恢复',
      detail: '本次恢复由故障策略自动执行，审计记录中保留了策略与执行信息。',
      evidence: [eventRef]
    })
  }

  if (event.handover?.trim()) {
    addStatement(sink, 'gap', {
      id: 'handover',
      title: '转人工事项',
      detail: clip(event.handover),
      evidence: [eventRef]
    })
  }

  if (
    event.status === 'failed' ||
    event.status === 'stopped' ||
    event.status === 'interrupted'
  ) {
    addStatement(sink, 'gap', {
      id: 'event-unclosed',
      title: '事件未闭环',
      detail: `事件以「${EVENT_STATUS_LABEL[event.status]}」结束，需要明确后续处置负责人和验证方式。`,
      evidence: [eventRef]
    })
  }

  for (const step of event.timeline) {
    if (step.status !== 'failed') continue
    addStatement(sink, 'gap', {
      id: `timeline-${step.id}`,
      title: `步骤失败：${clip(step.label, 80)}`,
      detail: clip(step.detail || '步骤执行失败，未记录详细原因'),
      evidence: [
        evidenceRef('timeline', step.id, step.label, step.startedAt ?? step.finishedAt ?? null),
        eventRef
      ]
    })
  }
}

function collectReleaseStatements(
  releases: ReleaseRecord[],
  error: string | undefined,
  sink: StatementSink
): void {
  if (error) {
    addStatement(sink, 'gap', {
      id: 'source-release',
      title: '变更关联不完整',
      detail: `发布记录读取失败：${clip(error)}；无法判断事件前后是否存在发布变更。`,
      evidence: []
    })
    return
  }

  if (releases.length === 0) {
    addStatement(sink, 'fact', {
      id: 'release-none',
      title: '近期变更',
      detail: '窗口内没有同连接的发布记录。',
      evidence: []
    })
    return
  }

  const failed = releases.filter((item) => item.status === 'failed').length
  addStatement(sink, 'assumption', {
    id: 'release-related',
    title: '近期发布可能相关',
    detail: `窗口内有 ${releases.length} 次同连接发布${
      failed > 0 ? `（其中失败 ${failed} 次）` : ''
    }；发布与故障可能相关，但当前证据不足以证明因果关系。`,
    evidence: uniqueRefs(
      releases.map((item) =>
        evidenceRef(
          'release',
          item.id,
          `${item.applicationName} ${item.imageTag}（${item.status}）`,
          item.startedAt
        )
      )
    )
  })
}

function collectNotificationStatements(
  notifications: AlertNotification[],
  error: string | undefined,
  sink: StatementSink
): void {
  if (error) {
    addStatement(sink, 'gap', {
      id: 'source-notification',
      title: '告警关联不完整',
      detail: `告警通知读取失败：${clip(error)}；无法判断事件期间是否产生过告警。`,
      evidence: []
    })
    return
  }

  if (notifications.length === 0) return

  addStatement(sink, 'fact', {
    id: 'notification-count',
    title: '窗口内告警',
    detail: `同连接在窗口内产生 ${notifications.length} 条告警通知。`,
    evidence: uniqueRefs(
      notifications.map((item) =>
        evidenceRef(
          'notification',
          item.id,
          `${item.ruleName}（${item.severity}）`,
          item.createdAt
        )
      )
    )
  })
}

function collectScriptStatements(
  runs: ScriptRunSummary[],
  error: string | undefined,
  sink: StatementSink
): void {
  if (error) {
    addStatement(sink, 'gap', {
      id: 'source-script',
      title: '操作记录不完整',
      detail: `脚本运行记录读取失败：${clip(error)}；无法判断事件期间是否执行过脚本。`,
      evidence: []
    })
    return
  }

  if (runs.length === 0) return

  const failed = runs.filter(
    (item) => item.status === 'failed' || item.status === 'timedout' || item.status === 'cancelled'
  ).length
  addStatement(sink, 'fact', {
    id: 'script-count',
    title: '窗口内脚本执行',
    detail: `同连接在窗口内执行 ${runs.length} 次脚本，其中失败/超时/取消 ${failed} 次。`,
    evidence: uniqueRefs(
      runs.map((item) =>
        evidenceRef(
          'script-run',
          item.id,
          `${item.scriptName}（${item.status}）`,
          item.startedAt
        )
      )
    )
  })

  if (failed > 0) {
    addStatement(sink, 'gap', {
      id: 'script-failed',
      title: '存在失败的脚本执行',
      detail: `${failed} 次脚本执行未成功，需要确认是否与故障处理或恢复动作相关。`,
      evidence: uniqueRefs(
        runs
          .filter(
            (item) =>
              item.status === 'failed' || item.status === 'timedout' || item.status === 'cancelled'
          )
          .map((item) =>
            evidenceRef('script-run', item.id, `${item.scriptName}（${item.status}）`, item.startedAt)
          )
      )
    })
  }
}

function collectAuditStatements(
  audits: AiAuditRecord[],
  error: string | undefined,
  sink: StatementSink
): void {
  if (error) {
    addStatement(sink, 'gap', {
      id: 'source-audit',
      title: '操作审计不完整',
      detail: `操作审计读取失败：${clip(error)}；无法判断事件期间是否发生过 Agent 操作。`,
      evidence: []
    })
    return
  }

  if (audits.length === 0) return

  const failed = audits.filter((item) => item.status === 'error').length
  addStatement(sink, 'fact', {
    id: 'audit-count',
    title: '窗口内工具调用',
    detail: `同连接在窗口内记录 ${audits.length} 次工具调用，其中失败 ${failed} 次。`,
    evidence: uniqueRefs(
      audits.map((item) =>
        evidenceRef('audit', `${item.at}#${item.tool}`, `${item.tool}（${item.status}）`, item.at)
      )
    )
  })

  if (failed > 0) {
    addStatement(sink, 'gap', {
      id: 'audit-failed',
      title: '存在失败的工具调用',
      detail: `${failed} 次工具调用失败，需要结合审计时间线确认是否影响故障处置。`,
      evidence: uniqueRefs(
        audits
          .filter((item) => item.status === 'error')
          .map((item) =>
            evidenceRef('audit', `${item.at}#${item.tool}`, `${item.tool}（失败）`, item.at)
          )
      )
    })
  }
}

function faultTimelineEntries(event: FaultEventDetail): PostmortemTimelineEntry[] {
  return event.timeline.map((step) => ({
    id: `fault-${step.id}`,
    at: step.startedAt,
    source: 'fault',
    title: step.label,
    detail: clip(
      `${step.status === 'succeeded' ? '完成' : step.status === 'failed' ? '失败' : step.status === 'running' ? '进行中' : step.status === 'skipped' ? '跳过' : '未执行'}${
        step.detail ? ` · ${step.detail}` : ''
      }`
    ),
    evidence: [
      evidenceRef('timeline', step.id, step.label, step.startedAt ?? step.finishedAt ?? null)
    ]
  }))
}

function mergeTimeline(
  event: FaultEventDetail,
  releases: ReleaseRecord[],
  notifications: AlertNotification[],
  scriptRuns: ScriptRunSummary[],
  audits: AiAuditRecord[]
): { entries: PostmortemTimelineEntry[]; truncated: boolean } {
  const entries: PostmortemTimelineEntry[] = [
    ...faultTimelineEntries(event),
    ...releases.map((item) => ({
      id: `release-${item.id}`,
      at: item.startedAt,
      source: 'release' as const,
      title: `发布 ${clip(item.applicationName, 60)}`,
      detail: clip(
        `镜像 ${item.imageTag}，状态 ${item.status}${item.rollbackOf ? '（回滚发布）' : ''}`
      ),
      evidence: [
        evidenceRef(
          'release',
          item.id,
          `${item.applicationName} ${item.imageTag}（${item.status}）`,
          item.startedAt
        )
      ]
    })),
    ...notifications.map((item) => ({
      id: `notification-${item.id}`,
      at: item.createdAt,
      source: 'notification' as const,
      title: `告警 ${clip(item.ruleName, 60)}`,
      detail: clip(`级别 ${item.severity}，指标 ${item.metric} ${item.operator} ${item.threshold}`),
      evidence: [
        evidenceRef(
          'notification',
          item.id,
          `${item.ruleName}（${item.severity}）`,
          item.createdAt
        )
      ]
    })),
    ...scriptRuns.map((item) => ({
      id: `script-${item.id}`,
      at: item.startedAt,
      source: 'script-run' as const,
      title: `脚本 ${clip(item.scriptName, 60)}`,
      detail: clip(
        `状态 ${item.status}${item.exitCode !== null ? `，退出码 ${item.exitCode}` : ''}${
          item.origin === 'agent' ? '，由 Agent 发起' : ''
        }`
      ),
      evidence: [
        evidenceRef('script-run', item.id, `${item.scriptName}（${item.status}）`, item.startedAt)
      ]
    })),
    ...audits.map((item) => ({
      id: `audit-${item.at}-${item.tool}`,
      at: item.at,
      source: 'audit' as const,
      title: `工具 ${clip(item.tool, 60)}`,
      detail: clip(`结果 ${item.status}${item.error ? ` · ${item.error}` : ''}`),
      evidence: [
        evidenceRef('audit', `${item.at}#${item.tool}`, `${item.tool}（${item.status}）`, item.at)
      ]
    }))
  ]

  const sorted = entries
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => {
      const atA = timeOf(a.entry.at)
      const atB = timeOf(b.entry.at)
      if (Number.isFinite(atA) && Number.isFinite(atB) && atA !== atB) return atA - atB
      if (Number.isFinite(atA) && !Number.isFinite(atB)) return -1
      if (!Number.isFinite(atA) && Number.isFinite(atB)) return 1
      return a.index - b.index
    })
    .map((item) => item.entry)

  return {
    entries: sorted.slice(0, POSTMORTEM_MAX_TIMELINE),
    truncated: sorted.length > POSTMORTEM_MAX_TIMELINE
  }
}

interface FollowUpSignals {
  event: FaultEventDetail
  releases: ReleaseRecord[]
  assumptions: number
  gaps: number
  sourceErrors: Partial<Record<PostmortemSourceId, string>>
  evidenceRefsById: Map<string, PostmortemEvidenceRef>
  eventRef: PostmortemEvidenceRef
}

function buildFollowUps(input: FollowUpSignals): PostmortemFollowUp[] {
  const { event, releases, evidenceRefsById, eventRef } = input
  const conditions = defaultPostmortemConditions(event)
  const items: PostmortemFollowUp[] = []
  const seen = new Set<string>()

  const push = (
    id: string,
    kind: PostmortemFollowUp['kind'],
    title: string,
    detail: string,
    evidence: PostmortemEvidenceRef[]
  ): void => {
    if (seen.has(id) || items.length >= POSTMORTEM_MAX_FOLLOWUPS) return
    seen.add(id)
    items.push({
      id,
      kind,
      title,
      detail,
      requiresApproval: true,
      applicableConditions: conditions,
      evidence: uniqueRefs(evidence)
    })
  }

  const findingRefs = (findingId: string): PostmortemEvidenceRef[] => {
    const finding = event.findings.find((item) => item.id === findingId)
    if (!finding) return [eventRef]
    const refs = finding.evidenceIds
      .map((id) => evidenceRefsById.get(id))
      .filter(Boolean) as PostmortemEvidenceRef[]
    return refs.length > 0 ? refs : [eventRef]
  }

  if (!event.policyId) {
    push(
      'followup-policy',
      'automation',
      '配置健康观察策略',
      `为容器「${event.targetContainerName}」建立 healthcheck / HTTP 探针并启用故障健康观察，减少仅靠人工发现。`,
      [eventRef]
    )
  }

  if (event.findings.some((item) => item.id === 'missing-health-signal')) {
    push(
      'followup-healthcheck',
      'automation',
      '补充健康信号',
      '当前容器缺少 healthcheck 或 HTTP 探针，无法自动判断服务是否恢复；请补充健康信号后再验证。',
      findingRefs('missing-health-signal')
    )
  }

  if (input.gaps > 0 || Object.keys(input.sourceErrors).length > 0) {
    push(
      'followup-evidence',
      'verification',
      '补齐证据缺口',
      `本次复盘记录了 ${input.gaps} 条证据缺口；请补齐失败/权限不足的证据并确认采集账号权限，补齐前不要把推测当作事实。`,
      [eventRef]
    )
  }

  if (event.findings.some((item) => item.id === 'container-unstable')) {
    push(
      'followup-restart',
      'monitoring',
      '增加容器重启监控',
      '为容器重启次数与异常退出码增加告警，提前发现反复重启。',
      findingRefs('container-unstable')
    )
  }

  if (
    event.findings.some(
      (item) => item.id === 'disk-low' || item.id === 'disk-high-usage'
    )
  ) {
    push(
      'followup-disk',
      'monitoring',
      '增加磁盘容量预警',
      '按现有巡检阈值增加磁盘使用率与可用空间预警，避免容量问题再次演变为故障。',
      [...findingRefs('disk-low'), ...findingRefs('disk-high-usage')]
    )
  }

  if (event.findings.some((item) => item.id === 'memory-pressure')) {
    push(
      'followup-memory',
      'monitoring',
      '增加内存使用观察',
      '补充内存使用率趋势观察与阈值告警，确认是否存在泄漏或容量不足。',
      findingRefs('memory-pressure')
    )
  }

  if (releases.length > 0) {
    const failed = releases.filter((item) => item.status === 'failed').length
    push(
      'followup-release',
      'process',
      '在发布前检查中增加专项检查',
      `窗口内存在 ${releases.length} 次同连接发布${
        failed > 0 ? `（失败 ${failed} 次）` : ''
      }；请在发布前检查中补充该服务的健康检查、回滚验证与发布后观察。关联不等于因果，需人工确认。`,
      releases.map((item) =>
        evidenceRef(
          'release',
          item.id,
          `${item.applicationName} ${item.imageTag}（${item.status}）`,
          item.startedAt
        )
      )
    )
  }

  if (
    event.verification.result === 'not-recovered' ||
    event.verification.result === 'uncertain' ||
    event.verification.result === 'stopped' ||
    event.status === 'failed' ||
    event.status === 'stopped' ||
    event.status === 'interrupted'
  ) {
    push(
      'followup-verify',
      'verification',
      '补充恢复与业务验证',
      `当前事件状态为「${EVENT_STATUS_LABEL[event.status]}」，恢复验证为「${verifyStatusText(
        event
      )}」；请补充实际入口和核心链路验证，并记录证据。`,
      [eventRef]
    )
  }

  if (input.assumptions > 0) {
    push(
      'followup-assumption',
      'verification',
      '验证复盘中的假设',
      `复盘包含 ${input.assumptions} 条假设；请通过补充证据或实验逐条验证，确认后再更新知识库。`,
      [eventRef]
    )
  }

  if (!isTerminalFaultStatus(event.status)) {
    push(
      'followup-open',
      'process',
      '跟踪事件闭环',
      '事件尚未结束，本复盘为阶段性草稿；请指定负责人跟踪到恢复或明确接受风险。',
      [eventRef]
    )
  }

  push(
    'followup-runbook',
    'runbook',
    '人工确认后更新处理手册',
    '人工确认根因与有效处理步骤后，在自定义处理手册中新增或更新对应步骤；本复盘不会自动修改手册。',
    [eventRef]
  )

  return items
}

/**
 * 从本地只读记录生成复盘草稿内容。只保留摘要与证据引用，
 * 不复制日志正文、脚本输出、审计参数或通知正文。
 */
export function buildPostmortemDraft(input: PostmortemBuildInput): PostmortemDraftBody {
  const { event, lookbackHours } = input
  const window = computePostmortemWindow(event, lookbackHours)
  const sourceErrors = input.sourceErrors ?? {}

  const releases = input.releases
    .filter((item) => item.connectionId === event.connectionId && item.env === event.env && inWindow(item.startedAt, window))
    .map(item => ({
      ...item,
      applicationName: typeof item.applicationName === 'string' && item.applicationName.trim() ? item.applicationName : '应用名缺失',
      imageTag: typeof item.imageTag === 'string' && item.imageTag.trim() ? item.imageTag : '标签缺失'
    }))
    .sort((a, b) => timeOf(a.startedAt) - timeOf(b.startedAt))
  const notifications = input.notifications
    .filter(
      (item) => item.connectionId === event.connectionId && inWindow(item.createdAt, window)
    )
    .sort((a, b) => timeOf(a.createdAt) - timeOf(b.createdAt))
  const scriptRuns = input.scriptRuns
    .filter(
      (item) =>
        item.connectionId === event.connectionId && inWindow(item.startedAt ?? item.finishedAt, window)
    )
    .sort((a, b) => timeOf(a.startedAt) - timeOf(b.startedAt))
  const audits = input.audits
    .filter((item) => item.connectionId === event.connectionId && inWindow(item.at, window))
    .sort((a, b) => timeOf(a.at) - timeOf(b.at))

  const eventRef = evidenceRef(
    'fault-event',
    event.id,
    `故障事件 ${event.title}`,
    event.createdAt
  )
  const evidenceRefsById = new Map<string, PostmortemEvidenceRef>(
    event.evidence.map((item: FaultEvidenceItem) => [
      item.id,
      evidenceRef(
        'fault-evidence',
        item.id,
        item.title,
        item.collectedAt ?? null
      )
    ])
  )

  const sink: StatementSink = {
    facts: [],
    assumptions: [],
    gaps: [],
    truncated: false
  }

  collectEventStatements(event, sink, eventRef, evidenceRefsById)
  collectReleaseStatements(releases, sourceErrors.release, sink)
  collectNotificationStatements(notifications, sourceErrors.notification, sink)
  collectScriptStatements(scriptRuns, sourceErrors['script-run'], sink)
  collectAuditStatements(audits, sourceErrors.audit, sink)

  const timeline = mergeTimeline(event, releases, notifications, scriptRuns, audits)
  const followUps = buildFollowUps({
    event,
    releases,
    assumptions: sink.assumptions.length,
    gaps: sink.gaps.length,
    sourceErrors,
    evidenceRefsById,
    eventRef
  })

  const sources: PostmortemSourceState[] = [
    {
      id: 'fault',
      status: 'ok',
      count: 1,
      detail: `故障事件「${event.title}」`
    },
    sourceState('release', '发布记录', releases.length, sourceErrors.release),
    sourceState('notification', '告警通知', notifications.length, sourceErrors.notification),
    sourceState('script-run', '脚本运行', scriptRuns.length, sourceErrors['script-run']),
    sourceState('audit', '操作审计', audits.length, sourceErrors.audit)
  ]

  const failedSources = sources.filter((item) => item.status === 'failed').length
  const headlineParts = [
    `事件「${event.title}」复盘草稿：${sink.facts.length} 条事实、${sink.assumptions.length} 条假设、${sink.gaps.length} 条证据缺口，${followUps.length} 项后续检查建议。`
  ]
  if (!isTerminalFaultStatus(event.status)) {
    headlineParts.push('事件尚未结束，本复盘为阶段性草稿。')
  }
  if (failedSources > 0) {
    headlineParts.push(`${failedSources} 个来源读取失败，结论不完整。`)
  }

  const notes = [
    `窗口：${window.start} 至 ${window.end}（回看 ${lookbackHours} 小时）。`,
    '本复盘由本地记录自动汇总，只区分事实、假设与证据缺口；不自动写入知识库。',
    '未复制日志正文、脚本输出、审计参数或通知正文；证据只保留类型、ID、标签与时间。',
    '审核通过后才会生成知识条目；后续检查项均为建议，不会自动执行。'
  ]
  if (sink.truncated) {
    notes.push(`事实、假设或缺口超过 ${POSTMORTEM_MAX_STATEMENTS} 条，超出部分已截断。`)
  }
  if (timeline.truncated) {
    notes.push(`时间线超过 ${POSTMORTEM_MAX_TIMELINE} 条，超出部分已截断。`)
  }

  return {
    eventId: event.id,
    connectionId: event.connectionId,
    connectionName: event.connectionName,
    env: event.env,
    title: `复盘：${event.title}`,
    windowStart: window.start,
    windowEnd: window.end,
    eventStatus: event.status,
    eventSeverity: event.severity,
    sources,
    timeline: timeline.entries,
    facts: sink.facts,
    assumptions: sink.assumptions,
    gaps: sink.gaps,
    followUps,
    notes,
    headline: headlineParts.join(' ')
  }
}

export function toPostmortemSummary(draft: PostmortemDraft): PostmortemDraftSummary {
  return {
    id: draft.id,
    eventId: draft.eventId,
    connectionId: draft.connectionId,
    connectionName: draft.connectionName,
    env: draft.env,
    status: draft.status,
    title: draft.title,
    eventStatus: draft.eventStatus,
    factCount: draft.facts.length,
    assumptionCount: draft.assumptions.length,
    gapCount: draft.gaps.length,
    followUpCount: draft.followUps.length,
    createdAt: draft.createdAt,
    updatedAt: draft.updatedAt,
    reviewedAt: draft.review?.reviewedAt ?? null
  }
}

export function normalizePostmortemReviewInput(
  input: PostmortemReviewInput
): NormalizedPostmortemReviewInput {
  const draftId = typeof input?.draftId === 'string' ? input.draftId.trim() : ''
  if (!draftId) throw new Error('草稿 ID 不能为空')
  if (input?.decision !== 'approved' && input?.decision !== 'rejected') {
    throw new Error('审核结论无效')
  }

  const reviewer = typeof input.reviewer === 'string' ? input.reviewer.trim() : ''
  if (!reviewer) throw new Error('请填写审核人')
  if (reviewer.length > 40) throw new Error('审核人不能超过 40 个字符')

  const comment = typeof input.comment === 'string' ? input.comment.trim() : ''
  if (comment.length > 500) throw new Error('审核备注不能超过 500 个字符')
  if (input.decision === 'rejected' && !comment) {
    throw new Error('驳回时必须填写原因')
  }

  let applicableConditions: string[] = []
  if (input.decision === 'approved') {
    const raw = Array.isArray(input.applicableConditions) ? input.applicableConditions : []
    const seen = new Set<string>()
    for (const item of raw) {
      if (typeof item !== 'string') throw new Error('适用条件必须是文本')
      const value = item.trim()
      if (!value) continue
      if (value.length > 120) throw new Error('单条适用条件不能超过 120 个字符')
      if (seen.has(value)) continue
      seen.add(value)
      applicableConditions.push(value)
    }
    if (applicableConditions.length === 0) throw new Error('审核通过时至少填写 1 条适用条件')
    if (applicableConditions.length > 10) throw new Error('适用条件不能超过 10 条')
  }

  return {
    draftId,
    decision: input.decision,
    reviewer,
    comment,
    applicableConditions
  }
}

function unionEvidenceRefs(draft: PostmortemDraft): PostmortemEvidenceRef[] {
  return uniqueRefs(
    [...draft.facts, ...draft.assumptions, ...draft.gaps].flatMap((item) => item.evidence),
    POSTMORTEM_MAX_ENTRY_REFS
  )
}

/** 审核是唯一的知识入库入口；版本按事件单调递增，旧 active 条目转为 superseded。 */
export function applyPostmortemReview(input: {
  draft: PostmortemDraft
  entries: PostmortemKnowledgeEntry[]
  review: NormalizedPostmortemReviewInput
  now: string
  entryId: string
}): PostmortemReviewOutcome {
  const { draft, entries, review, now, entryId } = input
  if (draft.status !== 'draft') {
    throw new Error('该复盘已审核，不能重复审核')
  }

  if (review.decision === 'rejected') {
    return {
      draft: {
        ...draft,
        status: 'rejected',
        updatedAt: now,
        review: {
          reviewer: review.reviewer,
          decision: 'rejected',
          comment: review.comment,
          reviewedAt: now,
          entryId: null
        }
      },
      entry: null,
      superseded: []
    }
  }

  const version =
    entries
      .filter((item) => item.eventId === draft.eventId)
      .reduce((max, item) => Math.max(max, item.version), 0) + 1
  const superseded = entries
    .filter((item) => item.eventId === draft.eventId && item.status === 'active')
    .map((item) => ({ ...item, status: 'superseded' as const, updatedAt: now }))

  const entry: PostmortemKnowledgeEntry = {
    id: entryId,
    draftId: draft.id,
    eventId: draft.eventId,
    connectionId: draft.connectionId,
    connectionName: draft.connectionName,
    env: draft.env,
    title: draft.title,
    version,
    status: 'active',
    applicableConditions: [...review.applicableConditions],
    facts: draft.facts.map((item) => clip(`${item.title}：${item.detail}`, 300)),
    followUps: draft.followUps.map((item) => clip(`${item.title}（${item.kind}）`, 160)),
    evidenceRefs: unionEvidenceRefs(draft),
    reviewer: review.reviewer,
    reviewComment: review.comment,
    createdAt: now,
    updatedAt: now
  }

  return {
    draft: {
      ...draft,
      status: 'approved',
      updatedAt: now,
      review: {
        reviewer: review.reviewer,
        decision: 'approved',
        comment: review.comment,
        reviewedAt: now,
        entryId: entry.id
      }
    },
    entry,
    superseded
  }
}

export function postmortemErrorMessage(error: unknown): string {
  return errorMessage(error)
}
