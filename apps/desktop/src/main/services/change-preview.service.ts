import { randomUUID } from 'node:crypto'
import type {
  AiGovernancePolicy,
  ChangeAffectedService,
  ChangeConflict,
  ChangeDiffItem,
  ChangeNoopReceipt,
  ChangePackageDelta,
  ChangePreview,
  ChangePreviewSummary,
  ChangeResourceType,
  Environment
} from '../../shared/api'
import { WRITE_TOOLS } from '../../shared/contracts/write-tools'
import { findDeniedWriteTools, resolveEffectiveDeniedTools } from '../ai/governance.model'
import { assertInScope } from '../ai/scope'
import { readConnections, type StoredConnection } from '../models/connection.repository'
import {
  baseTarget,
  classifyErrorToConflict,
  extractPreviewConnectionIds,
  fullConnectionRevision,
  redactParamsForHash,
  runToolAdapter,
  type AdapterOutput
} from './change-preview.adapters'
import {
  assertNoBlockingConflicts,
  assertPreviewParamsWhitelisted,
  buildConflict,
  computeChangePlanHash,
  DEFAULT_PREVIEW_TTL_MS,
  formatPreviewApprovalDetail,
  formatRevisionShort,
  isSha256Hex,
  MAX_PREVIEW_CACHE,
  NOOP_SHORT_CIRCUIT_TOOLS,
  PreApprovalBlockedError,
  sanitizeChangePreview,
  sha256Hex,
  toChangePreviewSummary
} from './change-preview.model'
import { getDeploymentLockStatus } from './deployment-lock'

/** 全部现网 40 个写工具名白名单（与 WRITE_TOOLS 严格同步）。 */
export const PREVIEWABLE_WRITE_TOOLS = WRITE_TOOLS.map((item) => item.name) as readonly string[]
const PREVIEWABLE_SET = new Set<string>(PREVIEWABLE_WRITE_TOOLS)

/** 需受主机变更锁保护的资源工具集合。 */
const HOST_LOCKED_TOOLS = new Set<string>([
  'ops_sftp_write', 'ops_file_apply', 'ops_file_restore', 'ops_host_change_apply',
  'ops_service_action', 'ops_ssh_run_script', 'ops_storage_cleanup',
  'ops_docker_action', 'ops_env_init_apply', 'ops_docker_deploy', 'ops_deploy_execute',
  'ops_deploy_rollback', 'ops_k8s_cluster_create', 'ops_k8s_cluster_import',
  'ops_k8s_workload_apply', 'ops_k8s_workload_rollback', 'ops_k8s_scale_deployment',
  'ops_k8s_update_image', 'ops_k8s_rollback_deployment', 'ops_project_release_execute',
  'ops_project_release_rollback', 'ops_lb_apply', 'ops_lb_adjust', 'ops_lb_rollback',
  'ops_llm_apply', 'ops_llm_stop', 'ops_llm_rollback', 'ops_llm_uninstall', 'ops_llm_register_provider'
])

export interface ClosurePlanPeekResult {
  planId: string
  planHash: string
  connectionId?: string
  connectionIds?: string[]
  env?: Environment
  connectionName?: string
  revision?: string
  expiresAt: number
  target?: string
  action?: string
  before?: unknown
  after?: unknown
  diff?: string
  backup?: boolean
  unchanged?: boolean
  impact?: string
  moduleAction?: string
  adminRequired?: boolean
  packageName?: string
  packageVersion?: string
  flushNeeded?: boolean
}

export interface PlanPeekerRegistry {
  peekMaintenancePlan?: (planId: string, planHash: string, tool: 'ops_file_apply' | 'ops_host_change_apply') => ClosurePlanPeekResult | null
  peekModulePlan?: (planId: string, planHash: string) => ClosurePlanPeekResult | null
}

export interface ChangePreviewContext {
  taskId?: string
  signal?: AbortSignal
  scope: ReadonlySet<string> | null
  scopeRevision: (connectionId: string) => string | undefined
  moduleAdmin: boolean
  policy?: AiGovernancePolicy
  peekers?: PlanPeekerRegistry
  /** P4：由 registry 注入的目标工具 inputSchema 白名单，供 ops_change_preview 校验未声明字段。 */
  toolSchemas?: ReadonlyMap<string, Record<string, unknown>>
}

