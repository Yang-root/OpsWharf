import { randomUUID } from 'node:crypto'
import type {
  AiApprovalRisk,
  AiGovernancePolicy,
  ApprovalOperationCategory,
  ChangeReversibility,
  Environment,
  SessionApprovalGrantView
} from '../../shared/api'
import {
  APPROVAL_CATEGORY_LABELS,
  APPROVAL_RISK_RANK,
  isHighOrCriticalRisk
} from '../../shared/contracts/approval'
import { findDeniedWriteTools } from './governance.model'
import { writeToolsInCategory } from './risk-policy'

export const SESSION_GRANT_MAX_HITS = 10
export const SESSION_GRANT_MAX_TTL_MS = 15 * 60 * 1000
const MAX_ACTIVE_GRANTS = 32

export interface SessionApprovalGrant {
  grantId: string
  sessionId: string
  taskId: string
  connectionId: string
  connectionName: string
  env: Exclude<Environment, 'prod'>
  fullTargetRevision: string
  category: ApprovalOperationCategory
  maxRisk: 'low' | 'medium'
  scopeFingerprint: string
  taskPlanHash: string
  createdAt: number
  expiresAt: number
  hitCount: number
  maxHits: number
}

export interface CreateSessionGrantInput {
  sessionId: string
  taskId: string
  connectionId: string
  connectionName: string
  env?: Environment
  fullTargetRevision?: string
  category: ApprovalOperationCategory
  finalRisk: AiApprovalRisk
  reversibility: ChangeReversibility
  requiresProdConfirm: boolean
  toolHighRisk?: boolean
  hardBlocked?: boolean
  scopeFingerprint: string
  taskPlanHash: string
  remainingTaskMs?: number
  now?: number
}

export interface MatchSessionGrantQuery {
  sessionId: string
  taskId: string
  connectionId?: string
  env?: Environment
  fullTargetRevision?: string
  category: ApprovalOperationCategory
  toolName: string
  toolParams?: Record<string, unknown>
  finalRisk: AiApprovalRisk
  reversibility: ChangeReversibility
  requiresProdConfirm: boolean
  toolHighRisk?: boolean
  hardBlocked?: boolean
  scopeFingerprint: string
  taskPlanHash: string
  policy?: AiGovernancePolicy
  now?: number
}

export interface RevokedGrantInfo {
  grant: SessionApprovalGrant
  reason: string
}

export interface MatchSessionGrantResult {
  matched: boolean
  grant?: SessionApprovalGrant
  /** 命中后达到 maxHits 上限自动失效 */
  exhausted?: boolean
  revokedExpired?: RevokedGrantInfo[]
}

function toView(grant: SessionApprovalGrant): SessionApprovalGrantView {
  return {
    grantId: grant.grantId,
    sessionId: grant.sessionId,
    taskId: grant.taskId,
    connectionId: grant.connectionId,
    connectionName: grant.connectionName,
    env: grant.env,
    fullTargetRevision: grant.fullTargetRevision,
    category: grant.category,
    categoryLabel: APPROVAL_CATEGORY_LABELS[grant.category],
    maxRisk: grant.maxRisk,
    taskPlanHash: grant.taskPlanHash,
    createdAt: grant.createdAt,
    expiresAt: grant.expiresAt,
    hitCount: grant.hitCount,
    maxHits: grant.maxHits
  }
}

/**
 * 纯内存「本次对话允许」任务级授权管理器（M144-2 / Q2）。
 * 严禁持久化落盘；强绑定 7 元组（sessionId + taskId + connectionId + fullTargetRevision +
 * category + scopeFingerprint + taskPlanHash），仅限非生产低/中风险且非不可逆，maxHits=10。
 */
export class SessionApprovalStore {
  private readonly grants = new Map<string, SessionApprovalGrant>()

  canCreate(input: CreateSessionGrantInput): boolean {
    if (input.hardBlocked || input.requiresProdConfirm || input.toolHighRisk) return false
    if (isHighOrCriticalRisk(input.finalRisk)) return false
    if (input.env !== 'local' && input.env !== 'test') return false
    if (input.reversibility === 'irreversible') return false
    if (
      !input.sessionId.trim() ||
      !input.taskId.trim() ||
      !input.connectionId.trim() ||
      !input.fullTargetRevision?.trim() ||
      !input.scopeFingerprint.trim() ||
      !input.taskPlanHash.trim()
    ) {
      return false
    }
    return true
  }

