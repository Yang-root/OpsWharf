import { randomUUID } from 'node:crypto'
import type {
  AiAuditRecord,
  AlertNotification,
  FaultEventDetail,
  PostmortemDraft,
  PostmortemDraftSummary,
  PostmortemGenerateInput,
  PostmortemKnowledgeEntry,
  PostmortemKnowledgeQueryInput,
  PostmortemQueryInput,
  PostmortemReviewInput,
  PostmortemReviewResult,
  PostmortemSourceId,
  ReleaseRecord,
  ScriptRunSummary
} from '../../shared/api'
import { listAiAudit } from '../ai/audit-export'
import { assertInScope } from '../ai/scope'
import { readNotifications } from '../models/alert.repository'
import { getFaultEvent } from '../models/fault.repository'
import {
  commitPostmortemReview,
  getPostmortemDraft,
  listPostmortemDrafts,
  readPostmortemKnowledge,
  savePostmortemDraft,
  type PostmortemReviewCommit
} from '../models/postmortem.repository'
import { readReleaseRecords } from '../models/release.repository'
import { readScriptRuns } from '../models/script-run.repository'
import {
  applyPostmortemReview,
  buildPostmortemDraft,
  normalizePostmortemGenerateInput,
  normalizePostmortemKnowledgeQuery,
  normalizePostmortemQuery,
  normalizePostmortemReviewInput,
  postmortemErrorMessage,
  toPostmortemSummary
} from './postmortem.model'

const AUDIT_SCAN_LIMIT = 1000
const SCRIPT_RUN_SCAN_LIMIT = 500

export interface PostmortemDeps {
  getFaultEvent: (eventId: string) => Promise<FaultEventDetail | null>
  listReleases: () => Promise<ReleaseRecord[]>
  listNotifications: () => Promise<AlertNotification[]>
  listScriptRuns: (limit: number) => Promise<ScriptRunSummary[]>
  listAudits: (limit: number) => Promise<AiAuditRecord[]>
  saveDraft: (draft: PostmortemDraft) => Promise<void>
  listDrafts: () => Promise<PostmortemDraft[]>
  getDraft: (id: string) => Promise<PostmortemDraft | null>
  listKnowledge: () => Promise<PostmortemKnowledgeEntry[]>
  commitReview: (commit: PostmortemReviewCommit) => Promise<void>
  now: () => number
  randomId: () => string
}

const defaultDeps: PostmortemDeps = {
  getFaultEvent,
  listReleases: readReleaseRecords,
  listNotifications: readNotifications,
  listScriptRuns: (limit) => readScriptRuns(limit),
  listAudits: (limit) => listAiAudit({ limit }),
  saveDraft: savePostmortemDraft,
  listDrafts: listPostmortemDrafts,
  getDraft: getPostmortemDraft,
  listKnowledge: readPostmortemKnowledge,
  commitReview: commitPostmortemReview,
  now: () => Date.now(),
  randomId: () => randomUUID()
}

export interface PostmortemOptions {
  deps?: Partial<PostmortemDeps>
  /** Agent 作用域；null 表示不限制。在读取其他来源前校验事件连接。 */
  scope?: ReadonlySet<string> | null
}

/**
 * 生成复盘草稿但不落盘。故障事件是必需来源；其余来源只读本地记录，
 * 单一来源失败只记录该来源错误并形成证据缺口，不阻断整份草稿。
 */
