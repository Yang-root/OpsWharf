import { createHash } from 'node:crypto'
import type {
  ChangeAffectedService,
  ChangeConflict,
  ChangeConflictCode,
  ChangeConflictSeverity,
  ChangeDiffItem,
  ChangeIdempotencyCheck,
  ChangeNoopReceipt,
  ChangePackageDelta,
  ChangePreview,
  ChangePreviewSummary,
  ChangeTargetRef
} from '../../shared/contracts/change-preview'
import { maskSensitive } from '../ai/mask'
import { sshEvidence } from './ssh-evidence'

export const PREVIEW_DIFF_BYTE_LIMIT = 8 * 1024
export const SUMMARY_DIFF_BYTE_LIMIT = 4 * 1024
export const PREVIEW_TOTAL_BYTE_LIMIT = 32 * 1024
export const SUMMARY_TOTAL_BYTE_LIMIT = 16 * 1024
export const DEFAULT_PREVIEW_TTL_MS = 5 * 60_000
export const MAX_PREVIEW_CACHE = 64

/** P5：将幂等短路白名单收敛至纯模型文件，供 acp-outcome 与 change-preview.service 单向依赖。 */
export const NOOP_SHORT_CIRCUIT_TOOLS = new Set<string>([
  'ops_sftp_write', 'ops_file_apply', 'ops_file_restore', 'ops_host_change_apply',
  'ops_service_action', 'ops_docker_action', 'ops_env_init_apply', 'ops_storage_cleanup',
  'ops_create_inspection_plan', 'ops_redis_write', 'ops_k8s_scale_deployment',
  'ops_k8s_update_image', 'ops_llm_stop', 'ops_llm_uninstall', 'ops_k8s_cluster_import'
])

const FORBIDDEN_PREVIEW_PARAM_KEYS =
  /^(?:revision|expectedRevision|password|passwd|pwd|token|access[_-]?token|refresh[_-]?token|api[_-]?key|private[_-]?key|secret|passphrase|kubeconfig|authorization|auth)$/i

/**
 * P4：按目标工具 inputSchema.properties 白名单校验 params，
 * 并递归显式拒绝 revision 与明文凭据键。
 */
export function assertPreviewParamsWhitelisted(
  tool: string,
  params: Record<string, unknown>,
  toolSchemas?: ReadonlyMap<string, Record<string, unknown>>
): void {
  const visit = (value: unknown, depth: number) => {
    if (depth > 6 || !value || typeof value !== 'object') return
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1)
      return
    }
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (FORBIDDEN_PREVIEW_PARAM_KEYS.test(key)) {
        throw new Error(`预演参数禁止传入受限或凭据字段：${key}`)
      }
      visit(child, depth + 1)
    }
  }
  visit(params, 0)

  const schema = toolSchemas?.get(tool)
  const props =
    schema && typeof schema.properties === 'object' && schema.properties !== null
      ? (schema.properties as Record<string, unknown>)
      : null
  if (props) {
    const undeclared = Object.keys(params).filter((key) => !Object.hasOwn(props, key))
    if (undeclared.length > 0) {
      throw new Error(`预演参数包含工具 ${tool} 未声明字段：${undeclared.join(', ')}`)
    }
  }
}

/** P3：强断言审批摘要不得携带任何 blocking 级别冲突。 */
export function assertNoBlockingConflicts(
  conflicts: readonly ChangeConflict[] | undefined,
  options?: { previewId?: string; planHash?: string }
): void {
  const blocking = (conflicts ?? []).filter((c) => c.severity === 'blocking')
  if (blocking.length > 0) {
    const text = blocking.map((c) => `[${c.code}] ${c.message}`).join('；')
    throw new PreApprovalBlockedError('conflict', text || '存在阻断性冲突，禁止进入审批', {
      conflicts: blocking,
      previewId: options?.previewId,
      planHash: options?.planHash
    })
  }
}

export type PreApprovalBlockedReason = 'conflict' | 'policy_denied' | 'hard_blocked'