/** 7 步冻结管线 Step 2（144 前置硬拒绝）预留扩展槽位；135 默认直通。 */
export type HardBlockHook = (
  tool: string,
  params: Record<string, unknown>,
  ctx: ChangePreviewContext
) => ChangeConflict | null

let hardBlockHook: HardBlockHook | null = null

export function setChangePreviewHardBlockHook(hook: HardBlockHook | null): void {
  hardBlockHook = hook
}

/** 执行 7 步冻结管线 Step 2（144 前置硬拒绝槽位）；命中时抛出 PreApprovalBlockedError('hard_blocked')。 */
export function runHardBlockHook(
  tool: string,
  params: Record<string, unknown>,
  ctx: ChangePreviewContext
): void {
  const conflict = hardBlockHook?.(tool, params, ctx) ?? null
  if (conflict) {
    throw new PreApprovalBlockedError('hard_blocked', conflict.message, { conflicts: [conflict] })
  }
}

export interface StoredChangePreview {
  preview: ChangePreview
  fullTargetRevision: string
  connectionIds: string[]
  taskId?: string
  signal?: AbortSignal
  canonicalParamsHash: string
  observedBaselineDigest: string
  expectedStateDigest: string
  domainPlanHash?: string
  includesRecovery?: boolean
  moduleAction?: string
  /** 建议 #2：保留定时清理句柄，确保清空/淘汰/消费时无残留定时器。 */
  timer?: ReturnType<typeof setTimeout>
  lookupKey?: string
}

const previewCache = new Map<string, StoredChangePreview>()
const lookupIndex = new Map<string, string>()

function deleteStoredPreview(previewId: string): void {
  const entry = previewCache.get(previewId)
  if (!entry) return
  if (entry.timer !== undefined) clearTimeout(entry.timer)
  previewCache.delete(previewId)
  if (entry.lookupKey && lookupIndex.get(entry.lookupKey) === previewId) {
    lookupIndex.delete(entry.lookupKey)
  }
}

export function clearChangePreviewCache(): void {
  for (const id of [...previewCache.keys()]) {
    deleteStoredPreview(id)
  }
  lookupIndex.clear()
}

export function cachedChangePreviewCount(): number {
  pruneCache()
  return previewCache.size
}

function pruneCache(now = Date.now()): void {
  for (const [id, entry] of [...previewCache.entries()]) {
    if (entry.preview.expiresAt <= now || entry.signal?.aborted) {
      deleteStoredPreview(id)
    }
  }
  for (const [key, id] of [...lookupIndex.entries()]) {
    if (!previewCache.has(id)) lookupIndex.delete(key)
  }
}

function makeLookupKey(taskId: string | undefined, tool: string, primaryConnectionId: string | undefined, canonicalParamsHash: string): string {
  return JSON.stringify([taskId ?? '', tool, primaryConnectionId ?? '', canonicalParamsHash])
}

async function resolveValidatedConnections(
  connectionIds: readonly string[],
  ctx: ChangePreviewContext
): Promise<{ connections: Map<string, StoredConnection>; conflicts: ChangeConflict[] }> {
  const conflicts: ChangeConflict[] = []
  const map = new Map<string, StoredConnection>()
  if (connectionIds.length === 0) return { connections: map, conflicts }

  for (const id of connectionIds) {
    assertInScope(ctx.scope, id)
  }
  const all = await readConnections()
  for (const id of connectionIds) {
    const expectedRev = ctx.scopeRevision(id)
    // P4：当存在任务作用域（scope !== null）但缺少该连接的本轮修订时，严格报 revision_mismatch
    if (ctx.scope !== null && !expectedRev) {
      conflicts.push(
        buildConflict(
          'revision_mismatch',
          `连接 ${id} 缺少本轮目标修订，请刷新任务范围`,
          '请在任务范围重新选择目标连接后再预演',
          { target: id }
        )
      )
      continue
    }
    const conn = all.find((c) => c.id === id)
    if (!conn) {
      conflicts.push(
        buildConflict('revision_mismatch', `连接 ${id} 不存在或已删除`, '请刷新连接列表并重新选择目标范围', {
          target: id
        })
      )
      continue
    }
    if (expectedRev !== undefined && conn.updatedAt !== expectedRev) {
      conflicts.push(
        buildConflict(
          'revision_mismatch',
          `连接「${conn.name}」配置已更新（修订不匹配）`,
          '请刷新任务范围重新选择目标连接后再预演',
          { target: conn.name }
        )
      )
    }
    map.set(id, conn)
  }
  return { connections: map, conflicts }
}