export async function generatePostmortem(
  input: PostmortemGenerateInput,
  options: PostmortemOptions = {}
): Promise<PostmortemDraft> {
  const deps: PostmortemDeps = { ...defaultDeps, ...options.deps }
  const scope = options.scope ?? null
  const normalized = normalizePostmortemGenerateInput(input)

  const event = await deps.getFaultEvent(normalized.eventId)
  if (!event) throw new Error('故障事件不存在')
  assertInScope(scope, event.connectionId)

  const sourceErrors: Partial<Record<PostmortemSourceId, string>> = {}
  const collect = async <T>(id: PostmortemSourceId, read: () => Promise<T[]>): Promise<T[]> => {
    try {
      return await read()
    } catch (error) {
      sourceErrors[id] = postmortemErrorMessage(error)
      return []
    }
  }

  const [releases, notifications, scriptRuns, audits] = await Promise.all([
    collect('release', deps.listReleases),
    collect('notification', deps.listNotifications),
    collect('script-run', () => deps.listScriptRuns(SCRIPT_RUN_SCAN_LIMIT)),
    collect('audit', () => deps.listAudits(AUDIT_SCAN_LIMIT))
  ])

  const body = buildPostmortemDraft({
    event,
    lookbackHours: normalized.lookbackHours,
    releases,
    notifications,
    scriptRuns,
    audits,
    sourceErrors
  })
  const now = new Date(deps.now()).toISOString()
  return {
    id: deps.randomId(),
    status: 'draft',
    createdAt: now,
    updatedAt: now,
    review: null,
    ...body
  }
}

/**
 * 生成并持久化草稿。同一事件已有 draft 状态草稿时替换内容，
 * 保留草稿 ID 与建立时间；已审核草稿不受影响。
 */
export async function createPostmortemDraft(
  input: PostmortemGenerateInput,
  options: PostmortemOptions = {}
): Promise<PostmortemDraft> {
  const deps: PostmortemDeps = { ...defaultDeps, ...options.deps }
  const draft = await generatePostmortem(input, { ...options, deps })
  const existing = (await deps.listDrafts()).find(
    (item) => item.eventId === draft.eventId && item.status === 'draft'
  )
  const saved: PostmortemDraft = existing
    ? { ...draft, id: existing.id, createdAt: existing.createdAt }
    : draft
  await deps.saveDraft(saved)
  return saved
}

export async function listPostmortems(
  input: PostmortemQueryInput = {},
  options: PostmortemOptions = {}
): Promise<PostmortemDraftSummary[]> {
  const deps: PostmortemDeps = { ...defaultDeps, ...options.deps }
  const query = normalizePostmortemQuery(input)
  const drafts = await deps.listDrafts()
  return drafts
    .filter((item) => (query.eventId ? item.eventId === query.eventId : true))
    .filter((item) => (query.status ? item.status === query.status : true))
    .slice(0, query.limit)
    .map(toPostmortemSummary)
}

export async function getPostmortemDetail(
  draftId: string,
  options: PostmortemOptions = {}
): Promise<PostmortemDraft> {
  const deps: PostmortemDeps = { ...defaultDeps, ...options.deps }
  const id = typeof draftId === 'string' ? draftId.trim() : ''
  if (!id) throw new Error('草稿 ID 不能为空')
  const draft = await deps.getDraft(id)
  if (!draft) throw new Error('复盘草稿不存在')
  return draft
}

export async function reviewPostmortem(
  input: PostmortemReviewInput,
  options: PostmortemOptions = {}
): Promise<PostmortemReviewResult> {
  const deps: PostmortemDeps = { ...defaultDeps, ...options.deps }
  const review = normalizePostmortemReviewInput(input)
  const draft = await deps.getDraft(review.draftId)
  if (!draft) throw new Error('复盘草稿不存在')
  if (draft.status !== 'draft') throw new Error('该复盘已审核，不能重复审核')

  const entries = await deps.listKnowledge()
  const now = new Date(deps.now()).toISOString()
  const outcome = applyPostmortemReview({
    draft,
    entries,
    review,
    now,
    entryId: deps.randomId()
  })

  await deps.commitReview({
    draft: outcome.draft,
    entry: outcome.entry,
    supersededIds: outcome.superseded.map((item) => item.id),
    now
  })

  return { draft: outcome.draft, entry: outcome.entry }
}

export async function listPostmortemKnowledge(
  input: PostmortemKnowledgeQueryInput = {},
  options: PostmortemOptions = {}
): Promise<PostmortemKnowledgeEntry[]> {
  const deps: PostmortemDeps = { ...defaultDeps, ...options.deps }
  const query = normalizePostmortemKnowledgeQuery(input)
  const entries = await deps.listKnowledge()
  return entries
    .filter((item) => (query.eventId ? item.eventId === query.eventId : true))
    .filter((item) => (query.status ? item.status === query.status : true))
    .slice(0, query.limit)
}