/** 审批前确定性阻断异常：携带结构化阻断类型与冲突明细，供 engine / acp-outcome / acp-cycle 精准收口。 */
export class PreApprovalBlockedError extends Error {
  readonly preApprovalBlocked: PreApprovalBlockedReason
  readonly conflicts: ChangeConflict[]
  readonly previewId?: string
  readonly planHash?: string

  constructor(
    reason: PreApprovalBlockedReason,
    message: string,
    options?: { conflicts?: ChangeConflict[]; previewId?: string; planHash?: string }
  ) {
    super(message)
    this.name = 'PreApprovalBlockedError'
    this.preApprovalBlocked = reason
    this.conflicts = options?.conflicts ?? []
    this.previewId = options?.previewId
    this.planHash = options?.planHash
  }
}

export function isPreApprovalBlockedError(cause: unknown): cause is PreApprovalBlockedError {
  return cause instanceof PreApprovalBlockedError
}

/** 规范化 JSON 序列化：对象键字典序排列并剔除 undefined，保证同义参数生成稳定哈希。 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(normalizeForJson(value))
}

function normalizeForJson(value: unknown): unknown {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (Array.isArray(value)) return value.map((item) => normalizeForJson(item))
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const item = (value as Record<string, unknown>)[key]
      if (item !== undefined) out[key] = normalizeForJson(item)
    }
    return out
  }
  return null
}

export function sha256Hex(value: unknown): string {
  const payload = typeof value === 'string' ? value : canonicalJson(value)
  return createHash('sha256').update(payload).digest('hex')
}

export function isSha256Hex(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value)
}

/** 对外展示仅暴露前 12 位十六进制摘要；服务端保留完整指纹用于严格比对。 */
export function formatRevisionShort(fullRevision: string | undefined): string | undefined {
  if (!fullRevision || !fullRevision.trim()) return undefined
  return sha256Hex(fullRevision).slice(0, 12)
}

export interface ComputePlanHashInput {
  tool: string
  connectionId?: string | null
  fullTargetRevision: string
  normalizedParams: Record<string, unknown>
  observedBaselineDigest: string
  expectedStateDigest: string
  domainPlanHash?: string | null
}

/** 135 规范化双绑定哈希（previewHash）：绑定工具、目标完整修订、规范参数、现状基线与期望态。 */
export function computeChangePlanHash(input: ComputePlanHashInput): string {
  return sha256Hex({
    schemaVersion: 1,
    tool: input.tool,
    connectionId: input.connectionId ?? null,
    targetRevision: input.fullTargetRevision,
    normalizedParams: input.normalizedParams,
    observedBaselineDigest: input.observedBaselineDigest,
    expectedStateDigest: input.expectedStateDigest,
    domainPlanHash: input.domainPlanHash ?? null
  })
}

export function buildConflict(
  code: ChangeConflictCode,
  message: string,
  suggestion: string,
  options?: { severity?: ChangeConflictSeverity; target?: string; remote?: boolean }
): ChangeConflict {
  return {
    code,
    severity: options?.severity ?? 'blocking',
    ...(options?.target ? { target: sanitizePlainText(options.target, 200) } : {}),
    message: options?.remote ? sanitizeRemoteText(message, 400).text : sanitizePlainText(message, 400),
    suggestion: sanitizePlainText(suggestion, 300)
  }
}

function truncateUtf8(value: string, maxBytes: number): { text: string; truncated: boolean } {
  if (Buffer.byteLength(value, 'utf8') <= maxBytes) return { text: value, truncated: false }
  const suffix = '\n…[已截断]'
  const budget = Math.max(0, maxBytes - Buffer.byteLength(suffix, 'utf8'))
  let end = Math.min(value.length, budget)
  while (end > 0 && Buffer.byteLength(value.slice(0, end), 'utf8') > budget) {
    end -= Math.max(1, Math.floor((end * 1) / 10))
  }
  while (end < value.length && Buffer.byteLength(value.slice(0, end + 1), 'utf8') <= budget) {
    end++
  }
  return { text: value.slice(0, end) + suffix, truncated: true }
}