function checkHostLocks(tool: string, connectionIds: readonly string[], connections: Map<string, StoredConnection>): ChangeConflict[] {
  if (!HOST_LOCKED_TOOLS.has(tool) || connectionIds.length === 0) return []
  const conflicts: ChangeConflict[] = []
  for (const id of connectionIds) {
    const status = getDeploymentLockStatus(id)
    const label = connections.get(id)?.name ?? id
    if (status.locked) {
      conflicts.push(
        buildConflict(
          'lock_busy',
          `目标「${label}」当前正有其他变更执行中（主机变更锁占用）`,
          '请等待当前变更完成后重新预演',
          { target: label }
        )
      )
    } else if (status.activeCount >= status.maxConcurrent) {
      conflicts.push(
        buildConflict(
          'lock_busy',
          `同时进行变更的主机数量已达上限（${status.activeCount}/${status.maxConcurrent}）`,
          '请等待其他目标变更释放锁后重试',
          { target: label }
        )
      )
      break
    }
  }
  return conflicts
}

function buildPolicyDeniedConflicts(
  policy: AiGovernancePolicy | undefined,
  tool: string,
  params: Record<string, unknown>,
  extra?: { includesRecovery?: boolean; moduleAction?: string }
): ChangeConflict[] {
  const denied = findDeniedWriteTools(policy, tool, params, extra)
  if (denied.length === 0) return []
  const linked = denied.filter((name) => name !== tool)
  const reason =
    linked.length > 0
      ? `目标写工具 ${tool} 及其联动工具（${denied.join('、')}）已被本地治理策略禁用，仅可查看只读预演，禁止提交执行`
      : `目标写工具 ${tool} 已被本地治理策略禁用，仅可查看只读预演，禁止提交执行`
  return [
    buildConflict(
      'policy_denied',
      reason,
      '如需执行该变更，请先由用户在本地 AI 治理设置中解除对应写工具禁用',
      { target: denied.join(', ') }
    )
  ]
}

/**
 * 统一只读预演主入口（供 ops_change_preview 与写路径共用）。
 * 严禁修改目标状态、严禁消费既有 planId、严禁获取 deployment-lock。
 */