  create(input: CreateSessionGrantInput): SessionApprovalGrant {
    if (!this.canCreate(input)) {
      throw new Error('当前操作不符合「本次对话允许」安全红线（仅限当前任务内非生产低/中风险可逆操作）')
    }
    const now = input.now ?? Date.now()
    this.pruneExpired(now)

    const ttlMs =
      typeof input.remainingTaskMs === 'number' && Number.isFinite(input.remainingTaskMs)
        ? Math.max(1_000, Math.min(SESSION_GRANT_MAX_TTL_MS, input.remainingTaskMs))
        : SESSION_GRANT_MAX_TTL_MS

    // 同 7 元组若已有旧授权则更新而非无限堆叠
    for (const [id, existing] of this.grants.entries()) {
      if (
        existing.sessionId === input.sessionId &&
        existing.taskId === input.taskId &&
        existing.connectionId === input.connectionId &&
        existing.fullTargetRevision === input.fullTargetRevision &&
        existing.category === input.category &&
        existing.scopeFingerprint === input.scopeFingerprint &&
        existing.taskPlanHash === input.taskPlanHash
      ) {
        this.grants.delete(id)
      }
    }

    if (this.grants.size >= MAX_ACTIVE_GRANTS) {
      const oldestKey = this.grants.keys().next().value
      if (oldestKey) this.grants.delete(oldestKey)
    }

    const grant: SessionApprovalGrant = {
      grantId: randomUUID(),
      sessionId: input.sessionId,
      taskId: input.taskId,
      connectionId: input.connectionId,
      connectionName: input.connectionName || input.connectionId,
      env: input.env as Exclude<Environment, 'prod'>,
      fullTargetRevision: input.fullTargetRevision!,
      category: input.category,
      maxRisk: input.finalRisk as 'low' | 'medium',
      scopeFingerprint: input.scopeFingerprint,
      taskPlanHash: input.taskPlanHash,
      createdAt: now,
      expiresAt: now + ttlMs,
      hitCount: 0,
      maxHits: SESSION_GRANT_MAX_HITS
    }
    this.grants.set(grant.grantId, grant)
    return { ...grant }
  }

  /**
   * 尝试匹配并消耗一次授权（每次命中前调用方须已完成 RiskPolicyEngine 与实时完整修订校验）。
   * 额外兜底复查环境、风险、不可逆、策略禁用（resolveEffectiveDeniedTools）、7 元组与 maxHits。
   */
  matchAndConsume(query: MatchSessionGrantQuery): MatchSessionGrantResult {
    const now = query.now ?? Date.now()
    const revokedExpired = this.pruneExpired(now)

    if (
      query.hardBlocked ||
      query.requiresProdConfirm ||
      query.toolHighRisk ||
      isHighOrCriticalRisk(query.finalRisk) ||
      (query.env !== 'local' && query.env !== 'test') ||
      query.reversibility === 'irreversible' ||
      !query.connectionId ||
      !query.fullTargetRevision
    ) {
      return { matched: false, revokedExpired }
    }

    if (query.policy && findDeniedWriteTools(query.policy, query.toolName, query.toolParams).length > 0) {
      return { matched: false, revokedExpired }
    }

    for (const grant of this.grants.values()) {
      if (
        grant.sessionId === query.sessionId &&
        grant.taskId === query.taskId &&
        grant.connectionId === query.connectionId &&
        grant.fullTargetRevision === query.fullTargetRevision &&
        grant.category === query.category &&
        grant.scopeFingerprint === query.scopeFingerprint &&
        grant.taskPlanHash === query.taskPlanHash &&
        APPROVAL_RISK_RANK[query.finalRisk] <= APPROVAL_RISK_RANK[grant.maxRisk] &&
        grant.hitCount < grant.maxHits &&
        now < grant.expiresAt
      ) {
        grant.hitCount += 1
        const snapshot = { ...grant }
        const exhausted = grant.hitCount >= grant.maxHits
        if (exhausted) {
          this.grants.delete(grant.grantId)
        }
        return { matched: true, grant: snapshot, exhausted, revokedExpired }
      }
    }

    return { matched: false, revokedExpired }
  }