export function sanitizePlainText(value: string, maxChars = 400): string {
  const clean = maskSensitive(value.replace(/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '')).trim()
  return clean.length <= maxChars ? clean : `${clean.slice(0, Math.max(0, maxChars - 1))}…`
}

export function sanitizeRemoteText(value: string, maxBytes: number): { text: string; truncated: boolean } {
  const ev = sshEvidence(maskSensitive(value), Math.max(maxBytes, 512))
  const bounded = truncateUtf8(ev.text, maxBytes)
  return { text: bounded.text, truncated: ev.truncated || bounded.truncated }
}

function sanitizeDiffItem(item: ChangeDiffItem, maxBytes: number): ChangeDiffItem {
  let truncated = item.truncated
  let contentPreview = item.contentPreview
  if (contentPreview !== undefined) {
    const clean = sanitizeRemoteText(contentPreview, maxBytes)
    contentPreview = clean.text
    truncated ||= clean.truncated
  }
  let unifiedDiff = item.unifiedDiff
  if (unifiedDiff !== undefined) {
    const clean = sanitizeRemoteText(unifiedDiff, maxBytes)
    unifiedDiff = clean.text
    truncated ||= clean.truncated
  }
  return {
    kind: item.kind,
    target: sanitizePlainText(item.target, 320),
    operation: item.operation,
    ...(item.beforeHash ? { beforeHash: item.beforeHash.slice(0, 64) } : {}),
    ...(item.afterHash ? { afterHash: item.afterHash.slice(0, 64) } : {}),
    ...(contentPreview !== undefined ? { contentPreview } : {}),
    ...(unifiedDiff !== undefined ? { unifiedDiff } : {}),
    truncated,
    untrusted: true
  }
}

function sanitizeTargetRef(target: ChangeTargetRef): ChangeTargetRef {
  return {
    ...(target.connectionId ? { connectionId: target.connectionId.slice(0, 128) } : {}),
    ...(target.connectionName ? { connectionName: sanitizePlainText(target.connectionName, 128) } : {}),
    ...(target.env ? { env: target.env } : {}),
    ...(target.targetRevision ? { targetRevision: target.targetRevision.slice(0, 12) } : {}),
    resourceType: target.resourceType,
    ...(target.resourceId ? { resourceId: sanitizePlainText(target.resourceId, 240) } : {}),
    ...(target.paths && target.paths.length > 0
      ? { paths: target.paths.slice(0, 20).map((p) => sanitizePlainText(p, 320)) }
      : {}),
    ...(target.workdir ? { workdir: sanitizePlainText(target.workdir, 240) } : {}),
    ...(target.executeUser ? { executeUser: sanitizePlainText(target.executeUser, 64) } : {})
  }
}

function sanitizeServices(services: readonly ChangeAffectedService[], max: number): ChangeAffectedService[] {
  return services.slice(0, max).map((svc) => ({
    name: sanitizePlainText(svc.name, 128),
    kind: svc.kind,
    ...(svc.currentState ? { currentState: sanitizePlainText(svc.currentState, 64) } : {}),
    expectedImpact: svc.expectedImpact,
    mayInterruptTraffic: Boolean(svc.mayInterruptTraffic)
  }))
}

function sanitizePackages(packages: readonly ChangePackageDelta[], max: number): ChangePackageDelta[] {
  return packages.slice(0, max).map((pkg) => ({
    manager: pkg.manager,
    name: sanitizePlainText(pkg.name, 160),
    action: pkg.action,
    ...(pkg.currentVersion !== undefined
      ? { currentVersion: pkg.currentVersion ? sanitizePlainText(pkg.currentVersion, 64) : null }
      : {}),
    ...(pkg.targetVersion !== undefined
      ? { targetVersion: pkg.targetVersion ? sanitizePlainText(pkg.targetVersion, 64) : null }
      : {})
  }))
}