export async function previewChange(
  tool: string,
  params: Record<string, unknown>,
  ctx: ChangePreviewContext
): Promise<{ preview: ChangePreview; stored: StoredChangePreview; primaryConnectionId?: string }> {
  if (!PREVIEWABLE_SET.has(tool)) {
    throw new Error(`不支持的预演目标写工具：${tool}`)
  }
  if (!params || typeof params !== 'object' || Array.isArray(params)) {
    throw new Error('预演参数 params 必须是 JSON 对象')
  }
  if (ctx.signal?.aborted) {
    throw new Error('任务已取消，停止预演')
  }

  // P4：按目标工具 inputSchema.properties 白名单校验 params，显式拒绝 revision 与明文凭据键
  assertPreviewParamsWhitelisted(tool, params, ctx.toolSchemas)

  // M135-3：按目标工具白名单提取全部关联连接并强制校验 scope + scopeRevision
  const connectionIds = await extractPreviewConnectionIds(tool, params, ctx.peekers)
  const { connections, conflicts: connConflicts } = await resolveValidatedConnections(connectionIds, ctx)
  const primaryConnectionId = connectionIds[0]
  const lockConflicts = checkHostLocks(tool, connectionIds, connections)
  const evidenceRef = `preview:${randomUUID()}`
  const canonicalParams = redactParamsForHash(params)
  const canonicalParamsHash = sha256Hex(canonicalParams)

  let adapterOut: AdapterOutput
  const extraConflicts: ChangeConflict[] = [...connConflicts, ...lockConflicts]

  // 7 步管线 Step 2 槽位（144 前置硬拒绝）：预演中同样体现为 blocking 冲突且零远端探查
  const hardConflict = hardBlockHook?.(tool, params, ctx) ?? null
  if (hardConflict) extraConflicts.push(hardConflict)

  if (hardConflict || connConflicts.length > 0 || (lockConflicts.length > 0 && tool.startsWith('ops_k8s_'))) {
    const conn = primaryConnectionId ? connections.get(primaryConnectionId) : undefined
    const lockSkipped = !hardConflict && connConflicts.length === 0 && lockConflicts.length > 0
    adapterOut = {
      source: 'dry_run_135',
      operationKind: 'execute',
      target: baseTarget(lockSkipped ? 'k8s_workload' : 'module_config', conn, { resourceId: tool }),
      fullTargetRevision: conn ? fullConnectionRevision(conn) : '',
      intentSummary: hardConflict
        ? `预演 ${tool}（已触发高危硬拒绝规则，零远端探查）`
        : lockSkipped
          ? `预演 ${tool}（目标主机变更锁被占用，已跳过远端 K8s 探查）`
          : `预演 ${tool}（目标连接修订已变化或不可用）`,
      changes: [],
      diffs: [],
      packageChanges: [],
      affectedServices: [],
      idempotency: {
        checked: false,
        alreadySatisfied: false,
        confidence: 'not_applicable',
        reason: hardConflict
          ? '命中灾难性/越权硬拒绝规则，已零执行阻断'
          : lockSkipped
            ? '目标主机正有其他变更执行中，已跳过远端 K8s 探查'
            : '目标连接修订不匹配，已终止深入探查'
      },
      conflicts: [],
      verification: { mode: 'manual', checks: [] },
      rollback: {
        supported: false,
        automatic: false,
        backupWillBeCreated: false,
        summary: hardConflict
          ? '该操作已被硬拒绝，禁止审批或执行'
          : lockSkipped
            ? '请等待当前变更释放锁后重新预演'
            : '请先刷新任务范围'
      },
      warnings: [],
      observedBaselineDigest: sha256Hex([
        hardConflict ? 'hard_blocked' : lockSkipped ? 'lock_busy' : 'revision_mismatch',
        primaryConnectionId
      ]),
      expectedStateDigest: canonicalParamsHash
    }
  } else {
    try {
      adapterOut = await runToolAdapter(tool, params, connections, connectionIds, ctx, evidenceRef)
    } catch (cause) {
      const conn = primaryConnectionId ? connections.get(primaryConnectionId) : undefined
      adapterOut = {
        source: 'dry_run_135',
        operationKind: 'execute',
        target: baseTarget('module_config', conn, { resourceId: tool }),
        fullTargetRevision: conn ? fullConnectionRevision(conn) : '',
        intentSummary: `预演 ${tool} 未通过前置检查`,
        changes: [],
        diffs: [],
        packageChanges: [],
        affectedServices: [],
        idempotency: { checked: false, alreadySatisfied: false, confidence: 'not_applicable', reason: '前置探查失败，禁止判定免变更' },
        conflicts: [classifyErrorToConflict(tool, cause, conn?.name ?? primaryConnectionId)],
        verification: { mode: 'manual', checks: [] },
        rollback: { supported: false, automatic: false, backupWillBeCreated: false, summary: '前置检查未通过，未进入执行' },
        warnings: [],
        observedBaselineDigest: sha256Hex(['error', tool]),
        expectedStateDigest: canonicalParamsHash
      }
    }
  }

  // Q4 + M135-6：全量 114 联动禁用检查（允许只读预演，强制返回 conflict + policy_denied）
  const policyConflicts = buildPolicyDeniedConflicts(ctx.policy, tool, params, {
    includesRecovery: adapterOut.includesRecovery,
    moduleAction: adapterOut.moduleAction
  })
  const allConflicts = [...policyConflicts, ...extraConflicts, ...adapterOut.conflicts]
  const hasBlockingConflict = allConflicts.some((c) => c.severity === 'blocking')
  const isNoop =
    !hasBlockingConflict &&
    NOOP_SHORT_CIRCUIT_TOOLS.has(tool) &&
    adapterOut.idempotency.alreadySatisfied === true &&
    adapterOut.idempotency.confidence === 'exact' &&
    Boolean(adapterOut.idempotency.evidenceRef)

  const status: ChangePreview['status'] = hasBlockingConflict ? 'conflict' : isNoop ? 'noop' : 'ready'

  // Q2 + M135-2：三哈希分工 —— previewHash 承载双绑定基线哈希；两阶段工具 planHash === domainPlanHash
  const previewHash = computeChangePlanHash({
    tool,
    connectionId: primaryConnectionId ?? null,
    fullTargetRevision: adapterOut.fullTargetRevision,
    normalizedParams: canonicalParams,
    observedBaselineDigest: adapterOut.observedBaselineDigest,
    expectedStateDigest: adapterOut.expectedStateDigest,
    domainPlanHash: adapterOut.domainPlanHash ?? null
  })
  const planHash =
    adapterOut.domainPlanHash && isSha256Hex(adapterOut.domainPlanHash)
      ? adapterOut.domainPlanHash
      : previewHash

  const now = Date.now()
  const expiresAt = Math.min(adapterOut.expiresAt ?? now + DEFAULT_PREVIEW_TTL_MS, now + DEFAULT_PREVIEW_TTL_MS)
  const previewId = randomUUID()
  const preview = sanitizeChangePreview({
    version: 1,
    previewId,
    planHash,
    previewHash,
    ...(adapterOut.domainPlanId ? { domainPlanId: adapterOut.domainPlanId } : {}),
    source: adapterOut.source ?? 'dry_run_135',
    tool,
    operationKind: adapterOut.operationKind,
    dryRun: true,
    sideEffectFree: true,
    status,
    createdAt: now,
    expiresAt,
    target: adapterOut.target,
    intentSummary: adapterOut.intentSummary,
    changes: adapterOut.changes,
    diffs: adapterOut.diffs,
    packageChanges: adapterOut.packageChanges,
    affectedServices: adapterOut.affectedServices,
    idempotency: {
      ...adapterOut.idempotency,
      alreadySatisfied: isNoop,
      evidenceRef: adapterOut.idempotency.evidenceRef ?? evidenceRef
    },
    conflicts: allConflicts,
    verification: adapterOut.verification,
    rollback: adapterOut.rollback,
    warnings: adapterOut.warnings,
    evidenceRef,
    truncated: false,
    untrusted: true
  })

  const key = makeLookupKey(ctx.taskId, tool, primaryConnectionId, canonicalParamsHash)
  const stored: StoredChangePreview = {
    preview,
    fullTargetRevision: adapterOut.fullTargetRevision,
    connectionIds,
    taskId: ctx.taskId,
    signal: ctx.signal,
    canonicalParamsHash,
    observedBaselineDigest: adapterOut.observedBaselineDigest,
    expectedStateDigest: adapterOut.expectedStateDigest,
    domainPlanHash: adapterOut.domainPlanHash,
    includesRecovery: adapterOut.includesRecovery,
    moduleAction: adapterOut.moduleAction,
    lookupKey: key
  }

  pruneCache(now)
  const prevId = lookupIndex.get(key)
  if (prevId) deleteStoredPreview(prevId)
  if (previewCache.size >= MAX_PREVIEW_CACHE) {
    const oldest = previewCache.keys().next().value
    if (oldest) deleteStoredPreview(oldest)
  }
  const ttlMs = Math.max(1_000, expiresAt - now)
  const timer = setTimeout(() => deleteStoredPreview(previewId), ttlMs)
  timer.unref?.()
  stored.timer = timer
  previewCache.set(previewId, stored)
  lookupIndex.set(key, previewId)

  return { preview, stored, primaryConnectionId }
}