  listForSession(sessionId: string, now = Date.now()): SessionApprovalGrantView[] {
    this.pruneExpired(now)
    const views: SessionApprovalGrantView[] = []
    for (const grant of this.grants.values()) {
      if (grant.sessionId === sessionId) views.push(toView(grant))
    }
    return views.sort((a, b) => b.createdAt - a.createdAt)
  }

  pruneExpired(now = Date.now()): RevokedGrantInfo[] {
    const revoked: RevokedGrantInfo[] = []
    for (const [id, grant] of [...this.grants.entries()]) {
      if (now >= grant.expiresAt || grant.hitCount >= grant.maxHits) {
        this.grants.delete(id)
        revoked.push({
          grant,
          reason: grant.hitCount >= grant.maxHits ? 'max_hits_exhausted' : 'ttl_expired'
        })
      }
    }
    return revoked
  }

  revokeById(sessionId: string, grantId: string, reason = 'user_revoked'): RevokedGrantInfo[] {
    const grant = this.grants.get(grantId)
    if (!grant || grant.sessionId !== sessionId) return []
    this.grants.delete(grantId)
    return [{ grant, reason }]
  }

  revokeAllForSession(sessionId: string, reason = 'user_revoked_all'): RevokedGrantInfo[] {
    const revoked: RevokedGrantInfo[] = []
    for (const [id, grant] of [...this.grants.entries()]) {
      if (grant.sessionId === sessionId) {
        this.grants.delete(id)
        revoked.push({ grant, reason })
      }
    }
    return revoked
  }

  revokeByTask(taskId: string, reason = 'task_ended'): RevokedGrantInfo[] {
    const revoked: RevokedGrantInfo[] = []
    for (const [id, grant] of [...this.grants.entries()]) {
      if (grant.taskId === taskId) {
        this.grants.delete(id)
        revoked.push({ grant, reason })
      }
    }
    return revoked
  }

  revokeByPlanHashMismatch(
    taskId: string,
    currentTaskPlanHash: string,
    reason = 'plan_hash_changed'
  ): RevokedGrantInfo[] {
    const revoked: RevokedGrantInfo[] = []
    for (const [id, grant] of [...this.grants.entries()]) {
      if (grant.taskId === taskId && grant.taskPlanHash !== currentTaskPlanHash) {
        this.grants.delete(id)
        revoked.push({ grant, reason })
      }
    }
    return revoked
  }

  revokeByScopeMismatch(
    sessionId: string,
    currentScopeFingerprint: string,
    reason = 'scope_changed'
  ): RevokedGrantInfo[] {
    const revoked: RevokedGrantInfo[] = []
    for (const [id, grant] of [...this.grants.entries()]) {
      if (grant.sessionId === sessionId && grant.scopeFingerprint !== currentScopeFingerprint) {
        this.grants.delete(id)
        revoked.push({ grant, reason })
      }
    }
    return revoked
  }

  revokeByRevisionMismatch(
    connectionId: string,
    currentFullRevision: string,
    reason = 'connection_revision_changed'
  ): RevokedGrantInfo[] {
    const revoked: RevokedGrantInfo[] = []
    for (const [id, grant] of [...this.grants.entries()]) {
      if (grant.connectionId === connectionId && grant.fullTargetRevision !== currentFullRevision) {
        this.grants.delete(id)
        revoked.push({ grant, reason })
      }
    }
    return revoked
  }

  /**
   * 治理策略收紧时复用 resolveEffectiveDeniedTools（经 findDeniedWriteTools）联动失效受影响分类授权（R144-3）。
   */
  revokeByDeniedTools(policy: AiGovernancePolicy, reason = 'policy_tightened'): RevokedGrantInfo[] {
    const revoked: RevokedGrantInfo[] = []
    for (const [id, grant] of [...this.grants.entries()]) {
      const toolsInCat = writeToolsInCategory(grant.category)
      const affected = toolsInCat.some((tool) => findDeniedWriteTools(policy, tool).length > 0)
      if (affected) {
        this.grants.delete(id)
        revoked.push({ grant, reason })
      }
    }
    return revoked
  }

  clearAll(reason = 'engine_stopped'): RevokedGrantInfo[] {
    const revoked = [...this.grants.values()].map((grant) => ({ grant, reason }))
    this.grants.clear()
    return revoked
  }
}
