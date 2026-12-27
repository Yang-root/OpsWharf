import type {
  ChangeAffectedService,
  ChangeConflict,
  ChangeDiffItem,
  ChangeIdempotencyCheck,
  ChangePackageDelta,
  ChangePreviewSource,
  ChangeResourceType,
  ChangeRollbackPlan,
  ChangeTargetRef,
  ChangeVerificationPlan,
  Environment
} from '../../shared/api'
import { WRITE_TOOLS } from '../../shared/contracts/write-tools'
import { assertProviderId, findProvider } from '../ai/model-settings'
import { assertInScope } from '../ai/scope'
import { readAiModelSettings } from '../models/ai-model-settings.store'
import type { StoredConnection } from '../models/connection.repository'
import { getDeployRecord, listDeployRecords, nextDeployVersion, readComposeVersion } from '../models/deploy.repository'
import { loadCluster } from '../models/kube.repository'
import { getLlmDeployRecord } from '../models/llm-deploy.repository'
import { readScheduledTasks } from '../models/scheduled-task.repository'
import { readScript } from '../models/script.repository'
import {
  buildConflict,
  formatRevisionShort,
  isSha256Hex,
  sha256Hex
} from './change-preview.model'
import type { ChangePreviewContext, PlanPeekerRegistry } from './change-preview.service'
import {
  assertComposeContent,
  assertDeployEnv,
  assertDeployHealth,
  assertDeployTimeout,
  deployContentHash
} from './deploy.model'
import { deployTargetRevision } from './deploy.service'
import { peekDeploymentPlan } from './deployment-plan.service'
import { probeDeployHost } from './deploy-probe.service'
import { peekDockerActionState, prepareDockerAction, releaseDockerActionPreview } from './docker.service'
import { getFaultEventDetail } from './fault.service'
import { findInspectionTemplate } from './inspection-templates'
import { graphRequest } from './k8s-graph-agent'
import { peekKubePlan } from './kube.service'
import { peekLlmDeployPlan } from './llm-deploy.service'
import { peekLbPlan } from './load-balancer.service'
import { peekProjectPlan } from './project-release.service'
import { inspectMysqlWrite, inspectPostgresWrite } from './query.service'
import { command as runRedisCommand, inspectRedisWrite } from './redis.service'
import { getRelease, listReleaseApplications } from './release.service'
import { getRunbook } from './runbook.service'
import { normalizeTaskInput, previewCronExpression } from './scheduled-task.model'
import { prepareScriptRun, releaseScriptPreview } from './script.service'
import { prepareServiceAction, releaseServiceActionPreview } from './service.service'
import { assertAgentScript, sensitiveText } from './ssh-evidence'
import { maintainHost } from './ssh-maintenance'
import { normalizeStorageCleanupInput } from './storage-governance.model'
import { prepareStorageCleanup, releaseStorageCleanupPreview } from './storage-governance.service'

const SFTP_ALLOWED_PATH =
  /^\/(?:[a-zA-Z0-9][\w.-]*\/)*[a-zA-Z0-9][\w.-]*\.(?:log|conf|txt|ini|properties|json|ya?ml)$/

export interface AdapterOutput {
  source?: ChangePreviewSource
  operationKind: 'edit' | 'execute' | 'delete'
  target: ChangeTargetRef
  fullTargetRevision: string
  domainPlanId?: string
  domainPlanHash?: string
  expiresAt?: number
  intentSummary: string
  changes: string[]
  diffs: ChangeDiffItem[]
  packageChanges: ChangePackageDelta[]
  affectedServices: ChangeAffectedService[]
  idempotency: ChangeIdempotencyCheck
  conflicts: ChangeConflict[]
  verification: ChangeVerificationPlan
  rollback: ChangeRollbackPlan
  warnings: string[]
  observedBaselineDigest: string
  expectedStateDigest: string
  includesRecovery?: boolean
  moduleAction?: string
}

export function fullConnectionRevision(conn: StoredConnection): string {
  if (conn.type === 'ssh') return deployTargetRevision(conn)
  return JSON.stringify([conn.id, conn.type, conn.host, conn.port, conn.database ?? '', conn.readonly, conn.updatedAt])
}

export function redactParamsForHash(params: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(params)) {
    if (key === 'env' && Array.isArray(value)) {
      out[key] = sha256Hex(value)
    } else if (typeof value === 'string' && sensitiveText(value)) {
      out[key] = `redacted:${sha256Hex(value)}`
    } else {
      out[key] = value
    }
  }
  return out
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

export function baseTarget(
  resourceType: ChangeResourceType,
  conn: StoredConnection | undefined,
  extra?: Partial<ChangeTargetRef>
): ChangeTargetRef {
  const fullRev = conn ? fullConnectionRevision(conn) : undefined
  return {
    ...(conn ? { connectionId: conn.id, connectionName: conn.name, env: conn.env } : {}),
    ...(fullRev ? { targetRevision: formatRevisionShort(fullRev) } : {}),
    resourceType,
    ...extra
  }
}

function makeDefaultGuard(ctx: ChangePreviewContext, connectionId: string) {
  const revision = ctx.scopeRevision(connectionId) ?? ''
  return {
    revision,
    signal: ctx.signal,
    check: () => {
      assertInScope(ctx.scope, connectionId)
      if (ctx.signal?.aborted) throw new Error('任务已取消')
      if (revision && ctx.scopeRevision(connectionId) !== revision) {
        throw new Error('目标连接修订已变化，请重新选择连接')
      }
    }
  }
}

export function classifyErrorToConflict(tool: string, cause: unknown, target?: string): ChangeConflict {
  const msg = errorMessage(cause)
  if (/已变化|修订|更新|过期/.test(msg)) {
    return buildConflict('revision_mismatch', msg, '请刷新目标范围并重新生成预演或计划', { target })
  }
  if (/正在|锁|限流/.test(msg)) {
    return buildConflict('lock_busy', msg, '请等待当前任务结束后重试', { target })
  }
  if (/端口/.test(msg)) {
    return buildConflict('port_conflict', msg, '请更换空闲端口或先核查占用进程', { target })
  }
  if (/重名|已存在|覆盖/.test(msg)) {
    return buildConflict('name_conflict', msg, '请更换名称或核查既有同名对象', { target })
  }
  if (/路径|软链|备份|受保护|活跃|哈希不匹配|普通文本/.test(msg)) {
    return buildConflict('file_conflict', msg, '请核对目标路径、权限与文件哈希后重试', { target })
  }
  if (/漂移|UID|版本/.test(msg)) {
    return buildConflict('resource_drift', msg, '目标状态已变化，请重新查询最新状态后再预演', { target })
  }
  if (/禁用|治理/.test(msg)) {
    return buildConflict('policy_denied', msg, '请由用户在 AI 治理设置中核对写工具权限', { target })
  }
  return buildConflict('precondition_failed', `${tool} 预演前置条件未满足：${msg}`, '请按错误提示补齐前置条件或参数后重试', { target })
}

/**
 * M135-3：按目标工具白名单提取全部关联连接 ID（含多连接与通过应用/发布/故障/计划反查），
 * 逐一强制执行 assertInScope + scopeRevision 校验。
 */
export async function extractPreviewConnectionIds(
  tool: string,
  params: Record<string, unknown>,
  peekers?: PlanPeekerRegistry
): Promise<string[]> {
  const ids = new Set<string>()
  const add = (id: unknown) => {
    if (typeof id === 'string' && id.trim()) ids.add(id.trim())
  }

  add(params.connectionId)
  if (Array.isArray(params.connectionIds)) {
    for (const item of params.connectionIds) add(item)
  }
  if (Array.isArray(params.backends)) {
    for (const item of params.backends) {
      if (item && typeof item === 'object') add((item as Record<string, unknown>).connectionId)
    }
  }

  const planId = asString(params.planId)
  const planHash = asString(params.planHash)
  if (planId && planHash) {
    if (tool === 'ops_lb_apply' || tool === 'ops_lb_adjust') {
      const peeked = peekLbPlan(planId, planHash)
      if (peeked) peeked.connectionIds.forEach(add)
    } else if (tool === 'ops_module_apply') {
      const peeked = peekers?.peekModulePlan?.(planId, planHash)
      if (peeked?.connectionId) add(peeked.connectionId)
      if (peeked?.connectionIds) peeked.connectionIds.forEach(add)
    }
  }

  if (tool === 'ops_release_deploy' || tool === 'ops_release_rollback') {
    const appId = asString(params.applicationId)
    if (appId) {
      const apps = await listReleaseApplications().catch(() => [])
      const found = apps.find((a) => a.id === appId)
      if (found) add(found.connectionId)
    }
  } else if (tool === 'ops_release_promote') {
    const targetAppId = asString(params.targetApplicationId)
    const sourceReleaseId = asString(params.sourceReleaseId)
    if (targetAppId) {
      const apps = await listReleaseApplications().catch(() => [])
      const found = apps.find((a) => a.id === targetAppId)
      if (found) add(found.connectionId)
    }
    if (sourceReleaseId) {
      const rel = await getRelease(sourceReleaseId).catch(() => null)
      if (rel) add(rel.connectionId)
    }
  } else if (tool === 'ops_release_batch' && Array.isArray(params.items)) {
    const apps = await listReleaseApplications().catch(() => [])
    for (const raw of params.items) {
      if (!raw || typeof raw !== 'object') continue
      const appId = asString((raw as Record<string, unknown>).applicationId)
      const found = appId ? apps.find((a) => a.id === appId) : undefined
      if (found) add(found.connectionId)
    }
  } else if (tool === 'ops_fault_recover') {
    const eventId = asString(params.eventId)
    if (eventId) {
      const detail = await getFaultEventDetail(eventId).catch(() => null)
      if (detail) add(detail.connectionId)
    }
  } else if (tool === 'ops_ssh_run_script' && asString(params.scriptId) && !asString(params.connectionId)) {
    const saved = await readScript(asString(params.scriptId)!).catch(() => null)
    if (saved) add(saved.connectionId)
  }

  return [...ids]
}