/**
 * 查找同任务内刚由 ops_change_preview 生成的有效缓存票据（不触发额外远端调用）。
 */
export async function matchCachedPreview(
  tool: string,
  params: Record<string, unknown>,
  ctx: ChangePreviewContext
): Promise<StoredChangePreview | null> {
  pruneCache()
  const connectionIds = await extractPreviewConnectionIds(tool, params, ctx.peekers)
  const primaryId = connectionIds[0]
  const canonicalParamsHash = sha256Hex(redactParamsForHash(params))
  const key = makeLookupKey(ctx.taskId, tool, primaryId, canonicalParamsHash)
  const cachedId = lookupIndex.get(key)
  if (!cachedId) return null
  const stored = previewCache.get(cachedId)
  if (!stored) return null
  const expired = stored.preview.expiresAt <= Date.now() || stored.signal !== ctx.signal || ctx.signal?.aborted
  if (expired) {
    deleteStoredPreview(cachedId)
    return null
  }
  return stored
}

/**
 * 写路径 Step 1 → Step 2（144 空槽位）→ Step 3（135 预演 / 精确 noop / 冲突阻断）。
 * - 默认（reuseOnly=false）：优先复用同任务有效预演，未命中时实时执行只读预演。
 * - reuseOnly=true（由 guardedWrite 统一入口调用）：执行 Step 1 治理拦截、Step 2 硬拒绝槽位与 Step 3 缓存票据校验/冲突阻断/精确 noop 短路；
 *   若本轮尚未预演则返回 `{ kind: 'uncached' }`，交由具体工具处理器继续（并由统一审批包装注入权威 planHash 与冻结 ChangePreviewSummary）。
 */