function sanitizeConflicts(conflicts: readonly ChangeConflict[], max: number): ChangeConflict[] {
  return conflicts.slice(0, max).map((item) => ({
    code: item.code,
    severity: item.severity,
    ...(item.target ? { target: sanitizePlainText(item.target, 200) } : {}),
    message: sanitizePlainText(item.message, 400),
    suggestion: sanitizePlainText(item.suggestion, 300)
  }))
}

function sanitizeIdempotency(check: ChangeIdempotencyCheck): ChangeIdempotencyCheck {
  return {
    checked: Boolean(check.checked),
    alreadySatisfied: Boolean(check.alreadySatisfied),
    confidence: check.confidence,
    reason: sanitizePlainText(check.reason, 300),
    ...(check.observedDigest ? { observedDigest: check.observedDigest.slice(0, 64) } : {}),
    ...(check.expectedDigest ? { expectedDigest: check.expectedDigest.slice(0, 64) } : {}),
    ...(check.evidenceRef ? { evidenceRef: check.evidenceRef.slice(0, 128) } : {})
  }
}

/** 统一脱敏与大小裁剪：绝不裁剪 planHash / previewHash / status / idempotency / conflicts / rollback / target。 */
export function sanitizeChangePreview(raw: ChangePreview): ChangePreview {
  let truncated = raw.truncated
  const sanitized: ChangePreview = {
    version: 1,
    previewId: raw.previewId,
    planHash: raw.planHash,
    previewHash: raw.previewHash,
    ...(raw.domainPlanId ? { domainPlanId: raw.domainPlanId } : {}),
    source: raw.source,
    tool: raw.tool,
    operationKind: raw.operationKind,
    dryRun: true,
    sideEffectFree: true,
    status: raw.status,
    createdAt: raw.createdAt,
    expiresAt: raw.expiresAt,
    target: sanitizeTargetRef(raw.target),
    intentSummary: sanitizePlainText(raw.intentSummary, 200),
    changes: raw.changes.slice(0, 20).map((c) => sanitizePlainText(c, 260)),
    diffs: raw.diffs.slice(0, 10).map((d) => sanitizeDiffItem(d, PREVIEW_DIFF_BYTE_LIMIT)),
    packageChanges: sanitizePackages(raw.packageChanges, 30),
    affectedServices: sanitizeServices(raw.affectedServices, 20),
    idempotency: sanitizeIdempotency(raw.idempotency),
    conflicts: sanitizeConflicts(raw.conflicts, 20),
    verification: {
      mode: raw.verification.mode,
      checks: raw.verification.checks.slice(0, 12).map((c) => sanitizePlainText(c, 200)),
      ...(raw.verification.timeoutSec !== undefined ? { timeoutSec: raw.verification.timeoutSec } : {})
    },
    rollback: {
      supported: Boolean(raw.rollback.supported),
      automatic: Boolean(raw.rollback.automatic),
      backupWillBeCreated: Boolean(raw.rollback.backupWillBeCreated),
      summary: sanitizePlainText(raw.rollback.summary, 300),
      ...(raw.rollback.manualSteps
        ? { manualSteps: raw.rollback.manualSteps.slice(0, 8).map((s) => sanitizePlainText(s, 200)) }
        : {})
    },
    warnings: raw.warnings.slice(0, 20).map((w) => sanitizePlainText(w, 260)),
    evidenceRef: raw.evidenceRef,
    truncated: false,
    untrusted: true
  }

  if (
    raw.changes.length > 20 ||
    raw.diffs.length > 10 ||
    raw.packageChanges.length > 30 ||
    raw.affectedServices.length > 20 ||
    raw.warnings.length > 20 ||
    sanitized.diffs.some((d) => d.truncated)
  ) {
    truncated = true
  }

  return enforcePreviewBudget({ ...sanitized, truncated }, PREVIEW_TOTAL_BYTE_LIMIT)
}