export async function runToolAdapter(
  tool: string,
  params: Record<string, unknown>,
  connections: Map<string, StoredConnection>,
  connectionIds: readonly string[],
  ctx: ChangePreviewContext,
  evidenceRef: string
): Promise<AdapterOutput> {
  const primaryId = connectionIds[0]
  const conn = primaryId ? connections.get(primaryId) : undefined
  const fullRev = conn
    ? fullConnectionRevision(conn)
    : connectionIds.map((id) => `${id}:${ctx.scopeRevision(id) ?? ''}`).join('|')

  // ── 1. ops_sftp_write（P4：本地先校扩展名白名单、64 KiB 上限与 sensitiveText，再发远端 SSH） ──
  if (tool === 'ops_sftp_write') {
    const path = asString(params.remotePath) ?? ''
    const content = typeof params.content === 'string' ? params.content : ''
    if (!primaryId || !path) {
      throw new Error('缺少 remotePath 或 connectionId')
    }
    const localConflicts: ChangeConflict[] = []
    if (!SFTP_ALLOWED_PATH.test(path) || sensitiveText(path)) {
      localConflicts.push(
        buildConflict(
          'file_conflict',
          `路径 ${path} 不在允许的普通文本绝对路径白名单内或含敏感名称`,
          '仅允许 home 内 .log/.conf/.txt/.ini/.properties/.json/.yaml/.yml 非敏感普通文本绝对路径',
          { target: path }
        )
      )
    }
    if (Buffer.byteLength(content, 'utf8') > 65536) {
      localConflicts.push(
        buildConflict('file_conflict', `写入内容超过 64 KiB 上限`, '请缩减文件内容至 64 KiB 以内后重试', { target: path })
      )
    }
    if (sensitiveText(content)) {
      localConflicts.push(
        buildConflict('precondition_failed', '写入内容包含疑似敏感凭据信息，已本地拦截', '请移除明文密码、私钥或 Token 后重试', {
          target: path
        })
      )
    }
    if (localConflicts.length > 0) {
      return {
        source: 'dry_run_135',
        operationKind: 'edit',
        target: baseTarget('host_file', conn, { resourceId: path, paths: [path] }),
        fullTargetRevision: fullRev,
        expiresAt: Date.now() + 120_000,
        intentSummary: `向 ${conn?.name ?? primaryId} 写入文件 ${path}（本地安全校验未通过）`,
        changes: [],
        diffs: [],
        packageChanges: [],
        affectedServices: [],
        idempotency: { checked: false, alreadySatisfied: false, confidence: 'not_applicable', reason: '本地路径或内容安全校验未通过' },
        conflicts: localConflicts,
        verification: { mode: 'manual', checks: [] },
        rollback: { supported: false, automatic: false, backupWillBeCreated: false, summary: '已本地阻断，未接触远端主机' },
        warnings: [],
        observedBaselineDigest: sha256Hex([path, 'local_blocked']),
        expectedStateDigest: sha256Hex(content)
      }
    }

    const guard = makeDefaultGuard(ctx, primaryId)
    const result = await maintainHost(primaryId, { op: 'diff', path, content }, guard)
    const before = String(result.data.before ?? 'absent')
    const after = String(result.data.after ?? sha256Hex(content))
    const diff = typeof result.data.diff === 'string' ? result.data.diff : ''
    const backup = Boolean(result.data.backup)
    const same = before === after
    return {
      source: 'dry_run_135',
      operationKind: 'edit',
      target: baseTarget('host_file', conn, { resourceId: path, paths: [path] }),
      fullTargetRevision: fullRev,
      expiresAt: Date.now() + 120_000,
      intentSummary: same ? `检查 ${path} 内容已与目标一致，无需写入` : `向 ${conn?.name ?? primaryId} 写入文件 ${path}`,
      changes: same ? ['文件内容哈希已与期望完全一致，无需写入'] : [backup ? `覆盖前备份原文件 ${path} 并校验写后哈希` : `新建 0600 文件 ${path} 并校验写后哈希`],
      diffs: [{
        kind: 'file',
        target: path,
        operation: same ? 'unchanged' : before === 'absent' ? 'create' : 'update',
        beforeHash: before,
        afterHash: after,
        ...(diff ? { unifiedDiff: diff } : { contentPreview: content }),
        truncated: false,
        untrusted: true
      }],
      packageChanges: [],
      affectedServices: [],
      idempotency: {
        checked: true,
        alreadySatisfied: same,
        confidence: 'exact',
        reason: same ? '目标文件内容 SHA-256 与期望完全一致，无需写入' : '目标文件不存在或内容有差异，需要写入',
        observedDigest: before,
        expectedDigest: after,
        evidenceRef: result.evidenceRef
      },
      conflicts: [],
      verification: { mode: 'automated', checks: ['写后回读文件并核对 SHA-256 哈希一致'] },
      rollback: {
        supported: backup,
        automatic: false,
        backupWillBeCreated: backup,
        summary: backup ? '覆盖前保留原文件备份，可通过 ops_file_restore 审批恢复' : '新建文件不支持自动回滚，撤销需人工核对后移除'
      },
      warnings: [],
      observedBaselineDigest: before,
      expectedStateDigest: after
    }
  }

  // ── 2. ops_file_apply ──
  if (tool === 'ops_file_apply') {
    const planId = asString(params.planId) ?? ''
    const planHash = asString(params.planHash) ?? ''
    const peeked = planId && planHash ? ctx.peekers?.peekMaintenancePlan?.(planId, planHash, 'ops_file_apply') ?? null : null
    if (!peeked) {
      throw new Error('文件变更计划不存在、已过期或哈希不匹配，请先调用 ops_file_diff 生成计划')
    }
    const before = String(peeked.before ?? 'absent')
    const after = String(peeked.after ?? '')
    const same = Boolean(peeked.unchanged) || (before !== 'absent' && before === after)
    const filePath = peeked.target ?? '未知路径'
    return {
      source: 'dry_run_135',
      operationKind: 'edit',
      target: baseTarget('host_file', conn, { resourceId: filePath, paths: [filePath] }),
      fullTargetRevision: fullRev,
      domainPlanId: peeked.planId,
      domainPlanHash: peeked.planHash,
      expiresAt: peeked.expiresAt,
      intentSummary: same ? `文件 ${filePath} 已与计划目标一致，无需应用` : `按已预检计划更新文件 ${filePath}`,
      changes: same ? ['目标文件内容已一致，无需变更'] : [peeked.impact ?? `按计划 ${planId} 更新 ${filePath}`],
      diffs: [{
        kind: /\.(?:json|ya?ml|conf|ini|properties)$/i.test(filePath) ? 'config' : 'file',
        target: filePath,
        operation: same ? 'unchanged' : before === 'absent' ? 'create' : 'update',
        beforeHash: before,
        afterHash: after || undefined,
        ...(peeked.diff ? { unifiedDiff: peeked.diff } : {}),
        truncated: false,
        untrusted: true
      }],
      packageChanges: [],
      affectedServices: [],
      idempotency: {
        checked: true,
        alreadySatisfied: same,
        confidence: 'exact',
        reason: same ? '文件现状哈希已等于计划目标哈希，无需写入' : '文件现状与计划目标存在差异',
        observedDigest: before,
        expectedDigest: after,
        evidenceRef
      },
      conflicts: [],
      verification: { mode: 'automated', checks: ['写后回读文件哈希与计划 after 一致'] },
      rollback: {
        supported: Boolean(peeked.backup),
        automatic: false,
        backupWillBeCreated: Boolean(peeked.backup),
        summary: peeked.backup ? '覆盖前备份原文件，可凭回执调用 ops_file_restore 审批恢复' : '新建文件撤销需人工移除'
      },
      warnings: [],
      observedBaselineDigest: before,
      expectedStateDigest: after || peeked.planHash
    }
  }

  // ── 3. ops_file_restore ──
  if (tool === 'ops_file_restore') {
    const filePath = asString(params.path) ?? ''
    const before = asString(params.before) ?? ''
    const after = asString(params.after) ?? ''
    if (!primaryId || !filePath || !isSha256Hex(before) || !isSha256Hex(after)) {
      throw new Error('恢复参数 path / before / after 无效')
    }
    const guard = makeDefaultGuard(ctx, primaryId)
    const readRes = await maintainHost(primaryId, { op: 'read', path: filePath }, guard)
    const currentHash = asString(readRes.data.before) ?? asString(readRes.data.hash) ?? asString(readRes.data.sha256) ?? ''
    if (currentHash && currentHash === before) {
      return {
        source: 'dry_run_135',
        operationKind: 'edit',
        target: baseTarget('host_file', conn, { resourceId: filePath, paths: [filePath] }),
        fullTargetRevision: fullRev,
        expiresAt: Date.now() + 120_000,
        intentSummary: `文件 ${filePath} 当前哈希已等于目标恢复版本，无需恢复`,
        changes: ['当前文件内容已与恢复目标哈希一致，无需变更'],
        diffs: [{ kind: 'file', target: filePath, operation: 'unchanged', beforeHash: currentHash, afterHash: before, truncated: false, untrusted: true }],
        packageChanges: [],
        affectedServices: [],
        idempotency: {
          checked: true,
          alreadySatisfied: true,
          confidence: 'exact',
          reason: '目标文件当前 SHA-256 已等于目标恢复哈希，无需覆写',
          observedDigest: currentHash,
          expectedDigest: before,
          evidenceRef: readRes.evidenceRef
        },
        conflicts: [],
        verification: { mode: 'automated', checks: ['当前文件哈希已与恢复目标一致'] },
        rollback: { supported: true, automatic: false, backupWillBeCreated: false, summary: '当前无需恢复操作' },
        warnings: [],
        observedBaselineDigest: currentHash,
        expectedStateDigest: before
      }
    }
    const restoreRes = await maintainHost(primaryId, { op: 'restore', path: filePath, before, after }, guard)
    const hasBackup = restoreRes.data.backup === true
    const conflicts: ChangeConflict[] = []
    if (!hasBackup || restoreRes.data.before !== after || restoreRes.data.after !== before) {
      conflicts.push(
        buildConflict('file_conflict', `文件 ${filePath} 备份缺失或当前哈希与原回执不匹配`, '请先只读检查文件现存版本与备份目录后再决定是否人工恢复', {
          target: filePath
        })
      )
    }
    return {
      source: 'dry_run_135',
      operationKind: 'edit',
      target: baseTarget('host_file', conn, { resourceId: filePath, paths: [filePath] }),
      fullTargetRevision: fullRev,
      expiresAt: Date.now() + 120_000,
      intentSummary: `从备份恢复文件 ${filePath}`,
      changes: [`将 ${filePath} 恢复至哈希 ${before.slice(0, 12)}`],
      diffs: [{
        kind: 'file',
        target: filePath,
        operation: 'replace',
        beforeHash: currentHash || after,
        afterHash: before,
        ...(typeof restoreRes.data.diff === 'string' ? { unifiedDiff: restoreRes.data.diff } : {}),
        truncated: false,
        untrusted: true
      }],
      packageChanges: [],
      affectedServices: [],
      idempotency: {
        checked: true,
        alreadySatisfied: false,
        confidence: 'exact',
        reason: '当前文件哈希与目标恢复版本不一致，需要恢复',
        observedDigest: currentHash || after,
        expectedDigest: before,
        evidenceRef: restoreRes.evidenceRef
      },
      conflicts,
      verification: { mode: 'automated', checks: ['恢复后回读文件 SHA-256 核对等于 before'] },
      rollback: { supported: true, automatic: false, backupWillBeCreated: true, summary: '恢复前保留当前文件快照，可二次核对回退' },
      warnings: [],
      observedBaselineDigest: currentHash || after,
      expectedStateDigest: before
    }
  }

  // ── 4. ops_host_change_apply ──
  if (tool === 'ops_host_change_apply') {
    const planId = asString(params.planId) ?? ''
    const planHash = asString(params.planHash) ?? ''
    const peeked = planId && planHash ? ctx.peekers?.peekMaintenancePlan?.(planId, planHash, 'ops_host_change_apply') ?? null : null
    if (!peeked) {
      throw new Error('主机维护计划不存在、已过期或哈希不匹配，请先调用 ops_host_change_plan 生成计划')
    }
    const action = peeked.target ?? peeked.action ?? 'host_change'
    const noop = action === 'flush_dns' && peeked.flushNeeded === false
    const packageChanges: ChangePackageDelta[] =
      action === 'install' && peeked.packageName
        ? [{ manager: 'apt', name: peeked.packageName, action: 'install', currentVersion: null, targetVersion: peeked.packageVersion ?? null }]
        : []
    const affectedServices: ChangeAffectedService[] =
      action === 'reload_nginx'
        ? [{ name: 'nginx.service', kind: 'systemd', currentState: 'active', expectedImpact: 'reload', mayInterruptTraffic: true }]
        : action === 'flush_dns'
          ? [{ name: 'systemd-resolved', kind: 'systemd', expectedImpact: 'config_change', mayInterruptTraffic: false }]
          : []
    return {
      source: 'dry_run_135',
      operationKind: 'execute',
      target: baseTarget(action === 'install' ? 'host_package' : 'host_service', conn, { resourceId: peeked.packageName ?? action }),
      fullTargetRevision: fullRev,
      domainPlanId: peeked.planId,
      domainPlanHash: peeked.planHash,
      expiresAt: peeked.expiresAt,
      intentSummary: noop ? '本机 DNS 缓存当前无需刷新' : `在 ${conn?.name ?? primaryId} 执行主机维护：${action}`,
      changes: noop ? ['DNS 缓存当前为空或无需刷新'] : [peeked.impact ?? `执行主机维护动作 ${action}`],
      diffs: [],
      packageChanges,
      affectedServices,
      idempotency: {
        checked: true,
        alreadySatisfied: noop,
        confidence: action === 'flush_dns' ? 'exact' : 'not_applicable',
        reason: noop ? 'systemd-resolved 探测无需刷新缓存' : `主机维护动作 ${action} 需要执行`,
        observedDigest: sha256Hex(peeked.before ?? action),
        expectedDigest: sha256Hex(peeked.after ?? action),
        evidenceRef
      },
      conflicts: [],
      verification: { mode: 'automated', checks: ['执行后复核包版本 / nginx 主进程 / DNS 缓存状态'] },
      rollback: { supported: false, automatic: false, backupWillBeCreated: false, summary: peeked.impact ?? '主机维护变更不自动回滚，异常时请人工核对' },
      warnings: action === 'reload_nginx' ? ['重载 nginx 可能短暂影响活跃连接'] : [],
      observedBaselineDigest: sha256Hex(peeked.before ?? action),
      expectedStateDigest: sha256Hex(peeked.after ?? peeked.planHash)
    }
  }

  // ── 5. ops_service_action（建议 #1：try...finally 释放预览） ──
  if (tool === 'ops_service_action') {
    const unit = asString(params.unit) ?? ''
    const action = asString(params.action) ?? ''
    if (!primaryId || !unit || !['start', 'stop', 'restart', 'reload'].includes(action)) {
      throw new Error('服务操作参数 connectionId / unit / action 无效')
    }
    if (
      !/^[a-zA-Z0-9][a-zA-Z0-9_@-]*(?:\.service)?$/.test(unit) ||
      /^(?:ssh|sshd|network|networking|NetworkManager|systemd[^.]*|dbus|firewalld|ufw|nftables|iptables)(?:@|\.|$)/i.test(unit)
    ) {
      return {
        source: 'dry_run_135',
        operationKind: 'execute',
        target: baseTarget('host_service', conn, { resourceId: unit }),
        fullTargetRevision: fullRev,
        intentSummary: `对服务 ${unit} 执行 ${action}`,
        changes: [],
        diffs: [],
        packageChanges: [],
        affectedServices: [{ name: unit, kind: 'systemd', expectedImpact: 'restart', mayInterruptTraffic: true }],
        idempotency: { checked: false, alreadySatisfied: false, confidence: 'not_applicable', reason: '关键系统服务受保护，拒绝操作' },
        conflicts: [buildConflict('precondition_failed', `拒绝操作关键服务或非普通服务单元：${unit}`, '关键系统服务禁止由 Agent 自动变更，请在人工维护窗口处理', { target: unit })],
        verification: { mode: 'manual', checks: [] },
        rollback: { supported: false, automatic: false, backupWillBeCreated: false, summary: '已拒绝执行' },
        warnings: [],
        observedBaselineDigest: sha256Hex([unit, 'blocked']),
        expectedStateDigest: sha256Hex([unit, action])
      }
    }
    const preview = await prepareServiceAction(
      { connectionId: primaryId, unit, action: action as 'start' | 'stop' | 'restart' | 'reload' },
      { origin: 'agent', revision: ctx.scopeRevision(primaryId) }
    )
    try {
      const noop =
        (action === 'start' && preview.currentState === 'active') ||
        (action === 'stop' && preview.currentState === 'inactive')
      const impact = action === 'stop' ? 'stop' : action === 'reload' ? 'reload' : action === 'restart' ? 'restart' : 'none'
      return {
        source: 'dry_run_135',
        operationKind: 'execute',
        target: baseTarget('host_service', conn, { resourceId: preview.unit }),
        fullTargetRevision: fullRev,
        expiresAt: Date.parse(preview.expiresAt),
        intentSummary: noop ? `服务 ${preview.unit} 已处于 ${preview.currentState} 状态，无需 ${action}` : `在 ${preview.connectionName} 对服务 ${preview.unit} 执行 ${action}`,
        changes: noop ? [`服务 ${preview.unit} 已满足目标态（${preview.currentState}）`] : [`执行 systemctl ${action} ${preview.unit}（当前状态：${preview.currentState}）`],
        diffs: [],
        packageChanges: [],
        affectedServices: [{
          name: preview.unit,
          kind: 'systemd',
          currentState: preview.currentState,
          expectedImpact: noop ? 'none' : impact,
          mayInterruptTraffic: !noop && (action === 'stop' || action === 'restart' || action === 'reload')
        }],
        idempotency: {
          checked: true,
          alreadySatisfied: noop,
          confidence: action === 'start' || action === 'stop' ? 'exact' : 'not_applicable',
          reason: noop ? `服务 ${preview.unit} 当前已为 ${preview.currentState}，无需变更` : `服务当前为 ${preview.currentState}，需执行 ${action}`,
          observedDigest: sha256Hex([preview.unit, preview.currentState]),
          expectedDigest: sha256Hex([preview.unit, action === 'stop' ? 'inactive' : 'active']),
          evidenceRef: `service:${preview.previewId}`
        },
        conflicts: [],
        verification: { mode: 'automated', checks: [`操作后复核 systemctl is-active ${preview.unit}`] },
        rollback: {
          supported: true,
          automatic: false,
          backupWillBeCreated: false,
          summary: `仅操作服务运行态不改单元文件；异常时可按原状态（${preview.currentState}）重新审批恢复`
        },
        warnings: !noop && action !== 'start' ? ['可能造成服务中断，请核对维护窗口'] : [],
        observedBaselineDigest: sha256Hex([preview.unit, preview.currentState]),
        expectedStateDigest: sha256Hex([preview.unit, action])
      }
    } finally {
      releaseServiceActionPreview(preview.previewId)
    }
  }

  // ── 6. ops_docker_action（建议 #1：try...finally 释放预览） ──
  if (tool === 'ops_docker_action') {
    const containerId = asString(params.containerId) ?? ''
    const action = asString(params.action) ?? ''
    if (!primaryId || !containerId || !['start', 'stop', 'restart'].includes(action)) {
      throw new Error('容器操作参数 connectionId / containerId / action 无效')
    }
    const preview = await prepareDockerAction(
      { connectionId: primaryId, containerId, action: action as 'start' | 'stop' | 'restart' },
      { origin: 'agent' }
    )
    try {
      const state = peekDockerActionState(preview.previewId) ?? 'unknown'
      const noop =
        (action === 'start' && state === 'running') ||
        (action === 'stop' && (state === 'exited' || state === 'created'))
      return {
        source: 'dry_run_135',
        operationKind: 'execute',
        target: baseTarget('docker_container', conn, { resourceId: `${preview.containerName} (${preview.containerId.slice(0, 12)})` }),
        fullTargetRevision: fullRev,
        expiresAt: Date.parse(preview.expiresAt),
        intentSummary: noop ? `容器 ${preview.containerName} 当前已为 ${state}，无需 ${action}` : `在 ${preview.connectionName} 对容器 ${preview.containerName} 执行 ${action}`,
        changes: noop ? [`容器 ${preview.containerName} 已处于目标态（${state}）`] : [`执行 docker ${action} ${preview.containerName}（当前状态：${state}）`],
        diffs: [],
        packageChanges: [],
        affectedServices: [{
          name: preview.containerName,
          kind: 'container',
          currentState: state,
          expectedImpact: noop ? 'none' : action === 'stop' ? 'stop' : action === 'restart' ? 'restart' : 'none',
          mayInterruptTraffic: !noop && action !== 'start'
        }],
        idempotency: {
          checked: true,
          alreadySatisfied: noop,
          confidence: (action === 'start' || action === 'stop') && state !== 'unknown' ? 'exact' : 'not_applicable',
          reason: noop ? `容器 ${preview.containerName} 当前已为 ${state}，无需重复 ${action}` : `容器当前为 ${state}，需执行 ${action}`,
          observedDigest: sha256Hex([preview.containerId, state]),
          expectedDigest: sha256Hex([preview.containerId, action === 'stop' ? 'exited' : 'running']),
          evidenceRef: `docker:${preview.previewId}`
        },
        conflicts: [],
        verification: { mode: 'automated', checks: ['执行后复核容器运行状态'] },
        rollback: {
          supported: true,
          automatic: false,
          backupWillBeCreated: false,
          summary: `仅改变容器运行态不删除容器；异常时可按原状态（${state}）审批恢复`
        },
        warnings: !noop && action !== 'start' ? ['停止或重启容器可能中断业务流量'] : [],
        observedBaselineDigest: sha256Hex([preview.containerId, state]),
        expectedStateDigest: sha256Hex([preview.containerId, action])
      }
    } finally {
      releaseDockerActionPreview(preview.previewId)
    }
  }

  // ── 7. ops_ssh_run_script（P4 + 建议 #1：prepareScriptRun 后在 try...finally 统一执行 assertAgentScript，覆盖 scriptId） ──
  if (tool === 'ops_ssh_run_script') {
    const scriptId = asString(params.scriptId)
    const content = asString(params.content)
    if (!primaryId || (scriptId ? 1 : 0) + (content ? 1 : 0) !== 1) {
      throw new Error('scriptId 与 content 必须二选一且需指定 connectionId')
    }
    const args = Array.isArray(params.args) ? params.args.filter((a): a is string => typeof a === 'string') : []
    const definition = content
      ? {
          name: asString(params.name) ?? '临时脚本',
          connectionId: primaryId,
          interpreter: (asString(params.interpreter) ?? 'bash') as 'bash' | 'sh' | 'python3',
          content,
          args,
          workdir: asString(params.workdir) ?? '',
          timeoutMs: asNumber(params.timeoutMs) ?? 60_000
        }
      : undefined
    const verifyObj =
      params.verify && typeof params.verify === 'object'
        ? {
            interpreter: (asString((params.verify as Record<string, unknown>).interpreter) ?? 'bash') as 'bash' | 'sh' | 'python3',
            content: asString((params.verify as Record<string, unknown>).content) ?? '',
            timeoutMs: asNumber((params.verify as Record<string, unknown>).timeoutMs) ?? 30_000
          }
        : undefined

    const preview = await prepareScriptRun(
      {
        origin: 'agent',
        ...(scriptId ? { scriptId } : { definition: definition! }),
        ...(verifyObj?.content ? { verify: verifyObj } : {})
      },
      { connectionId: primaryId, revision: ctx.scopeRevision(primaryId) ?? conn?.updatedAt ?? '' }
    )
    try {
      const conflicts: ChangeConflict[] = []
      try {
        assertAgentScript([preview.scriptName, preview.content, preview.workdir, ...preview.args, preview.verify?.content ?? ''])
      } catch (cause) {
        conflicts.push(
          buildConflict('precondition_failed', errorMessage(cause), '请移除受限命令/敏感信息，或改用专用受控工具', {
            target: preview.scriptName
          })
        )
      }
      return {
        source: 'dry_run_135',
        operationKind: 'execute',
        target: baseTarget('host_script', conn, { resourceId: preview.scriptName, workdir: preview.workdir || 'home' }),
        fullTargetRevision: fullRev,
        expiresAt: Date.parse(preview.expiresAt),
        intentSummary: `在 ${preview.connectionName} 执行 ${preview.interpreter} 脚本「${preview.scriptName}」`,
        changes:
          conflicts.length > 0
            ? ['脚本未通过前置安全检查']
            : [
                `解释器：${preview.interpreter}，工作目录：${preview.workdir || 'home'}，超时 ${Math.round(preview.timeoutMs / 1000)}s`,
                `内容哈希：${preview.contentHash.slice(0, 12)}`
              ],
        diffs: [{
          kind: 'script',
          target: preview.scriptName,
          operation: 'execute',
          afterHash: preview.contentHash,
          contentPreview: preview.content,
          truncated: false,
          untrusted: true
        }],
        packageChanges: [],
        affectedServices: [],
        idempotency: {
          checked: false,
          alreadySatisfied: false,
          confidence: 'not_applicable',
          reason: '通用 SSH 脚本默认非幂等，需人工审批确认',
          observedDigest: sha256Hex([primaryId, preview.contentHash]),
          expectedDigest: preview.contentHash,
          evidenceRef
        },
        conflicts,
        verification: {
          mode: preview.verify ? 'automated' : 'manual',
          checks: preview.verify ? [`主脚本成功后执行 ${preview.verify.interpreter} 验证脚本`] : ['退出码 0 不代表目标达成，请结合输出人工复验'],
          timeoutSec: Math.round(preview.timeoutMs / 1000)
        },
        rollback: { supported: false, automatic: false, backupWillBeCreated: false, summary: '通用脚本无法自动回滚，请逐行审阅后再授权' },
        warnings: ['通用脚本无法自动回滚'],
        observedBaselineDigest: sha256Hex([primaryId, preview.contentHash]),
        expectedStateDigest: preview.contentHash
      }
    } finally {
      releaseScriptPreview(preview.previewId)
    }
  }

  // ── 8. ops_storage_cleanup（先校验归属/非受保护/非软链再判 noop + try...finally 释放预览） ──
  if (tool === 'ops_storage_cleanup') {
    const roots = Array.isArray(params.roots) ? params.roots.filter((r): r is string => typeof r === 'string') : []
    const paths = Array.isArray(params.paths) ? params.paths.filter((p): p is string => typeof p === 'string') : []
    if (!primaryId || roots.length === 0 || paths.length === 0) {
      throw new Error('缺少 connectionId / roots / paths')
    }
    try {
      normalizeStorageCleanupInput({ connectionId: primaryId, roots, paths })
    } catch (cause) {
      return {
        source: 'dry_run_135',
        operationKind: 'delete',
        target: baseTarget('host_storage', conn, { resourceId: roots.join(', '), paths }),
        fullTargetRevision: fullRev,
        intentSummary: `清理 ${conn?.name ?? primaryId} 上的 ${paths.length} 个文件`,
        changes: [],
        diffs: [],
        packageChanges: [],
        affectedServices: [],
        idempotency: { checked: false, alreadySatisfied: false, confidence: 'not_applicable', reason: '路径归属或受保护路径校验未通过' },
        conflicts: [buildConflict('file_conflict', errorMessage(cause), '所有待清理路径必须位于扫描 roots 内且不为受保护系统路径', { target: paths[0] })],
        verification: { mode: 'manual', checks: [] },
        rollback: { supported: false, automatic: false, backupWillBeCreated: false, summary: '删除不可自动恢复，已阻断' },
        warnings: [],
        observedBaselineDigest: sha256Hex([roots, paths, 'invalid']),
        expectedStateDigest: sha256Hex([roots, paths])
      }
    }
    const preview = await prepareStorageCleanup(
      {
        connectionId: primaryId,
        roots,
        paths,
        ...(asNumber(params.maxDepth) !== undefined ? { maxDepth: asNumber(params.maxDepth) } : {}),
        ...(asNumber(params.activeMinutes) !== undefined ? { activeMinutes: asNumber(params.activeMinutes) } : {}),
        ...(asNumber(params.growthDays) !== undefined ? { growthDays: asNumber(params.growthDays) } : {}),
        ...(asNumber(params.logRetentionDays) !== undefined ? { logRetentionDays: asNumber(params.logRetentionDays) } : {}),
        ...(asNumber(params.archiveRetentionDays) !== undefined ? { archiveRetentionDays: asNumber(params.archiveRetentionDays) } : {}),
        ...(asNumber(params.largeFileMb) !== undefined ? { largeFileMb: asNumber(params.largeFileMb) } : {}),
        ...(asNumber(params.largeFileAgeDays) !== undefined ? { largeFileAgeDays: asNumber(params.largeFileAgeDays) } : {})
      },
      { origin: 'agent', scope: ctx.scope }
    )
    try {
      const isAbsentReason = (reason: string) => /不存在|已删除|missing|not found|ENOENT/i.test(reason)
      const securityRejected = preview.rejected.filter((item) => !isAbsentReason(item.reason))
      const allAbsent = preview.targets.length === 0 && preview.rejected.length > 0 && securityRejected.length === 0
      const conflicts: ChangeConflict[] = securityRejected.map((item) =>
        buildConflict('file_conflict', `${item.path}：${item.reason}`, '请移除活跃文件、软链接或受保护路径后重新预演', {
          target: item.path
        })
      )
      return {
        source: 'dry_run_135',
        operationKind: 'delete',
        target: baseTarget('host_storage', conn, { resourceId: `${preview.targets.length} 个待清理文件`, paths: preview.targets.map((t) => t.path) }),
        fullTargetRevision: fullRev,
        expiresAt: Date.parse(preview.expiresAt),
        intentSummary: allAbsent ? `所有已校验目标文件均已不存在，无需清理` : `不可逆清理 ${preview.connectionName} 上 ${preview.targets.length} 个文件`,
        changes: allAbsent
          ? ['已通过归属与安全校验，目标文件均已不存在，无需清理']
          : [`拟清理 ${preview.targets.length} 个文件，预计释放 ${preview.totalBytes} 字节`],
        diffs: preview.script
          ? [{ kind: 'script', target: roots.join(', '), operation: 'delete', contentPreview: preview.script, truncated: false, untrusted: true }]
          : [],
        packageChanges: [],
        affectedServices: [],
        idempotency: {
          checked: true,
          alreadySatisfied: allAbsent && conflicts.length === 0,
          confidence: allAbsent && conflicts.length === 0 ? 'exact' : 'not_applicable',
          reason: allAbsent && conflicts.length === 0 ? '全部合法候选文件已不存在，无需清理' : `尚有 ${preview.targets.length} 个文件待清理或存在冲突`,
          observedDigest: sha256Hex(preview.targets.map((t) => [t.path, t.size])),
          expectedDigest: sha256Hex([]),
          evidenceRef: `storage:${preview.cleanupId}`
        },
        conflicts,
        verification: { mode: 'automated', checks: ['清理后重新扫描目录并核对删除、跳过与释放字节数'] },
        rollback: { supported: false, automatic: false, backupWillBeCreated: false, summary: '文件删除不可自动恢复，请确认备份与维护窗口' },
        warnings: ['文件清理不可逆，请确认已完成必要备份'],
        observedBaselineDigest: sha256Hex(preview.targets.map((t) => [t.path, t.size])),
        expectedStateDigest: sha256Hex([roots, paths, 'deleted'])
      }
    } finally {
      releaseStorageCleanupPreview(preview.cleanupId)
    }
  }

  // ── 9. ops_env_init_apply ──
  if (tool === 'ops_env_init_apply') {
    const planId = asString(params.planId) ?? ''
    const planHash = asString(params.planHash) ?? ''
    const peeked = planId && planHash ? peekDeploymentPlan(planId, planHash) : null
    if (!peeked || peeked.plan.kind !== 'docker-init') {
      throw new Error('Docker 初始化计划不存在、已过期或哈希不匹配，请先调用 ops_env_init_plan')
    }
    const noop = peeked.dockerInitSatisfied === true
    const pkgs: ChangePackageDelta[] = (peeked.dockerInitPackages ?? []).map((name) => ({
      manager: 'apt',
      name,
      action: 'install',
      currentVersion: null,
      targetVersion: null
    }))
    return {
      source: 'dry_run_135',
      operationKind: 'execute',
      target: baseTarget('docker_env', conn, { resourceId: 'docker.service' }),
      fullTargetRevision: peeked.targetRevision,
      domainPlanId: peeked.plan.planId,
      domainPlanHash: peeked.plan.planHash,
      expiresAt: peeked.plan.expiresAt,
      intentSummary: noop ? 'Docker 环境与配置均已满足，无需初始化' : `在 ${peeked.plan.connectionName} 初始化 Docker CE 环境`,
      changes: peeked.plan.changes,
      diffs: peeked.dockerInitDaemonChanged
        ? [{ kind: 'config', target: '/etc/docker/daemon.json', operation: 'update', truncated: false, untrusted: true }]
        : [],
      packageChanges: pkgs,
      affectedServices: [{ name: 'docker.service', kind: 'systemd', expectedImpact: noop ? 'none' : 'restart', mayInterruptTraffic: Boolean(peeked.dockerInitDaemonChanged) }],
      idempotency: {
        checked: true,
        alreadySatisfied: noop,
        confidence: 'exact',
        reason: noop ? 'Docker 组件、daemon.json 配置及服务状态均已满足，无需变更' : '需安装缺失组件或更新 Docker 配置/服务状态',
        observedDigest: sha256Hex([peeked.dockerInitPackages, peeked.dockerInitDaemonChanged]),
        expectedDigest: sha256Hex([[], false]),
        evidenceRef
      },
      conflicts: [],
      verification: { mode: 'automated', checks: ['验证 dockerd 服务、Docker Engine 及 Compose 可用性'] },
      rollback: { supported: true, automatic: true, backupWillBeCreated: Boolean(peeked.dockerInitDaemonChanged), summary: peeked.plan.rollback },
      warnings: peeked.dockerInitDaemonChanged ? ['合并 daemon.json 并重启 Docker 可能中断已有容器'] : [],
      observedBaselineDigest: sha256Hex([peeked.dockerInitPackages, peeked.dockerInitDaemonChanged]),
      expectedStateDigest: peeked.plan.planHash
    }
  }

  // ── 10. ops_deploy_execute ──
  if (tool === 'ops_deploy_execute') {
    const planId = asString(params.planId) ?? ''
    const planHash = asString(params.planHash) ?? ''
    const peeked = planId && planHash ? peekDeploymentPlan(planId, planHash) : null
    if (!peeked || peeked.plan.kind !== 'compose') {
      throw new Error('Compose 部署计划不存在、已过期或哈希不匹配，请先调用 ops_deploy_plan')
    }
    return {
      source: 'dry_run_135',
      operationKind: 'execute',
      target: baseTarget('docker_compose', conn, { resourceId: `${peeked.plan.project} v${peeked.plan.version ?? 1}` }),
      fullTargetRevision: peeked.targetRevision,
      domainPlanId: peeked.plan.planId,
      domainPlanHash: peeked.plan.planHash,
      expiresAt: peeked.plan.expiresAt,
      intentSummary: `按计划部署 Compose 项目「${peeked.plan.project}」v${peeked.plan.version ?? 1}`,
      changes: peeked.plan.changes,
      diffs: peeked.composeContent
        ? [{ kind: 'compose', target: `${peeked.plan.project}/docker-compose.yml`, operation: 'replace', contentPreview: peeked.composeContent, truncated: false, untrusted: true }]
        : [],
      packageChanges: [],
      affectedServices: [{ name: peeked.plan.project ?? 'compose', kind: 'container', expectedImpact: 'recreate', mayInterruptTraffic: true }],
      idempotency: { checked: false, alreadySatisfied: false, confidence: 'not_applicable', reason: 'Compose 部署涉及容器重建与健康验证，需审批执行' },
      conflicts: [],
      verification: { mode: 'automated', checks: ['compose up 后等待容器与健康检查通过'] },
      rollback: { supported: peeked.hasRollback, automatic: peeked.hasRollback, backupWillBeCreated: true, summary: peeked.plan.rollback },
      warnings: ['可能重建容器并删除孤立容器'],
      observedBaselineDigest: sha256Hex([peeked.plan.project, peeked.plan.version]),
      expectedStateDigest: peeked.plan.planHash,
      includesRecovery: peeked.hasRollback
    }
  }

  // ── 11. ops_docker_deploy ──
  if (tool === 'ops_docker_deploy') {
    const project = asString(params.project) ?? ''
    const composeContent = typeof params.composeContent === 'string' ? params.composeContent : ''
    if (!primaryId || !project || !composeContent) {
      throw new Error('缺少 connectionId / project / composeContent')
    }
    assertComposeContent(composeContent)
    const envVars = Array.isArray(params.env) ? (params.env as Array<{ key: string; value: string }>) : []
    assertDeployEnv(envVars)
    const health = assertDeployHealth(params.health as Parameters<typeof assertDeployHealth>[0])
    const timeoutMs = assertDeployTimeout(asNumber(params.timeoutMs) ?? 300_000)
    const revision = ctx.scopeRevision(primaryId) ?? conn?.updatedAt ?? ''
    const report = await probeDeployHost({ connectionId: primaryId }, revision)
    const conflicts: ChangeConflict[] = report.blockers.map((blocker) =>
      buildConflict(
        /端口/.test(blocker) ? 'port_conflict' : 'precondition_failed',
        blocker,
        /端口/.test(blocker) ? '请调整暴露端口或确认占用进程归属' : '请先修复主机部署前置条件',
        { target: project }
      )
    )
    const version = await nextDeployVersion(primaryId, project)
    const hasRollback = params.rollbackVersion !== undefined && params.rollbackVersion !== null
    const contentDigest = deployContentHash({
      connectionId: primaryId,
      project,
      composeContent,
      env: envVars,
      health,
      timeoutMs,
      targetRevision: fullRev
    })
    return {
      source: 'dry_run_135',
      operationKind: 'execute',
      target: baseTarget('docker_compose', conn, { resourceId: `${project} v${version}` }),
      fullTargetRevision: fullRev,
      intentSummary: `在 ${conn?.name ?? primaryId} 部署 Compose 项目「${project}」v${version}`,
      changes: [
        `项目 ${project} v${version}，环境变量键：${envVars.map((v) => v.key).join(', ') || '无'}`,
        `健康检查：${health.type}${health.url ? ` ${health.url}` : ''}，超时 ${Math.round(timeoutMs / 1000)}s`
      ],
      diffs: [{ kind: 'compose', target: `${project}/docker-compose.yml`, operation: 'replace', afterHash: contentDigest, contentPreview: composeContent, truncated: false, untrusted: true }],
      packageChanges: [],
      affectedServices: [{ name: project, kind: 'container', expectedImpact: 'recreate', mayInterruptTraffic: true }],
      idempotency: { checked: false, alreadySatisfied: false, confidence: 'not_applicable', reason: 'Compose 部署需审批后校验端口、启动并验活' },
      conflicts,
      verification: { mode: 'automated', checks: [`按 ${health.type} 策略持续观察健康状态`], timeoutSec: Math.round(timeoutMs / 1000) },
      rollback: {
        supported: hasRollback,
        automatic: hasRollback,
        backupWillBeCreated: true,
        summary: hasRollback ? `健康失败后按授权回滚至 v${String(params.rollbackVersion)}` : '未授权自动回滚，失败后转人工核对'
      },
      warnings: ['可能重建容器并删除孤立容器'],
      observedBaselineDigest: sha256Hex([project, version]),
      expectedStateDigest: contentDigest,
      includesRecovery: hasRollback
    }
  }

  // ── 12. ops_deploy_rollback ──
  if (tool === 'ops_deploy_rollback') {
    const deployId = asString(params.deployId) ?? ''
    const rollbackVersion = asNumber(params.rollbackVersion)
    if (!primaryId || !deployId || rollbackVersion === undefined) {
      throw new Error('缺少 connectionId / deployId / rollbackVersion')
    }
    const source = await getDeployRecord(deployId)
    const conflicts: ChangeConflict[] = []
    if (!source || source.connectionId !== primaryId) {
      conflicts.push(buildConflict('precondition_failed', '待回滚部署记录不存在或不属于当前连接', '请先通过 ops_deploy_status 核对原部署编号', { target: deployId }))
    } else {
      if (source.status !== 'failed' || source.recovery?.status === 'rolled_back') {
        conflicts.push(buildConflict('resource_drift', `部署 ${deployId} 当前状态为 ${source.status}，不允许回滚`, '仅允许恢复同目标尚未恢复的最新失败部署', { target: deployId }))
      }
      const nextVer = await nextDeployVersion(primaryId, source.project)
      if (nextVer !== source.version + 1) {
        conflicts.push(buildConflict('resource_drift', `项目 ${source.project} 已存在更新版本，禁止回滚旧记录`, '请核对最新部署历史', { target: source.project }))
      }
      const prior = (await listDeployRecords(200, true)).find(
        (r) => r.connectionId === primaryId && r.project === source.project && r.version === rollbackVersion
      )
      const archive = prior ? await readComposeVersion(primaryId, source.project, rollbackVersion) : null
      if (!prior || prior.status !== 'succeeded' || prior.healthStatus !== 'passed' || !archive) {
        conflicts.push(buildConflict('precondition_failed', `目标回滚版本 v${rollbackVersion} 缺少已核验归档`, '请选择同项目已通过健康检查的历史版本', { target: `v${rollbackVersion}` }))
      }
    }
    return {
      source: 'dry_run_135',
      operationKind: 'execute',
      target: baseTarget('docker_compose', conn, { resourceId: `${source?.project ?? deployId} -> v${rollbackVersion}` }),
      fullTargetRevision: fullRev,
      intentSummary: `将失败部署 ${deployId} 回滚至已核验历史版本 v${rollbackVersion}`,
      changes: [`按归档恢复 Compose 项目至 v${rollbackVersion} 并重新验活`],
      diffs: [],
      packageChanges: [],
      affectedServices: [{ name: source?.project ?? deployId, kind: 'container', expectedImpact: 'recreate', mayInterruptTraffic: true }],
      idempotency: { checked: false, alreadySatisfied: false, confidence: 'not_applicable', reason: '回滚操作需单独审批确认' },
      conflicts,
      verification: { mode: 'automated', checks: ['恢复部署后执行健康检查'] },
      rollback: { supported: false, automatic: false, backupWillBeCreated: false, summary: '回滚本身失败后转人工接管，不恢复数据卷' },
      warnings: ['仅恢复 Compose 配置，不恢复数据卷内容'],
      observedBaselineDigest: sha256Hex([deployId, source?.status, source?.version]),
      expectedStateDigest: sha256Hex([deployId, rollbackVersion]),
      includesRecovery: true
    }
  }

  // ── 13. ops_create_inspection_plan ──
  if (tool === 'ops_create_inspection_plan') {
    const name = asString(params.name) ?? ''
    const templateId = asString(params.templateId) ?? ''
    const frequency = asString(params.frequency) ?? ''
    const time = asString(params.time) ?? ''
    const delivery = asString(params.delivery) ?? ''
    const weekday = asNumber(params.weekday)
    if (delivery !== 'workspace') throw new Error('当前仅支持工作台留存（delivery=workspace），不能外发')
    const template = findInspectionTemplate(templateId)
    if (!template) throw new Error('未知巡检模板')
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error('本机时间格式需为 HH:mm')
    const [hour, minute] = time.split(':').map(Number)
    const days = frequency === 'weekly' ? Number(weekday) % 7 : frequency === 'daily' ? '*' : '1-5'
    const normalized = normalizeTaskInput({
      name,
      templateId,
      connectionIds: [...connectionIds],
      cron: [minute, hour, '*', '*', days].join(' '),
      enabled: true,
      aiAnalysis: false,
      autoFault: false,
      catchUp: false,
      concurrency: 1,
      maxRetries: 0
    })
    const conflicts: ChangeConflict[] = []
    const envs = new Set<Environment>()
    for (const id of connectionIds) {
      const c = connections.get(id)
      if (!c) continue
      envs.add(c.env)
      if (c.type !== template.type) {
        conflicts.push(buildConflict('precondition_failed', `连接「${c.name}」类型（${c.type}）与模板 ${template.name} 不匹配`, '请按资源类型拆分巡检计划', { target: c.name }))
      }
    }
    if (envs.size > 1) {
      conflicts.push(buildConflict('precondition_failed', '不同环境的连接不能混入同一巡检计划', '请按环境（local/test/prod）分别创建计划'))
    }
    const existing = await readScheduledTasks()
    const sameName = existing.find((t) => t.name.trim() === normalized.name.trim())
    const sortedNewIds = [...normalized.connectionIds].sort().join(',')
    const exactMatch =
      sameName !== undefined &&
      sameName.templateId === normalized.templateId &&
      sameName.cron === normalized.cron &&
      sameName.enabled === true &&
      [...sameName.connectionIds].sort().join(',') === sortedNewIds
    if (sameName && !exactMatch) {
      conflicts.push(
        buildConflict(
          'name_conflict',
          `已存在同名巡检计划「${sameName.name}」，但模板、目标或周期不一致`,
          '请修改新计划名称，或先核查既有计划配置后再调整',
          { target: sameName.name }
        )
      )
    }
    const nextRun = previewCronExpression(normalized.cron).nextRuns[0]
    return {
      source: 'dry_run_135',
      operationKind: 'edit',
      target: baseTarget('inspection_plan', conn, { resourceId: normalized.name }),
      fullTargetRevision: connectionIds.map((id) => `${id}:${connections.get(id)?.updatedAt ?? ''}`).join('|'),
      intentSummary: exactMatch
        ? `定时巡检计划「${normalized.name}」已存在且配置一致，无需重复创建`
        : `创建并启用只读定时巡检计划「${normalized.name}」（${normalized.cron}）`,
      changes: exactMatch
        ? [`已有启用中的同配置计划 ${sameName!.id}（${normalized.cron}）`]
        : [
            `模板：${template.name}，Cron：${normalized.cron}，下次运行：${nextRun}`,
            `目标连接数：${connectionIds.length}，仅留工作台不外发`
          ],
      diffs: [{
        kind: 'schedule',
        target: normalized.name,
        operation: exactMatch ? 'unchanged' : 'create',
        contentPreview: `${normalized.cron}  # ${template.id} -> [${connectionIds.join(', ')}]`,
        truncated: false,
        untrusted: true
      }],
      packageChanges: [],
      affectedServices: [{ name: 'opswharf-scheduler', kind: 'scheduler', expectedImpact: exactMatch ? 'none' : 'config_change', mayInterruptTraffic: false }],
      idempotency: {
        checked: true,
        alreadySatisfied: exactMatch && conflicts.length === 0,
        confidence: 'exact',
        reason: exactMatch ? `同名同配置定时巡检计划「${normalized.name}」已启用，无需重复创建` : '尚未创建相同的巡检计划',
        observedDigest: sha256Hex(sameName ? [sameName.id, sameName.cron, sameName.templateId, sameName.connectionIds, sameName.enabled] : null),
        expectedDigest: sha256Hex([normalized.name, normalized.cron, normalized.templateId, sortedNewIds, true]),
        evidenceRef: sameName ? `scheduled:${sameName.id}` : evidenceRef
      },
      conflicts,
      verification: { mode: 'automated', checks: ['保存后核对 taskId 与下次运行时间 nextRunAt'] },
      rollback: { supported: true, automatic: false, backupWillBeCreated: false, summary: '创建后可在定时任务页随时停用或删除该计划' },
      warnings: [],
      observedBaselineDigest: sha256Hex(sameName ? [sameName.id, sameName.cron, sameName.enabled] : 'absent'),
      expectedStateDigest: sha256Hex([normalized.name, normalized.cron, normalized.templateId, sortedNewIds])
    }
  }

  // ── 14 & 15. ops_mysql_write / ops_postgres_write（Q6 一期保守） ──
  if (tool === 'ops_mysql_write' || tool === 'ops_postgres_write') {
    const sql = asString(params.sql) ?? ''
    if (!primaryId || !sql) throw new Error('缺少 connectionId 或 sql')
    const dbPreview =
      tool === 'ops_mysql_write'
        ? await inspectMysqlWrite({ connectionId: primaryId, sql })
        : await inspectPostgresWrite({ connectionId: primaryId, sql })
    const engineLabel = tool === 'ops_mysql_write' ? 'MySQL' : 'PostgreSQL'
    return {
      source: 'dry_run_135',
      operationKind: dbPreview.kind === 'delete' ? 'delete' : 'edit',
      target: baseTarget('database_sql', conn, { resourceId: conn?.database || engineLabel }),
      fullTargetRevision: fullRev,
      intentSummary: `在 ${conn?.name ?? primaryId} 执行 ${engineLabel} ${dbPreview.kind.toUpperCase()}（预估影响 ${dbPreview.estimatedRows ?? '未知'} 行）`,
      changes: [`单条 ${engineLabel} ${dbPreview.kind.toUpperCase()} 语句，EXPLAIN 预估影响 ${dbPreview.estimatedRows ?? '未知'} 行`],
      diffs: [{ kind: 'sql', target: conn?.database || engineLabel, operation: dbPreview.kind === 'delete' ? 'delete' : dbPreview.kind === 'insert' ? 'create' : 'update', contentPreview: dbPreview.statement, truncated: false, untrusted: true }],
      packageChanges: [],
      affectedServices: [{ name: conn?.name ?? engineLabel, kind: 'database', expectedImpact: 'config_change', mayInterruptTraffic: false }],
      idempotency: {
        checked: false,
        alreadySatisfied: false,
        confidence: dbPreview.estimatedRows !== null ? 'estimated' : 'not_applicable',
        reason: '数据库写语句一期保守不改写 SQL 亦不做行级 noop 短路，以人工审批与 EXPLAIN 预估为准',
        observedDigest: sha256Hex([primaryId, dbPreview.estimatedRows]),
        expectedDigest: sha256Hex(dbPreview.statement),
        evidenceRef
      },
      conflicts: [],
      verification: { mode: 'manual', checks: ['执行后核对 affectedRows 并通过只读 SELECT 复验数据变更'] },
      rollback: { supported: false, automatic: false, backupWillBeCreated: false, summary: 'SQL 写操作不自动回滚，生产写入前请确认备份或补偿语句' },
      warnings: dbPreview.kind === 'delete' ? ['DELETE 删除数据不可自动恢复，请核对 WHERE 条件'] : [],
      observedBaselineDigest: sha256Hex([primaryId, dbPreview.estimatedRows]),
      expectedStateDigest: sha256Hex(dbPreview.statement)
    }
  }

  // ── 16. ops_redis_write（Q6 一期保守：仅 DEL 键不存在精确 noop） ──
  if (tool === 'ops_redis_write') {
    const db = asNumber(params.db)
    const command = asString(params.command) ?? ''
    if (!primaryId || db === undefined || !command) throw new Error('缺少 connectionId / db / command')
    const redisPreview = await inspectRedisWrite({ connectionId: primaryId, db, command })
    const cmdVerb = redisPreview.command.trim().split(/\s+/)[0]?.toUpperCase() ?? ''
    let exactNoop = false
    let idempotencyReason = 'Redis 写命令（非 DEL）一期保守走审批执行'
    let confidence: ChangeIdempotencyCheck['confidence'] = 'not_applicable'
    let observedDigest = sha256Hex([primaryId, db, redisPreview.keys])
    if (cmdVerb === 'DEL' && redisPreview.keys.length > 0 && redisPreview.keys.length <= 20) {
      try {
        const existsRes = await runRedisCommand({
          connectionId: primaryId,
          db,
          command: ['EXISTS', ...redisPreview.keys].join(' ')
        })
        const count = Number(String(existsRes.rows[0] ?? '').trim())
        if (Number.isInteger(count) && count === 0) {
          exactNoop = true
          confidence = 'exact'
          idempotencyReason = `目标键（${redisPreview.keys.join(', ')}）在 db${db} 均不存在，无需执行 DEL`
          observedDigest = sha256Hex([primaryId, db, 'absent'])
        } else if (Number.isInteger(count)) {
          confidence = 'exact'
          idempotencyReason = `目标键在 db${db} 存在 ${count} 个，需审批后执行 DEL`
          observedDigest = sha256Hex([primaryId, db, 'exists', count])
        }
      } catch {
        confidence = 'not_applicable'
        idempotencyReason = '无法确认目标键存在状态，保守走审批执行'
      }
    }
    return {
      source: 'dry_run_135',
      operationKind: cmdVerb === 'DEL' ? 'delete' : 'edit',
      target: baseTarget('redis_key', conn, { resourceId: `db${db} · ${redisPreview.keys.slice(0, 5).join(', ') || cmdVerb}` }),
      fullTargetRevision: fullRev,
      intentSummary: exactNoop ? `Redis db${db} 目标键均不存在，无需删除` : `在 ${conn?.name ?? primaryId}（db${db}）执行 Redis ${cmdVerb}`,
      changes: exactNoop
        ? [idempotencyReason]
        : [`执行命令 ${cmdVerb}，涉及键：${redisPreview.keys.join(', ') || '无'}`],
      diffs: [{ kind: 'redis', target: `db${db}`, operation: exactNoop ? 'unchanged' : cmdVerb === 'DEL' ? 'delete' : 'update', contentPreview: redisPreview.command, truncated: false, untrusted: true }],
      packageChanges: [],
      affectedServices: [{ name: conn?.name ?? 'Redis', kind: 'database', expectedImpact: exactNoop ? 'none' : 'config_change', mayInterruptTraffic: false }],
      idempotency: {
        checked: cmdVerb === 'DEL',
        alreadySatisfied: exactNoop,
        confidence,
        reason: idempotencyReason,
        observedDigest,
        expectedDigest: sha256Hex([db, redisPreview.command]),
        evidenceRef
      },
      conflicts: [],
      verification: { mode: 'manual', checks: ['执行后可通过 ops_redis_inspect 复核键状态与 TTL'] },
      rollback: { supported: false, automatic: false, backupWillBeCreated: false, summary: 'Redis 写命令覆盖/删除后不可自动恢复' },
      warnings: cmdVerb === 'DEL' && !exactNoop ? ['删除键不可自动恢复'] : [],
      observedBaselineDigest: observedDigest,
      expectedStateDigest: sha256Hex([db, redisPreview.command])
    }
  }

  // ── 17 & 18. ops_k8s_scale_deployment / ops_k8s_update_image（P2：真实只读 graphRequest('workloads') 探查） ──
  if (tool === 'ops_k8s_scale_deployment' || tool === 'ops_k8s_update_image') {
    const clusterId = asString(params.clusterId) ?? ''
    const name = asString(params.name) ?? ''
    const uid = asString(params.uid) ?? ''
    if (!primaryId || !clusterId || !name || !uid) throw new Error('缺少 K8s 目标参数（connectionId/clusterId/name/uid）')
    const isScale = tool === 'ops_k8s_scale_deployment'
    const replicas = isScale ? asNumber(params.replicas) : undefined
    const container = !isScale ? asString(params.container) : undefined
    const image = !isScale ? asString(params.image) : undefined
    const revision = ctx.scopeRevision(primaryId) ?? conn?.updatedAt ?? ''
    const signal = ctx.signal ?? new AbortController().signal

    const snapshot = (await graphRequest(
      'workloads',
      { connectionId: primaryId, revision, clusterId, kind: 'deployments' },
      {
        signal,
        check: () => {
          assertInScope(ctx.scope, primaryId)
          if (signal.aborted) throw new Error('任务已取消')
        },
        approve: async () => false
      }
    )) as {
      rows?: Array<{
        name: string
        uid?: string
        replicas?: number
        containers?: Array<{ name: string; image: string }>
      }>
      summary?: string
    }

    const row = snapshot.rows?.find((r) => r.name === name)
    const conflicts: ChangeConflict[] = []
    let noop = false
    let idempotencyReason = '目标 Deployment 状态与期望不一致，需要变更'
    let currentVersion: string | null = null
    let observedBaseline = sha256Hex([clusterId, name, 'missing'])

    if (!row) {
      conflicts.push(
        buildConflict('precondition_failed', `集群 ${clusterId} 中未找到 Deployment「${name}」`, '请先通过 ops_k8s_workloads 核对真实 Deployment 名称', {
          target: `${clusterId}/${name}`
        })
      )
    } else if (row.uid && row.uid !== uid) {
      observedBaseline = sha256Hex([clusterId, name, row.uid])
      conflicts.push(
        buildConflict('resource_drift', `Deployment「${name}」当前 UID（${row.uid}）与传入 UID（${uid}）不一致`, '请重新调用 ops_k8s_workloads 获取最新 UID 后再预演', {
          target: `${clusterId}/${name}`
        })
      )
    } else if (isScale) {
      observedBaseline = sha256Hex([clusterId, name, row.uid ?? uid, row.replicas ?? null])
      if (typeof row.replicas === 'number' && row.replicas === replicas) {
        noop = true
        idempotencyReason = `Deployment「${name}」当前副本数已为 ${row.replicas}，无需调整`
      } else {
        idempotencyReason = `Deployment「${name}」当前副本数 ${row.replicas ?? '未知'} → 目标 ${replicas}`
      }
    } else {
      const matchedContainer = row.containers?.find((c) => c.name === container)
      if (!matchedContainer) {
        observedBaseline = sha256Hex([clusterId, name, row.uid ?? uid, 'no-container'])
        conflicts.push(
          buildConflict('precondition_failed', `Deployment「${name}」中不存在容器「${container}」`, '请核对 ops_k8s_workloads 返回的真实容器名', {
            target: `${name}/${container}`
          })
        )
      } else {
        currentVersion = matchedContainer.image
        observedBaseline = sha256Hex([clusterId, name, row.uid ?? uid, matchedContainer.name, matchedContainer.image])
        if (matchedContainer.image === image) {
          noop = true
          idempotencyReason = `Deployment「${name}」容器「${container}」当前镜像已为 ${image}，无需更新`
        } else {
          idempotencyReason = `容器「${container}」当前镜像 ${matchedContainer.image} → 目标 ${image}`
        }
      }
    }

    const targetDesc = isScale ? `${name} replicas: ${row?.replicas ?? '?'} → ${replicas}` : `${name}/${container}: ${currentVersion ?? '?'} → ${image}`
    return {
      source: 'dry_run_135',
      operationKind: 'execute',
      target: baseTarget('k8s_workload', conn, { resourceId: `${clusterId}/${name}` }),
      fullTargetRevision: fullRev,
      intentSummary: noop ? idempotencyReason : isScale ? `调整 Deployment ${name} 副本数为 ${replicas}` : `更新 Deployment ${name} 容器 ${container} 镜像为 ${image}`,
      changes: [targetDesc, `绑定资源 UID：${uid}`],
      diffs: [{ kind: 'manifest', target: `${clusterId}/${name}`, operation: noop ? 'unchanged' : 'update', contentPreview: targetDesc, truncated: false, untrusted: true }],
      packageChanges: !isScale && image ? [{ manager: 'docker_image', name: container ?? name, action: noop ? 'keep' : 'upgrade', currentVersion, targetVersion: image }] : [],
      affectedServices: [{ name, kind: 'k8s_deployment', currentState: isScale && row?.replicas !== undefined ? `replicas=${row.replicas}` : currentVersion ?? undefined, expectedImpact: noop ? 'none' : isScale ? 'scale' : 'recreate', mayInterruptTraffic: !noop && !isScale }],
      idempotency: {
        checked: true,
        alreadySatisfied: noop && conflicts.length === 0,
        confidence: row && conflicts.length === 0 ? 'exact' : 'not_applicable',
        reason: idempotencyReason,
        observedDigest: observedBaseline,
        expectedDigest: sha256Hex([clusterId, name, uid, replicas ?? image]),
        evidenceRef
      },
      conflicts,
      verification: { mode: 'automated', checks: ['提交后核对 Deployment 副本数 / 镜像与 rollout 状态'] },
      rollback: { supported: true, automatic: false, backupWillBeCreated: true, summary: '可通过 ops_k8s_rollback_deployment 按 runId 审批恢复原字段' },
      warnings: !noop && !isScale ? ['镜像更新将触发滚动重建，请核对版本标签'] : [],
      observedBaselineDigest: observedBaseline,
      expectedStateDigest: sha256Hex([clusterId, name, uid, replicas ?? image])
    }
  }

  // ── 19. ops_k8s_workload_apply / ops_k8s_cluster_create ──
  if (tool === 'ops_k8s_workload_apply' || tool === 'ops_k8s_cluster_create') {
    const planId = asString(params.planId) ?? ''
    const planHash = asString(params.planHash) ?? ''
    const peeked = planId && planHash ? peekKubePlan(planId, planHash) : null
    const expectedAction = tool === 'ops_k8s_cluster_create' ? 'create' : 'apply'
    if (!peeked || peeked.action !== expectedAction) {
      throw new Error('Kubernetes 计划不存在、已过期或类型不匹配，请先生成对应只读计划')
    }
    return {
      source: 'dry_run_135',
      operationKind: 'execute',
      target: baseTarget(tool === 'ops_k8s_cluster_create' ? 'k8s_cluster' : 'k8s_workload', conn, { resourceId: peeked.connectionName }),
      fullTargetRevision: fullRev,
      domainPlanId: peeked.planId,
      domainPlanHash: peeked.planHash,
      expiresAt: peeked.expiresAt,
      intentSummary: tool === 'ops_k8s_cluster_create' ? '按计划创建单节点 k3s 集群' : '按计划发布 Kubernetes 工作负载',
      changes: [peeked.summary],
      diffs: [{ kind: 'manifest', target: peeked.connectionName, operation: 'replace', contentPreview: peeked.summary, truncated: false, untrusted: true }],
      packageChanges: [],
      affectedServices: [{ name: peeked.connectionName, kind: 'k8s_deployment', expectedImpact: 'recreate', mayInterruptTraffic: true }],
      idempotency: { checked: false, alreadySatisfied: false, confidence: 'not_applicable', reason: 'Kubernetes 变更计划需人工审批执行' },
      conflicts: [],
      verification: { mode: 'automated', checks: ['执行后核对 rollout 与节点/Pod 就绪状态'] },
      rollback: {
        supported: tool === 'ops_k8s_workload_apply',
        automatic: false,
        backupWillBeCreated: tool === 'ops_k8s_workload_apply',
        summary: tool === 'ops_k8s_workload_apply' ? '失败后可按 runId 经 ops_k8s_workload_rollback 审批恢复上一份清单' : '单节点集群创建不自动卸载，失败需人工核对'
      },
      warnings: [],
      observedBaselineDigest: sha256Hex([peeked.connectionId, peeked.revision]),
      expectedStateDigest: peeked.planHash
    }
  }

  // ── 20. ops_llm_apply ──
  if (tool === 'ops_llm_apply') {
    const planId = asString(params.planId) ?? ''
    const planHash = asString(params.planHash) ?? ''
    const peeked = planId && planHash ? peekLlmDeployPlan(planId, planHash) : null
    if (!peeked) {
      throw new Error('大模型部署计划不存在、已过期或哈希不匹配，请先调用 ops_llm_plan')
    }
    const { plan } = peeked
    return {
      source: 'dry_run_135',
      operationKind: 'execute',
      target: baseTarget('llm_service', conn, { resourceId: `${plan.serviceName} (${plan.framework})` }),
      fullTargetRevision: peeked.targetRev,
      domainPlanId: plan.planId,
      domainPlanHash: plan.planHash,
      expiresAt: plan.expiresAt,
      intentSummary: `按计划在 ${plan.connectionName} 部署 ${plan.framework} 大模型服务「${plan.serviceName}」（${plan.model}）`,
      changes: plan.changes,
      diffs: [],
      packageChanges: [
        { manager: 'docker_image', name: plan.image, action: 'install', currentVersion: null, targetVersion: plan.image },
        { manager: 'model', name: plan.model, action: 'install', currentVersion: null, targetVersion: plan.modelSource }
      ],
      affectedServices: [{ name: plan.serviceName, kind: 'llm', expectedImpact: 'recreate', mayInterruptTraffic: true }],
      idempotency: { checked: false, alreadySatisfied: false, confidence: 'not_applicable', reason: '大模型部署需审批后拉取镜像/模型并完成双段健康检查' },
      conflicts: [],
      verification: { mode: 'automated', checks: ['/v1/models 模型存在核验 + 1 次最小 token 测试推理'], timeoutSec: plan.startupTimeoutSec },
      rollback: { supported: peeked.hasRollback, automatic: peeked.hasRollback, backupWillBeCreated: true, summary: plan.rollback },
      warnings: plan.warnings,
      observedBaselineDigest: sha256Hex([plan.serviceName, plan.version]),
      expectedStateDigest: plan.planHash,
      includesRecovery: peeked.hasRollback
    }
  }

  // ── 21. ops_llm_stop / ops_llm_uninstall / ops_llm_register_provider ──
  if (tool === 'ops_llm_stop' || tool === 'ops_llm_uninstall' || tool === 'ops_llm_register_provider') {
    const deployId = asString(params.deployId) ?? ''
    if (!primaryId || !deployId) throw new Error('缺少 connectionId 或 deployId')
    const rec = await getLlmDeployRecord(deployId)
    const conflicts: ChangeConflict[] = []
    if (!rec || rec.connectionId !== primaryId) {
      conflicts.push(buildConflict('precondition_failed', `大模型部署记录 ${deployId} 不存在或不属于当前连接`, '请先调用 ops_llm_status 核对部署编号', { target: deployId }))
    }
    if (tool === 'ops_llm_stop') {
      const noop = Boolean(rec && rec.deployStatus === 'stopped')
      return {
        source: 'dry_run_135',
        operationKind: 'execute',
        target: baseTarget('llm_service', conn, { resourceId: rec?.serviceName ?? deployId }),
        fullTargetRevision: fullRev,
        intentSummary: noop ? `大模型服务「${rec?.serviceName}」已处于 stopped 状态，无需停止` : `停止大模型推理服务「${rec?.serviceName ?? deployId}」并回收托管隧道`,
        changes: noop ? ['受管推理容器已处于停止状态'] : ['停止受管容器、释放回环端口并回收托管隧道，保留模型缓存'],
        diffs: [],
        packageChanges: [],
        affectedServices: [{ name: rec?.serviceName ?? deployId, kind: 'llm', currentState: rec?.deployStatus, expectedImpact: noop ? 'none' : 'stop', mayInterruptTraffic: !noop }],
        idempotency: {
          checked: true,
          alreadySatisfied: noop && conflicts.length === 0,
          confidence: rec ? 'exact' : 'not_applicable',
          reason: noop ? '受管大模型服务已处于 stopped 状态，无需重复停止' : `当前状态为 ${rec?.deployStatus ?? 'unknown'}，需要停止`,
          observedDigest: sha256Hex([deployId, rec?.deployStatus]),
          expectedDigest: sha256Hex([deployId, 'stopped']),
          evidenceRef
        },
        conflicts,
        verification: { mode: 'automated', checks: ['验证容器已停止、端口已释放、托管隧道已关闭'] },
        rollback: { supported: true, automatic: false, backupWillBeCreated: false, summary: '保留模型缓存与历史归档，可重新规划启动' },
        warnings: !noop ? ['停止推理服务将中断正在进行的推理请求'] : [],
        observedBaselineDigest: sha256Hex([deployId, rec?.deployStatus]),
        expectedStateDigest: sha256Hex([deployId, 'stopped'])
      }
    }
    if (tool === 'ops_llm_uninstall') {
      const noop = Boolean(rec && rec.deployStatus === 'uninstalled')
      const purgeWeights = params.purgeWeights === true
      return {
        source: 'dry_run_135',
        operationKind: 'delete',
        target: baseTarget('llm_service', conn, { resourceId: rec?.serviceName ?? deployId }),
        fullTargetRevision: fullRev,
        intentSummary: noop ? `大模型服务「${rec?.serviceName}」已卸载，无需重复卸载` : `卸载大模型服务「${rec?.serviceName ?? deployId}」${purgeWeights ? '（含清理本服务隔离缓存）' : '（保留模型缓存）'}`,
        changes: noop ? ['受管服务已处于 uninstalled 状态'] : ['移除受管容器与托管隧道', purgeWeights ? '清理本服务隔离缓存子目录（绝不触碰 offlineModelDir）' : '保留模型缓存'],
        diffs: [],
        packageChanges: [],
        affectedServices: [{ name: rec?.serviceName ?? deployId, kind: 'llm', currentState: rec?.deployStatus, expectedImpact: noop ? 'none' : 'stop', mayInterruptTraffic: !noop }],
        idempotency: {
          checked: true,
          alreadySatisfied: noop && conflicts.length === 0,
          confidence: rec ? 'exact' : 'not_applicable',
          reason: noop ? '受管大模型服务已处于 uninstalled 状态，无需重复卸载' : `当前状态为 ${rec?.deployStatus ?? 'unknown'}，需要卸载`,
          observedDigest: sha256Hex([deployId, rec?.deployStatus]),
          expectedDigest: sha256Hex([deployId, 'uninstalled']),
          evidenceRef
        },
        conflicts,
        verification: { mode: 'automated', checks: ['验证容器已移除且托管隧道已关闭'] },
        rollback: { supported: false, automatic: false, backupWillBeCreated: false, summary: '卸载不可自动恢复，需重新规划部署' },
        warnings: purgeWeights ? ['purgeWeights=true 将清理本服务隔离缓存子目录，但不触碰 offlineModelDir'] : [],
        observedBaselineDigest: sha256Hex([deployId, rec?.deployStatus]),
        expectedStateDigest: sha256Hex([deployId, 'uninstalled', purgeWeights])
      }
    }
    const providerId = asString(params.providerId) ?? ''
    if (providerId) {
      try {
        assertProviderId(providerId, 'custom')
        const settings = await readAiModelSettings()
        const existing = findProvider(settings, providerId)
        if (existing && rec?.linkedProviderId !== providerId) {
          conflicts.push(
            buildConflict('name_conflict', `提供商 ID「${providerId}」已存在且非本受管部署创建，禁止覆盖`, '请更换新的 providerId 后重新预演', {
              target: providerId
            })
          )
        }
      } catch (cause) {
        conflicts.push(buildConflict('precondition_failed', errorMessage(cause), '请提供合法的自定义 providerId', { target: providerId }))
      }
    }
    if (rec && (rec.deployStatus !== 'succeeded' || rec.healthStatus !== 'passed')) {
      conflicts.push(buildConflict('precondition_failed', '仅已通过健康验收的大模型部署允许接入 059 模型设置', '请先确保部署状态 succeeded 且健康检查通过', { target: deployId }))
    }
    if (params.activate === true && !ctx.moduleAdmin) {
      conflicts.push(buildConflict('precondition_failed', '激活为当前默认模型（activate=true）需要 moduleAdmin 权限', '请在任务范围勾选模块管理权限，或设置 activate=false 仅登记不激活'))
    }
    return {
      source: 'dry_run_135',
      operationKind: 'edit',
      target: baseTarget('llm_service', conn, { resourceId: `${rec?.serviceName ?? deployId} -> ${providerId}` }),
      fullTargetRevision: fullRev,
      intentSummary: `将大模型服务「${rec?.serviceName ?? deployId}」经托管隧道登记为提供商「${providerId}」`,
      changes: [`登记 059 自定义提供商 ${providerId}（endpointMode=tunnel）`, params.activate === true ? '完成后延迟重载激活为默认模型' : '仅登记不切换当前活跃模型'],
      diffs: [],
      packageChanges: [],
      affectedServices: [],
      idempotency: { checked: false, alreadySatisfied: false, confidence: 'not_applicable', reason: '登记模型提供商涉及加密写入与隧道绑定，需高危审批' },
      conflicts,
      verification: { mode: 'automated', checks: ['核验 059 配置写入与托管隧道可用'] },
      rollback: { supported: true, automatic: false, backupWillBeCreated: false, summary: '可在「设置 → AI 助手」移除该自定义提供商并关闭隧道' },
      warnings: ['托管隧道随应用重启断开，重启后需重新建立'],
      observedBaselineDigest: sha256Hex([deployId, providerId, rec?.linkedProviderId ?? null]),
      expectedStateDigest: sha256Hex([deployId, providerId, params.activate === true])
    }
  }

  // ── 22. ops_module_apply ──
  if (tool === 'ops_module_apply') {
    const planId = asString(params.planId) ?? ''
    const planHash = asString(params.planHash) ?? ''
    const peeked = planId && planHash ? ctx.peekers?.peekModulePlan?.(planId, planHash) ?? null : null
    if (!peeked) {
      throw new Error('模块变更计划不存在、已过期或哈希不匹配，请先调用 ops_module_preview')
    }
    const conflicts: ChangeConflict[] = []
    if (peeked.adminRequired && !ctx.moduleAdmin) {
      conflicts.push(buildConflict('precondition_failed', '该模块变更需要模块管理权限（moduleAdmin）', '请在任务范围中授权模块管理后重试'))
    }
    return {
      source: 'dry_run_135',
      operationKind: 'edit',
      target: baseTarget('module_config', conn, { resourceId: peeked.moduleAction ?? peeked.action ?? 'module', env: peeked.env }),
      fullTargetRevision: fullRev,
      domainPlanId: peeked.planId,
      domainPlanHash: peeked.planHash,
      expiresAt: peeked.expiresAt,
      intentSummary: `执行模块受控变更：${peeked.moduleAction ?? peeked.action ?? planId}`,
      changes: [peeked.impact ?? `按计划 ${planId} 执行模块变更`],
      diffs: [{
        kind: 'module',
        target: peeked.moduleAction ?? 'module',
        operation: 'update',
        contentPreview: JSON.stringify({ before: peeked.before, after: peeked.after }, null, 2),
        truncated: false,
        untrusted: true
      }],
      packageChanges: [],
      affectedServices: [],
      idempotency: { checked: false, alreadySatisfied: false, confidence: 'not_applicable', reason: '模块变更按原计划逐次审批确认' },
      conflicts,
      verification: { mode: 'automated', checks: ['提交后核验模块记录状态（submitted 需后续查询复验）'] },
      rollback: { supported: false, automatic: false, backupWillBeCreated: false, summary: '请按原页面记录与变更前快照人工核对恢复' },
      warnings: [],
      observedBaselineDigest: sha256Hex(peeked.before ?? null),
      expectedStateDigest: peeked.planHash,
      moduleAction: peeked.moduleAction
    }
  }

  // ── Tier 2 既有 plan / prepare 统一预演包装 ──
  if (tool === 'ops_k8s_cluster_import') {
    const namespace = asString(params.namespace) ?? ''
    const writable = params.writable === true
    const k3s = params.k3s === true
    const existing = primaryId ? await loadCluster(primaryId) : null
    const exactNoop = Boolean(existing && existing.ref.scope === namespace && existing.ref.writable === writable && existing.ref.k3s === k3s)
    const conflicts: ChangeConflict[] =
      existing && !exactNoop
        ? [buildConflict('name_conflict', `连接「${conn?.name ?? primaryId}」已纳管命名空间 ${existing.ref.scope}`, '如需变更纳管配置请先核对已有集群引用', { target: existing.ref.scope })]
        : []
    return {
      source: 'tool_preview',
      operationKind: 'edit',
      target: baseTarget('k8s_cluster', conn, { resourceId: namespace }),
      fullTargetRevision: fullRev,
      intentSummary: exactNoop ? `集群命名空间 ${namespace} 已按相同配置纳管，无需重复纳管` : `纳管 SSH 集群命名空间 ${namespace}（${writable ? '可写' : '只读'}）`,
      changes: exactNoop ? ['既有纳管记录与请求配置完全一致'] : [`登记默认 kubeconfig 引用，作用域命名空间 ${namespace}`],
      diffs: [],
      packageChanges: [],
      affectedServices: [],
      idempotency: {
        checked: true,
        alreadySatisfied: exactNoop && conflicts.length === 0,
        confidence: 'exact',
        reason: exactNoop ? '目标连接已以相同命名空间与读写模式纳管，无需变更' : '尚未纳管或配置不同',
        observedDigest: sha256Hex(existing ? [existing.ref.scope, existing.ref.writable, existing.ref.k3s] : 'absent'),
        expectedDigest: sha256Hex([namespace, writable, k3s]),
        evidenceRef
      },
      conflicts,
      verification: { mode: 'automated', checks: ['验证 kubeconfig 权限（0400/0600）与 HTTPS context 可达'] },
      rollback: { supported: true, automatic: false, backupWillBeCreated: false, summary: '可在基础设施页面移除该纳管引用' },
      warnings: writable ? ['可写纳管允许后续经审批修改集群工作负载'] : [],
      observedBaselineDigest: sha256Hex(existing ? [existing.ref.scope, existing.ref.writable] : 'absent'),
      expectedStateDigest: sha256Hex([namespace, writable, k3s])
    }
  }

  if (tool === 'ops_lb_apply' || tool === 'ops_lb_adjust') {
    const planId = asString(params.planId) ?? ''
    const planHash = asString(params.planHash) ?? ''
    const peeked = planId && planHash ? peekLbPlan(planId, planHash) : null
    if (!peeked) throw new Error('负载均衡计划不存在、已过期或哈希不匹配，请先调用 ops_lb_plan')
    return {
      source: 'tool_preview',
      operationKind: 'execute',
      target: baseTarget('load_balancer', conn, { resourceId: `${peeked.kind} · ${peeked.action}`, env: peeked.env }),
      fullTargetRevision: fullRev,
      domainPlanId: peeked.planId,
      domainPlanHash: peeked.planHash,
      expiresAt: peeked.expiresAt,
      intentSummary: `按计划执行负载均衡 ${peeked.action}（${peeked.kind}）`,
      changes: [peeked.summary.split('\n')[0] ?? `执行负载均衡 ${peeked.action}`],
      diffs: [{ kind: 'config', target: peeked.kind, operation: 'replace', contentPreview: peeked.summary, truncated: false, untrusted: true }],
      packageChanges: [],
      affectedServices: [{ name: peeked.kind, kind: 'proxy', expectedImpact: 'reload', mayInterruptTraffic: true }],
      idempotency: { checked: false, alreadySatisfied: false, confidence: 'not_applicable', reason: '负载均衡变更需高危审批确认' },
      conflicts: [],
      verification: { mode: 'automated', checks: ['提交后执行受管配置、监听与后端健康复核'] },
      rollback: { supported: true, automatic: true, backupWillBeCreated: true, summary: '验证失败按计划自动恢复原配置，恢复失败转人工接管' },
      warnings: ['负载均衡变更可能影响线上流量'],
      observedBaselineDigest: sha256Hex(peeked.connectionIds),
      expectedStateDigest: peeked.planHash,
      includesRecovery: true
    }
  }

  if (tool === 'ops_project_release_execute') {
    const planId = asString(params.planId) ?? ''
    const planHash = asString(params.planHash) ?? ''
    const peeked = planId && planHash ? peekProjectPlan(planId, planHash) : null
    if (!peeked) throw new Error('项目发布计划不存在、已过期或哈希不匹配，请先调用 ops_project_release_plan')
    const { plan } = peeked
    return {
      source: 'tool_preview',
      operationKind: 'execute',
      target: baseTarget('release_app', conn, { resourceId: `${plan.spec.name} ${plan.request.version}`, env: plan.spec.env }),
      fullTargetRevision: fullRev,
      domainPlanId: plan.planId,
      domainPlanHash: plan.planHash,
      expiresAt: plan.expiresAt,
      intentSummary: `执行项目「${plan.spec.name}」发布（版本 ${plan.request.version}）`,
      changes: [`环境：${plan.spec.env}，方式：${plan.spec.method}，观察窗口 ${plan.windowSec}s`],
      diffs: [],
      packageChanges: [{ manager: 'docker_image', name: plan.spec.name, action: 'upgrade', currentVersion: plan.previous?.version ?? null, targetVersion: plan.request.version }],
      affectedServices: [{ name: plan.spec.name, kind: plan.spec.method === 'k8s' ? 'k8s_deployment' : 'container', expectedImpact: 'recreate', mayInterruptTraffic: true }],
      idempotency: { checked: false, alreadySatisfied: false, confidence: 'not_applicable', reason: '项目发布需逐次审批并执行观察验证' },
      conflicts: [],
      verification: { mode: 'automated', checks: [`等待健康检查与 ${plan.windowSec}s 观察期通过`], timeoutSec: plan.windowSec },
      rollback: { supported: peeked.autoRollback, automatic: peeked.autoRollback, backupWillBeCreated: true, summary: peeked.autoRollback ? '已授权失败自动恢复至前一版本' : '未授权自动回滚，失败后人工核对' },
      warnings: [],
      observedBaselineDigest: sha256Hex([plan.spec.targetId, plan.previous?.version ?? null]),
      expectedStateDigest: plan.planHash,
      includesRecovery: peeked.autoRollback
    }
  }

  if (tool === 'ops_runbook_run') {
    const runbookId = asString(params.runbookId) ?? ''
    const def = runbookId && !runbookId.startsWith('learning:') ? await getRunbook(runbookId) : null
    return {
      source: 'tool_preview',
      operationKind: 'execute',
      target: baseTarget('runbook', conn, { resourceId: def?.name ?? runbookId }),
      fullTargetRevision: fullRev,
      intentSummary: `在 ${conn?.name ?? primaryId} 执行处理手册「${def?.name ?? runbookId}」`,
      changes: def ? def.steps.map((s, idx) => `步骤 ${idx + 1}：${s.title}`) : [`执行处理手册 ${runbookId}`],
      diffs: [],
      packageChanges: [],
      affectedServices: [],
      idempotency: { checked: false, alreadySatisfied: false, confidence: 'not_applicable', reason: '处理手册包含多步编排操作，需逐次审批' },
      conflicts: [],
      verification: { mode: 'automated', checks: ['按手册声明验证步骤逐项核对，任一步失败即停止'] },
      rollback: { supported: false, automatic: false, backupWillBeCreated: false, summary: '按手册内置恢复步骤或人工接管处理' },
      warnings: [],
      observedBaselineDigest: sha256Hex([primaryId, runbookId]),
      expectedStateDigest: sha256Hex([primaryId, runbookId, params.values ?? {}])
    }
  }

  const resourceType: ChangeResourceType = tool.startsWith('ops_k8s_')
    ? 'k8s_workload'
    : tool.startsWith('ops_lb_')
      ? 'load_balancer'
      : tool.startsWith('ops_llm_')
        ? 'llm_service'
        : tool.startsWith('ops_fault_')
          ? 'docker_container'
          : 'release_app'
  const meta = WRITE_TOOLS.find((item) => item.name === tool)
  const label = meta?.label ?? tool
  const resourceId =
    asString(params.runId) ??
    asString(params.deployId) ??
    asString(params.applicationId) ??
    asString(params.targetApplicationId) ??
    asString(params.eventId) ??
    asString(params.name) ??
    tool
  return {
    source: 'tool_preview',
    operationKind: 'execute',
    target: baseTarget(resourceType, conn, { resourceId }),
    fullTargetRevision: fullRev,
    intentSummary: `预演 ${label}（${resourceId}）`,
    changes: [meta?.hint ?? `执行受控写工具 ${tool}`],
    diffs: [],
    packageChanges: [],
    affectedServices: [],
    idempotency: { checked: false, alreadySatisfied: false, confidence: 'not_applicable', reason: `${label} 需在真实审批阶段结合运行态预检确认` },
    conflicts: [],
    verification: { mode: 'automated', checks: ['执行后按既有领域健康检查与回执核验'] },
    rollback: { supported: false, automatic: false, backupWillBeCreated: false, summary: '按领域回滚或人工接管机制处理' },
    warnings: [],
    observedBaselineDigest: sha256Hex([tool, resourceId, fullRev]),
    expectedStateDigest: sha256Hex([tool, redactParamsForHash(params)])
  }
}