export async function resolveOrPreviewForWrite(
  tool: string,
  params: Record<string, unknown>,
  ctx: ChangePreviewContext,
  options?: { reuseOnly?: boolean }
): Promise<
  | { kind: 'uncached' }
  | { kind: 'noop'; receipt: ChangeNoopReceipt; stored: StoredChangePreview }
  | { kind: 'ready'; stored: StoredChangePreview; summary: ChangePreviewSummary; detail: string }
> {
  // Step 1：前置治理策略快速拦截（含 114 全量联动禁用）
  const preDenied = findDeniedWriteTools(ctx.policy, tool, params)
  if (preDenied.length > 0) {
    throw new PreApprovalBlockedError(
      'policy_denied',
      `写工具 ${tool}（关联：${preDenied.join('、')}）已被本地治理策略禁用`,
      { conflicts: buildPolicyDeniedConflicts(ctx.policy, tool, params) }
    )
  }

  // Step 2：144 前置硬拒绝槽位（135 默认直通）
  runHardBlockHook(tool, params, ctx)

  // Step 3：匹配同任务内未过期预演或实时只读预演
  pruneCache()
  const connectionIds = await extractPreviewConnectionIds(tool, params, ctx.peekers)
  const primaryId = connectionIds[0]
  const canonicalParamsHash = sha256Hex(redactParamsForHash(params))
  const key = makeLookupKey(ctx.taskId, tool, primaryId, canonicalParamsHash)
  const cachedId = lookupIndex.get(key)
  let stored = cachedId ? previewCache.get(cachedId) : undefined

  if (stored) {
    const expired = stored.preview.expiresAt <= Date.now() || stored.signal !== ctx.signal || ctx.signal?.aborted
    let revChanged = false
    if (!expired && stored.connectionIds.length > 0) {
      const { connections, conflicts } = await resolveValidatedConnections(stored.connectionIds, ctx)
      const currentFull = primaryId && connections.get(primaryId) ? fullConnectionRevision(connections.get(primaryId)!) : ''
      revChanged = conflicts.length > 0 || (Boolean(stored.fullTargetRevision) && Boolean(currentFull) && currentFull !== stored.fullTargetRevision)
    }
    if (expired) {
      deleteStoredPreview(stored.preview.previewId)
      stored = undefined
    } else if (revChanged) {
      deleteStoredPreview(stored.preview.previewId)
      if (options?.reuseOnly) {
        throw new PreApprovalBlockedError('conflict', '[revision_mismatch] 目标连接修订已变化，请重新预演后再提交', {
          conflicts: [buildConflict('revision_mismatch', '目标连接配置在预演后已变化', '请刷新连接并重新预演')],
          previewId: stored.preview.previewId,
          planHash: stored.preview.planHash
        })
      }
      stored = undefined
    } else if (stored.preview.status === 'conflict' && !options?.reuseOnly) {
      deleteStoredPreview(stored.preview.previewId)
      stored = undefined
    }
  }

  if (!stored) {
    if (options?.reuseOnly) return { kind: 'uncached' }
    const fresh = await previewChange(tool, params, ctx)
    stored = fresh.stored
  }

  const fullDenied = buildPolicyDeniedConflicts(ctx.policy, tool, params, {
    includesRecovery: stored.includesRecovery,
    moduleAction: stored.moduleAction
  })
  if (fullDenied.length > 0) {
    throw new PreApprovalBlockedError('policy_denied', fullDenied[0].message, {
      conflicts: fullDenied,
      previewId: stored.preview.previewId,
      planHash: stored.preview.planHash
    })
  }

  if (stored.preview.status === 'conflict') {
    const blocking = stored.preview.conflicts.filter((c) => c.severity === 'blocking')
    const first = blocking[0] ?? stored.preview.conflicts[0]
    const reason = first?.code === 'policy_denied' ? 'policy_denied' : 'conflict'
    const text = blocking.map((c) => `[${c.code}] ${c.message}（建议：${c.suggestion}）`).join('；')
    throw new PreApprovalBlockedError(reason, text || '预演检测到阻断性冲突，已取消提交', {
      conflicts: blocking,
      previewId: stored.preview.previewId,
      planHash: stored.preview.planHash
    })
  }

  if (stored.preview.status === 'noop') {
    const receipt: ChangeNoopReceipt = {
      status: 'unchanged',
      alreadySatisfied: true,
      noop: true,
      ok: true,
      verified: true,
      tool,
      ...(primaryId ? { connectionId: primaryId } : {}),
      ...(stored.preview.target.resourceId ? { target: stored.preview.target.resourceId } : {}),
      evidenceRef: stored.preview.idempotency.evidenceRef ?? stored.preview.evidenceRef,
      planHash: stored.preview.planHash,
      previewHash: stored.preview.previewHash,
      message: stored.preview.idempotency.reason,
      idempotency: stored.preview.idempotency
    }
    return { kind: 'noop', receipt, stored }
  }

  const summary = toChangePreviewSummary(stored.preview)
  return {
    kind: 'ready',
    stored,
    summary,
    detail: formatPreviewApprovalDetail(summary)
  }
}