export function enforcePreviewBudget(preview: ChangePreview, maxBytes: number): ChangePreview {
  const result: ChangePreview = structuredClone(preview)
  const sizeOf = () => Buffer.byteLength(JSON.stringify(result), 'utf8')
  if (sizeOf() <= maxBytes) return result

  result.truncated = true
  const steps = [4096, 2048, 1024, 512, 200]
  for (const cap of steps) {
    if (sizeOf() <= maxBytes) return result
    for (const diff of result.diffs) {
      if (diff.unifiedDiff) {
        const next = truncateUtf8(diff.unifiedDiff, cap)
        diff.unifiedDiff = next.text
        diff.truncated ||= next.truncated
      }
      if (diff.contentPreview) {
        const next = truncateUtf8(diff.contentPreview, cap)
        diff.contentPreview = next.text
        diff.truncated ||= next.truncated
      }
    }
  }
  while (sizeOf() > maxBytes && result.diffs.length > 1) {
    result.diffs.pop()
  }
  if (sizeOf() > maxBytes && result.diffs.length === 1) {
    result.diffs[0] = { ...result.diffs[0], contentPreview: '[已因大小限制裁剪]', unifiedDiff: undefined, truncated: true }
  }
  while (sizeOf() > maxBytes && result.packageChanges.length > 5) result.packageChanges.pop()
  while (sizeOf() > maxBytes && result.changes.length > 5) result.changes.pop()
  while (sizeOf() > maxBytes && result.warnings.length > 5) result.warnings.pop()
  return result
}

/** 从已校验 status==='ready' 且无阻断冲突的完整预演构造 135/144 冻结共享审批摘要（≤ 16 KiB）。 */
export function toChangePreviewSummary(preview: ChangePreview): ChangePreviewSummary {
  assertNoBlockingConflicts(preview.conflicts, {
    previewId: preview.previewId,
    planHash: preview.planHash
  })
  if (preview.status !== 'ready') {
    throw new Error('仅 status=ready 的预演可生成审批摘要')
  }
  const summary: ChangePreviewSummary = {
    previewId: preview.previewId,
    planHash: preview.planHash,
    previewHash: preview.previewHash,
    source: preview.source,
    tool: preview.tool,
    status: 'ready',
    intentSummary: sanitizePlainText(preview.intentSummary, 200),
    target: sanitizeTargetRef(preview.target),
    changes: preview.changes.slice(0, 10).map((c) => sanitizePlainText(c, 220)),
    diffs: preview.diffs.slice(0, 5).map((d) => sanitizeDiffItem(d, SUMMARY_DIFF_BYTE_LIMIT)),
    packageChanges: sanitizePackages(preview.packageChanges, 15),
    affectedServices: sanitizeServices(preview.affectedServices, 10),
    ...(preview.conflicts.length > 0 ? { conflicts: sanitizeConflicts(preview.conflicts, 10) } : {}),
    warnings: preview.warnings.slice(0, 10).map((w) => sanitizePlainText(w, 220)),
    verification: {
      mode: preview.verification.mode,
      checks: preview.verification.checks.slice(0, 8).map((c) => sanitizePlainText(c, 180)),
      ...(preview.verification.timeoutSec !== undefined ? { timeoutSec: preview.verification.timeoutSec } : {})
    },
    rollback: {
      supported: preview.rollback.supported,
      automatic: preview.rollback.automatic,
      backupWillBeCreated: preview.rollback.backupWillBeCreated,
      summary: sanitizePlainText(preview.rollback.summary, 260),
      ...(preview.rollback.manualSteps
        ? { manualSteps: preview.rollback.manualSteps.slice(0, 6).map((s) => sanitizePlainText(s, 180)) }
        : {})
    },
    evidenceRef: preview.evidenceRef,
    expiresAt: preview.expiresAt
  }

  return enforceSummaryBudget(summary, SUMMARY_TOTAL_BYTE_LIMIT)
}

function enforceSummaryBudget(summary: ChangePreviewSummary, maxBytes: number): ChangePreviewSummary {
  const result: ChangePreviewSummary = structuredClone(summary)
  const sizeOf = () => Buffer.byteLength(JSON.stringify(result), 'utf8')
  if (sizeOf() <= maxBytes) return result

  for (const cap of [2048, 1024, 512, 160]) {
    if (sizeOf() <= maxBytes) return result
    for (const diff of result.diffs) {
      if (diff.unifiedDiff) {
        const next = truncateUtf8(diff.unifiedDiff, cap)
        diff.unifiedDiff = next.text
        diff.truncated ||= next.truncated
      }
      if (diff.contentPreview) {
        const next = truncateUtf8(diff.contentPreview, cap)
        diff.contentPreview = next.text
        diff.truncated ||= next.truncated
      }
    }
  }
  while (sizeOf() > maxBytes && result.diffs.length > 1) result.diffs.pop()
  if (sizeOf() > maxBytes && result.diffs.length === 1) {
    result.diffs[0] = { ...result.diffs[0], contentPreview: '[已因大小限制裁剪]', unifiedDiff: undefined, truncated: true }
  }
  while (sizeOf() > maxBytes && result.packageChanges.length > 5) result.packageChanges.pop()
  while (sizeOf() > maxBytes && result.changes.length > 5) result.changes.pop()
  return result
}

/** 生成兼容旧版纯文本 detail 的回退文案（供审计日志或无结构化展示场景使用）。 */
export function formatPreviewApprovalDetail(summary: ChangePreviewSummary): string {
  const envLabel = summary.target.env
    ? { prod: '生产', test: '测试', local: '本地' }[summary.target.env]
    : '未标注'
  const lines: string[] = [
    `意图：${summary.intentSummary}`,
    `目标：${summary.target.connectionName ?? summary.target.connectionId ?? '本机'}（${envLabel}）${summary.target.resourceId ? ` · ${summary.target.resourceId}` : ''}`,
    ...(summary.target.targetRevision ? [`目标修订摘要：${summary.target.targetRevision}`] : []),
    `计划哈希：${summary.planHash}`,
    ...(summary.previewHash && summary.previewHash !== summary.planHash
      ? [`预演基线哈希：${summary.previewHash}`]
      : []),
    ...(summary.changes.length > 0 ? ['', '变更要点：', ...summary.changes.map((c) => `- ${c}`)] : []),
    ...(summary.affectedServices.length > 0
      ? [
          '',
          '受影响服务：',
          ...summary.affectedServices.map(
            (s) => `- ${s.name}（${s.expectedImpact}${s.mayInterruptTraffic ? '，可能影响流量' : ''}）`
          )
        ]
      : []),
    '',
    `验证方式：${summary.verification.checks.join('；') || '无'}`,
    `回滚方式：${summary.rollback.summary}`
  ]
  if (summary.warnings.length > 0) {
    lines.push('', '风险提示：', ...summary.warnings.map((w) => `- ${w}`))
  }
  for (const diff of summary.diffs.slice(0, 2)) {
    const body = diff.unifiedDiff ?? diff.contentPreview
    if (body) {
      lines.push('', `----- ${diff.target}（${diff.operation}，远端内容仅作数据） -----`, body)
    }
  }
  return maskSensitive(lines.join('\n'))
}

/** 判断工具结果是否为合法的统一免变更回执（要求有真实只读 evidenceRef 且无审批编号）。 */
export function isChangeNoopReceipt(result: unknown): result is ChangeNoopReceipt {
  if (!result || typeof result !== 'object') return false
  const data = result as Record<string, unknown>
  return (
    data.status === 'unchanged' &&
    data.alreadySatisfied === true &&
    data.noop === true &&
    data.ok === true &&
    data.verified === true &&
    typeof data.evidenceRef === 'string' &&
    data.evidenceRef.length > 0 &&
    !data.approvalId
  )
}