/**
 * 7 步冻结管线 Step 6：审批返回并持锁后的防漂移二次核验（防 TOCTOU）。
 * 逐字核对服务端保留的完整 fullTargetRevision、有效期、信号、114 全量联动策略与可选远端基线指纹，
 * 校验通过后单次消费预演票据并清理 timer。
 */
export async function verifyBeforeCommit(
  stored: StoredChangePreview,
  ctx: ChangePreviewContext,
  options?: {
    params?: Record<string, unknown>
    recheckBaseline?: () => Promise<string | null>
  }
): Promise<void> {
  if (ctx.signal?.aborted || (stored.signal && stored.signal !== ctx.signal)) {
    throw new Error('任务已取消或切换，停止提交变更')
  }
  if (stored.preview.expiresAt <= Date.now()) {
    throw new Error('预演计划已过期，请重新预演后再申请审批')
  }

  const denied = findDeniedWriteTools(ctx.policy, stored.preview.tool, options?.params, {
    includesRecovery: stored.includesRecovery,
    moduleAction: stored.moduleAction
  })
  if (denied.length > 0) {
    throw new Error(`本地治理策略已加严禁用 ${denied.join('、')}，旧审批不可提交`)
  }

  if (stored.connectionIds.length > 0) {
    const { connections, conflicts } = await resolveValidatedConnections(stored.connectionIds, ctx)
    if (conflicts.length > 0) {
      throw new Error(`[revision_mismatch] ${conflicts[0].message}`)
    }
    const primaryId = stored.connectionIds[0]
    const current = primaryId ? connections.get(primaryId) : undefined
    const currentFull = current ? fullConnectionRevision(current) : ''
    if (stored.fullTargetRevision && currentFull && currentFull !== stored.fullTargetRevision) {
      throw new Error('[revision_mismatch] 审批等待期间目标连接配置已漂移，请重新预演')
    }
  }

  if (options?.recheckBaseline) {
    const freshDigest = await options.recheckBaseline()
    if (freshDigest !== null && freshDigest !== stored.observedBaselineDigest) {
      throw new Error('[resource_drift] 审批等待期间远端目标基线状态已漂移，请重新预演后再审批')
    }
  }

  // 单次消费缓存票据并清理 timer（建议 #2）
  deleteStoredPreview(stored.preview.previewId)
}

/** Tier 2 工具专用辅助：把既有 plan/prepare 文本包装为冻结 ChangePreviewSummary（source='tool_preview'）。 */
export function buildToolPreviewSummary(input: {
  tool: string
  planHash: string
  previewHash?: string
  connectionId?: string
  connectionName?: string
  env?: Environment
  fullTargetRevision?: string
  resourceType: ChangeResourceType
  resourceId?: string
  intentSummary: string
  changes: string[]
  diffs?: ChangeDiffItem[]
  packageChanges?: ChangePackageDelta[]
  affectedServices?: ChangeAffectedService[]
  conflicts?: ChangeConflict[]
  warnings?: string[]
  verificationChecks?: string[]
  rollbackSummary: string
  rollbackSupported?: boolean
  rollbackAutomatic?: boolean
  backupWillBeCreated?: boolean
  expiresAt?: number
}): ChangePreviewSummary {
  // P3：强断言阻断性冲突绝不得包装进审批摘要
  assertNoBlockingConflicts(input.conflicts, { planHash: input.planHash })
  const previewHash = input.previewHash ?? input.planHash
  const full = sanitizeChangePreview({
    version: 1,
    previewId: randomUUID(),
    planHash: input.planHash,
    previewHash,
    source: 'tool_preview',
    tool: input.tool,
    operationKind: 'execute',
    dryRun: true,
    sideEffectFree: true,
    status: 'ready',
    createdAt: Date.now(),
    expiresAt: input.expiresAt ?? Date.now() + DEFAULT_PREVIEW_TTL_MS,
    target: {
      ...(input.connectionId ? { connectionId: input.connectionId } : {}),
      ...(input.connectionName ? { connectionName: input.connectionName } : {}),
      ...(input.env ? { env: input.env } : {}),
      ...(input.fullTargetRevision ? { targetRevision: formatRevisionShort(input.fullTargetRevision) } : {}),
      resourceType: input.resourceType,
      ...(input.resourceId ? { resourceId: input.resourceId } : {})
    },
    intentSummary: input.intentSummary,
    changes: input.changes,
    diffs: input.diffs ?? [],
    packageChanges: input.packageChanges ?? [],
    affectedServices: input.affectedServices ?? [],
    idempotency: { checked: false, alreadySatisfied: false, confidence: 'not_applicable', reason: '需人工审批确认' },
    conflicts: input.conflicts ?? [],
    verification: { mode: 'automated', checks: input.verificationChecks ?? ['执行后按既有回执与健康检查复验'] },
    rollback: {
      supported: input.rollbackSupported ?? false,
      automatic: input.rollbackAutomatic ?? false,
      backupWillBeCreated: input.backupWillBeCreated ?? false,
      summary: input.rollbackSummary
    },
    warnings: input.warnings ?? [],
    evidenceRef: `preview:${randomUUID()}`,
    truncated: false,
    untrusted: true
  })
  return toChangePreviewSummary(full)
}

export { extractPreviewConnectionIds, NOOP_SHORT_CIRCUIT_TOOLS, resolveEffectiveDeniedTools }
