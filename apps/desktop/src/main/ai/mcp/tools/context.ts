import { AsyncLocalStorage } from 'node:async_hooks'
import { acpToolFailure, unchangedTarget } from '../../agent-task/acp-outcome'
import { hostSummary } from '../../../../shared/host-metrics'
import type { AiGovernancePolicy, AiWorkspaceAction, ChangePreviewSummary, ChangeResourceType } from '../../../../shared/api'
import { WRITE_TOOLS } from '../../../../shared/contracts/write-tools'
import { createQueryArtifacts } from '../query-artifacts'
import { readConnections } from '../../../models/connection.repository'
import { listDiagnosisPlaybooks } from '../../../services/diagnosis.service'
import { summarizeAuditArgs, type AiAuditEntry } from '../../audit'
import { findDeniedWriteTools, isWriteToolDenied } from '../../governance.model'
import type { MemoryUseInput } from '../../memory.model'
import { assertInScope } from '../../scope'
import type { SavePlan } from '../inspection-plan'
import {
  computeChangePlanHash,
  isChangeNoopReceipt,
  isSha256Hex,
  PreApprovalBlockedError,
  sha256Hex,
  toChangePreviewSummary
} from '../../../services/change-preview.model'
import { redactParamsForHash } from '../../../services/change-preview.adapters'
import {
  buildToolPreviewSummary,
  resolveOrPreviewForWrite,
  verifyBeforeCommit,
  type ChangePreviewContext,
  type PlanPeekerRegistry,
  type StoredChangePreview
} from '../../../services/change-preview.service'

const receiptWrites = new Set(['ops_module_apply', 'ops_storage_cleanup', 'ops_sftp_write', 'ops_file_apply', 'ops_file_restore', 'ops_host_change_apply', 'ops_ssh_run_script', 'ops_service_action',
  'ops_docker_deploy', 'ops_deploy_execute', 'ops_deploy_rollback', 'ops_env_init_apply',
  'ops_k8s_cluster_create', 'ops_k8s_cluster_import', 'ops_k8s_workload_apply', 'ops_k8s_workload_rollback',
  'ops_lb_apply','ops_lb_adjust','ops_lb_rollback',
  'ops_project_release_execute','ops_project_release_rollback',
  'ops_k8s_scale_deployment', 'ops_k8s_update_image', 'ops_k8s_rollback_deployment',
  'ops_llm_apply', 'ops_llm_stop', 'ops_llm_rollback', 'ops_llm_uninstall', 'ops_llm_register_provider'])

export interface AgentApprovalInput {
  highRisk?: true
  moduleApproval?: true
  deploymentApprovalId?: string
  deploymentEnv?: import('../../../../shared/api').Environment
  title: string
  /** 待执行的 SQL / 命令预览 */
  detail?: string
  kind?: string
  /** 目标连接；用于解析环境与生产二次确认 */
  connectionId?: string
  /** 135 / 144 冻结共享结构化预演摘要（可选，向后兼容） */
  preview?: ChangePreviewSummary
  /** 审批绑定主哈希（两阶段为 domainPlanHash，单阶段为 previewHash） */
  planHash?: string
}

export interface OpsToolOptions {
  moduleAdmin?: () => boolean
  planContext?: () => { validate: () => Promise<void>; save: SavePlan } | undefined
  /** 当前 prompt 的连接作用域；null 表示不限制。 */
  scope: () => ReadonlySet<string> | null
  /** 仅使用本轮选定目标的修订，禁止从工具参数接受修订。 */
  scopeRevision?: (connectionId: string) => string | undefined
  taskId?: () => string | undefined
  taskSignal?: () => AbortSignal | undefined
  audit: (entry: AiAuditEntry) => void | Promise<void>
  /** 写工具调用前的界面审批；无界面、超时或拒绝都返回 false。 */
  requestApproval: (request: AgentApprovalInput) => Promise<boolean>
  /** 把查询结果推送到渲染层工作区；聊天只保留摘要。 */
  publishWorkspace?: (action: AiWorkspaceAction) => void
  /** 本地治理策略；写工具执行前据此判断是否被禁用。 */
  getPolicy?: () => AiGovernancePolicy
  /** 当前任务处于只读/草稿模式时返回拒绝原因；非空时所有写工具直接拒绝。 */
  taskWriteBlock?: () => string | null
  /** 工具成功后的连接记忆回调；失败不影响工具调用。 */
  remember?: (input: MemoryUseInput) => void
}

export type DiagnosisPlaybookList = ReturnType<typeof listDiagnosisPlaybooks>

export interface OpsToolContext {
  options: OpsToolOptions
  artifacts: ReturnType<typeof createQueryArtifacts>
  peekers: PlanPeekerRegistry
  /** P4：由 registry 注入的全部工具 inputSchema，供 ops_change_preview 做严格白名单过滤。 */
  toolSchemas: Map<string, Record<string, unknown>>
  /** 构造当前调用的统一预演上下文。 */
  previewContext: () => ChangePreviewContext
  /** P1：审批后持锁临界区调用，执行 Step 6 verifyBeforeCommit 防 TOCTOU 并单次消费预演票据。 */
  verifyWriteCommit: (recheckBaseline?: () => Promise<string | null>) => Promise<void>
  targetRevision: (connectionId: string) => Promise<string>
  diagnosisPlaybooks: DiagnosisPlaybookList
  diagnosisCatalog: string
  guarded: (
    name: string,
    handler: (input: Record<string, unknown>) => Promise<unknown>,
    validate?: (input: Record<string, unknown>) => void
  ) => (input: Record<string, unknown>) => Promise<unknown>
  guardedWrite: (
    name: string,
    handler: (
      input: Record<string, unknown>,
      markApproval: (approval: 'allowed' | 'denied') => void
    ) => Promise<unknown>
  ) => (input: Record<string, unknown>) => Promise<unknown>
}

function inferResourceType(tool: string): ChangeResourceType {
  if (tool.startsWith('ops_k8s_cluster_')) return 'k8s_cluster'
  if (tool.startsWith('ops_k8s_')) return 'k8s_workload'
  if (tool.startsWith('ops_lb_')) return 'load_balancer'
  if (tool.startsWith('ops_llm_')) return 'llm_service'
  if (tool.startsWith('ops_release_') || tool.startsWith('ops_project_release_')) return 'release_app'
  if (tool.startsWith('ops_fault_') || tool === 'ops_docker_action') return 'docker_container'
  if (tool === 'ops_docker_deploy' || tool.startsWith('ops_deploy_')) return 'docker_compose'
  if (tool === 'ops_env_init_apply') return 'docker_env'
  if (tool === 'ops_service_action') return 'host_service'
  if (tool === 'ops_ssh_run_script') return 'host_script'
  if (tool === 'ops_storage_cleanup') return 'host_storage'
  if (tool === 'ops_host_change_apply') return 'host_package'
  if (tool === 'ops_sftp_write' || tool.startsWith('ops_file_')) return 'host_file'
  if (tool === 'ops_mysql_write' || tool === 'ops_postgres_write') return 'database_sql'
  if (tool === 'ops_redis_write') return 'redis_key'
  if (tool === 'ops_create_inspection_plan') return 'inspection_plan'
  if (tool === 'ops_module_apply') return 'module_config'
  return 'runbook'
}

function extractHashFromDetail(detail?: string): string | undefined {
  if (!detail) return undefined
  const match = detail.match(/(?:计划哈希|计划)\s*[:：]?\s*([a-f0-9]{64})\b/i)
  return match?.[1]?.toLowerCase()
}

export function createToolContext(options: OpsToolOptions): OpsToolContext {
  const artifacts = createQueryArtifacts()
  const peekers: PlanPeekerRegistry = {}
  const toolSchemas = new Map<string, Record<string, unknown>>()
  const writeSession = new AsyncLocalStorage<{
    tool: string
    input: Record<string, unknown>
    stored?: StoredChangePreview
    verified?: boolean
  }>()

  const previewContext = (): ChangePreviewContext => ({
    taskId: options.taskId?.(),
    signal: options.taskSignal?.(),
    scope: options.scope(),
    scopeRevision: (id) => options.scopeRevision?.(id),
    moduleAdmin: options.moduleAdmin?.() === true,
    policy: options.getPolicy?.(),
    peekers,
    toolSchemas
  })

  async function verifyWriteCommit(recheckBaseline?: () => Promise<string | null>): Promise<void> {
    const active = writeSession.getStore()
    if (!active?.stored || active.verified) return
    await verifyBeforeCommit(active.stored, previewContext(), {
      params: active.input,
      recheckBaseline
    })
    active.verified = true
  }

  /** 是否由工具自身在 withDeploymentLock 持锁临界区内调用 verifyWriteCommit（防 TOCTOU）。 */
  const LOCK_VERIFIED_TOOLS = new Set([
    'ops_sftp_write', 'ops_file_apply', 'ops_file_restore', 'ops_host_change_apply',
    'ops_service_action', 'ops_ssh_run_script', 'ops_storage_cleanup', 'ops_docker_action'
  ])

  /**
   * P1 + P2 统一审批出口包装：
   * 1）若本轮已通过 ops_change_preview 缓存有效预演，强制透传其权威 planHash 与 ChangePreviewSummary；
   * 2）保证全部 40/40 WRITE_TOOLS 均向 requestApproval 传入冻结 ChangePreviewSummary 与权威 planHash；
   * 3）审批通过后，非自持锁工具立刻执行 Step 6 verifyBeforeCommit；自持锁工具在 withDeploymentLock 内调用 verifyWriteCommit。
   */
  const wrappedOptions: OpsToolOptions = {
    ...options,
    requestApproval: async (request) => {
      const active = writeSession.getStore()
      let enriched: AgentApprovalInput = request
      if (active) {
        const { tool, input, stored } = active
        if (stored && stored.preview.status === 'ready') {
          const summary = toChangePreviewSummary(stored.preview)
          const planHash =
            isSha256Hex(request.planHash) && stored.domainPlanHash === request.planHash
              ? request.planHash
              : summary.planHash
          enriched = {
            ...request,
            planHash,
            preview: summary
          }
        } else {
          const inputPlanHash = isSha256Hex(input.planHash) ? input.planHash : undefined
          const detailHash = extractHashFromDetail(request.detail)
          const rev = request.connectionId ? (options.scopeRevision?.(request.connectionId) ?? '') : ''
          const normalized = redactParamsForHash(input)
          const canonicalHash = computeChangePlanHash({
            tool,
            connectionId: request.connectionId ?? null,
            fullTargetRevision: rev,
            normalizedParams: normalized,
            observedBaselineDigest: sha256Hex([tool, request.connectionId ?? '', request.title]),
            expectedStateDigest: sha256Hex([tool, normalized]),
            domainPlanHash: inputPlanHash ?? detailHash ?? null
          })
          const planHash =
            inputPlanHash ??
            (isSha256Hex(request.planHash) ? request.planHash : undefined) ??
            detailHash ??
            canonicalHash
          if (!request.preview) {
            const meta = WRITE_TOOLS.find((item) => item.name === tool)
            const preview = buildToolPreviewSummary({
              tool,
              planHash,
              previewHash: canonicalHash,
              connectionId: request.connectionId,
              env: request.deploymentEnv,
              fullTargetRevision: rev || undefined,
              resourceType: inferResourceType(tool),
              resourceId: request.title,
              intentSummary: request.title,
              changes: [meta?.hint ?? request.title],
              rollbackSummary: '请按审批详情中的恢复或人工接管指引处理'
            })
            enriched = { ...request, planHash, preview }
          } else {
            enriched = { ...request, planHash }
          }
        }
      }
      const allowed = await options.requestApproval(enriched)
      if (allowed && active?.stored && !active.verified && !LOCK_VERIFIED_TOOLS.has(active.tool)) {
        await verifyBeforeCommit(active.stored, previewContext(), { params: active.input })
        active.verified = true
      }
      return allowed
    }
  }
  async function targetRevision(connectionId: string) {
    const connection = (await readConnections()).find(c => c.id === connectionId)
    if (!connection?.updatedAt) throw new Error('请刷新连接后重新查询')
    return connection.updatedAt
  }
  const diagnosisPlaybooks = listDiagnosisPlaybooks()
  const diagnosisCatalog = diagnosisPlaybooks
    .map((item) => `${item.id}（${item.name}，需要 ${item.requires.join(' + ')}）`)
    .join('；')

  /** 从工具结果提取一行摘要；只读结构化字段，不读取数据行。 */
  function summarizeToolOutcome(name: string, result: unknown): string | undefined {
    if (!result || typeof result !== 'object') return undefined
    const data = result as Record<string, unknown>
    const numberText = (field: string): string | null => {
      const value = data[field]
      return typeof value === 'number' && Number.isFinite(value) ? String(value) : null
    }
    const text = (field: string): string | null => {
      const value = data[field]
      return typeof value === 'string' && value.trim() ? value.trim() : null
    }

    if (
      name === 'ops_mysql_query' ||
      name === 'ops_postgres_query' ||
      name === 'ops_sqlite_query' ||
      name === 'ops_mongodb_find' ||
      name === 'ops_mongodb_aggregate'
    ) {
      const rows = numberText('rowCount') ?? numberText('returnedRows')
      const duration = numberText('durationMs')
      return rows ? `返回 ${rows} 行${duration ? `，耗时 ${duration}ms` : ''}` : undefined
    }
    if (name === 'ops_explain_query') {
      const cost = numberText('totalCost')
      const rows = numberText('estimatedScanRows')
      return `总成本 ${cost ?? '—'}，预估扫描 ${rows ?? '—'} 行`
    }
    if (name === 'ops_compare_sql_plans') {
      const verdict = text('verdict')
      return verdict ? `对比结果：${verdict}` : undefined
    }
    if (name === 'ops_run_diagnosis') {
      return text('conclusion') ?? undefined
    }
    if (name === 'ops_redis_overview') {
      const version = text('version')
      const dbs = numberText('totalDatabases')
      return version ? `Redis ${version}${dbs ? `，${dbs} 个库` : ''}` : undefined
    }
    if (name === 'ops_redis_scan') {
      const keys = numberText('returnedKeys')
      return keys ? `扫描到 ${keys} 个键` : undefined
    }
    if (name === 'ops_ssh_metrics') return hostSummary(data)
    if (name === 'ops_server_health' || name === 'ops_server_health_trend') {
      return text('summary') ?? undefined
    }
    if (name === 'ops_mysql_write') {
      const affected = numberText('affectedRows')
      return affected ? `影响 ${affected} 行` : undefined
    }
    if (name === 'ops_redis_write') {
      const command = text('command')
      return command ? `执行 ${command}` : undefined
    }
    if (name === 'ops_sftp_write') {
      const path = text('path')
      return path ? `写入 ${path}` : undefined
    }
    return undefined
  }

  /** 记录一次成功使用；诊断等多连接工具逐个连接记录。失败静默。 */
  function rememberSuccess(
    name: string,
    input: Record<string, unknown>,
    result: unknown
  ): void {
    if (!options.remember) return
    const ids = new Set<string>()
    for (const field of ['connectionId', 'sqlConnectionId', 'sshConnectionId']) {
      const value = input[field]
      if (typeof value === 'string' && value) ids.add(value)
    }
    if (ids.size === 0) return
    const summary = summarizeToolOutcome(name, result)
    for (const connectionId of ids) {
      try {
        options.remember({
          connectionId,
          tool: name,
          sql: typeof input.sql === 'string' ? input.sql : undefined,
          summary
        })
      } catch {
        // 记忆失败不影响工具调用
      }
    }
  }

  /** 统一做作用域校验与审计；作用域检查先于任何连接解析。 */
  function guarded(
    name: string,
    handler: (input: Record<string, unknown>) => Promise<unknown>,
    validate?: (input: Record<string, unknown>) => void
  ): (input: Record<string, unknown>) => Promise<unknown> {
    return async (input) => {
      const started = Date.now()
      const base: Omit<AiAuditEntry, 'status' | 'durationMs'> = {
        at: new Date().toISOString(),
        source: 'agent',
        tool: name,
        ...(options.taskId && {taskId:options.taskId()}),
        args: '{}'
      }

      try {
        // 未通过白名单校验的输入可能包含日志、SQL 或凭据，不得写入审计。
        validate?.(input)
        base.connectionId = typeof input.connectionId === 'string' ? input.connectionId : undefined
        base.args = name === 'ops_change_preview' || /^ops_(?:log_|lb_|llm_|server_|module_|file_|host_|network_|ssh_|systemd_|process_|service_)/.test(name) || name === 'ops_deploy_plan' || name === 'ops_env_init_plan' || name.startsWith('ops_k8s_') || name.startsWith('ops_project_release_') ? '{}' : summarizeAuditArgs(input)
        if (base.connectionId) assertInScope(options.scope(), base.connectionId)
        const result = await handler(input)
        if (name === 'ops_change_preview' && result && typeof result === 'object') {
          const preview = result as Record<string, unknown>
          const target = preview.target && typeof preview.target === 'object' ? preview.target as Record<string, unknown> : undefined
          if (typeof target?.connectionId === 'string' && target.connectionId) {
            base.connectionId = target.connectionId
          }
          const idempotency = preview.idempotency && typeof preview.idempotency === 'object' ? preview.idempotency as Record<string, unknown> : undefined
          base.args = summarizeAuditArgs({
            targetTool: preview.tool,
            previewId: preview.previewId,
            planHash: preview.planHash,
            previewHash: preview.previewHash,
            status: preview.status,
            alreadySatisfied: idempotency?.alreadySatisfied === true,
            conflictCount: Array.isArray(preview.conflicts) ? preview.conflicts.length : 0,
            evidenceRef: preview.evidenceRef
          })
        }
        if (name === 'ops_module_preview' && result && typeof result === 'object') {
          const { action, planId, planHash } = result as Record<string, unknown>
          base.args = summarizeAuditArgs({ action, planId, planHash })
        }
        if ((name.endsWith('_plan') || name === 'ops_file_diff') && (name === 'ops_file_diff' || name === 'ops_host_change_plan' || name.startsWith('ops_k8s_') || name === 'ops_env_init_plan' || name === 'ops_deploy_plan' || name === 'ops_lb_plan' || name === 'ops_llm_plan' || name === 'ops_project_release_plan') && result && typeof result === 'object') {
          const { planId, planHash } = result as Record<string, unknown>
          base.args = summarizeAuditArgs({ planId, planHash })
        }
        const outcome = result && typeof result === 'object' ? result as Record<string, unknown> : undefined
        const failedProbe = (name.startsWith('ops_lb_') || name === 'ops_llm_verify' || name === 'ops_server_health' || name === 'ops_network_probe' || name === 'ops_module_query') && outcome?.ok === false
        if (base.args === '{}' && typeof outcome?.evidenceRef === 'string' && /^\w+:[a-f0-9-]{36}$/.test(outcome.evidenceRef))
          base.args = summarizeAuditArgs({ evidenceRef: outcome.evidenceRef, ...(name === 'ops_module_query' && { action:outcome.action }) })
        void options.audit({ ...base, status: failedProbe ? 'error' : 'ok', durationMs: Date.now() - started })
        if (!failedProbe) rememberSuccess(name, input, result)
        return result
      } catch (cause) {
        void options.audit({
          ...base,
          status: 'error',
          durationMs: Date.now() - started,
          error: cause instanceof Error ? cause.message : String(cause)
        })
        throw cause
      }
    }
  }

  /** 写工具包装：在范围与审计之外，额外记录审批结果。 */
  function guardedWrite(
    name: string,
    handler: (
      input: Record<string, unknown>,
      markApproval: (approval: 'allowed' | 'denied') => void
    ) => Promise<unknown>
  ): (input: Record<string, unknown>) => Promise<unknown> {
    return async (input) => {
      const started = Date.now()
      const connectionId = typeof input.connectionId === 'string' ? input.connectionId : undefined
      let approval: 'allowed' | 'denied' | undefined
      const base = {
        at: new Date().toISOString(),
        source: 'agent' as const,
        tool: name,
        taskId: options.taskId?.(),
        connectionId,
        args: receiptWrites.has(name)
          ? '{}' : summarizeAuditArgs(input)
      }

      try {
        const signal=options.taskSignal?.()
        const recheck=()=>{
          try {
            if (connectionId) assertInScope(options.scope(), connectionId)
            if (signal?.aborted || signal!==options.taskSignal?.()) throw Error('任务已取消或授权已切换')
            const reason=options.taskWriteBlock?.()
            if (reason) throw Error(reason)
            const policy=options.getPolicy?.()
            if (policy) {
              const denied = findDeniedWriteTools(policy, name, input)
              if (denied.length > 0 || isWriteToolDenied(policy, name)) {
                throw new PreApprovalBlockedError(
                  'policy_denied',
                  '写工具 ' + (denied.length > 0 ? denied.join('、') : name) + ' 已被本地治理策略禁用'
                )
              }
            }
          } catch (error) {
            approval='denied'
            throw error
          }
        }
        recheck()
        const pCtx = previewContext()
        // 7 步冻结管线 Step 1–3：统一接入 resolveOrPreviewForWrite（含 Step 2 144 硬拒绝槽位、Step 3 缓存预演冲突阻断 / 精确 noop 免审批短路）
        const resolved = await resolveOrPreviewForWrite(name, input, pCtx, { reuseOnly: true })
        if (resolved.kind === 'noop') {
          void options.audit({
            ...base,
            status: 'ok',
            durationMs: Date.now() - started,
            args: summarizeAuditArgs({
              planHash: resolved.receipt.planHash,
              previewHash: resolved.receipt.previewHash,
              status: 'unchanged',
              alreadySatisfied: true,
              evidenceRef: resolved.receipt.evidenceRef
            })
          })
          return resolved.receipt
        }
        const session = {
          tool: name,
          input,
          stored: resolved.kind === 'ready' ? resolved.stored : undefined,
          verified: false
        }
        const result = await writeSession.run(session, () =>
          handler(input, (value) => {
            approval = value
            if (value === 'allowed') recheck()
          })
        )
        const usesReceipt = receiptWrites.has(name)
        const noop = isChangeNoopReceipt(result) || unchangedTarget(name, result)
        const receipt = usesReceipt && result && typeof result === 'object' ? result as Record<string, unknown> : null
        if (receipt) {
          const { planId, planHash, previewHash, approvalId, deployId, runId, status, recovery, backup, evidenceRef, verified, action, targetIds, resourceId, alreadySatisfied } = receipt
          base.args = summarizeAuditArgs({ planId, planHash, previewHash, approvalId, deployId, runId, status, recovery, backup, evidenceRef, verified, action, targetIds, resourceId, ...(alreadySatisfied ? { alreadySatisfied } : {}) })
        }
        const failedPlan = !noop && ((usesReceipt && (receipt?.status !== 'succeeded' || receipt.ok === false || receipt.verified===false)) ||
          !!acpToolFailure(name,result))
        void options.audit({
          ...base,
          status: failedPlan ? 'error' : 'ok',
          durationMs: Date.now() - started,
          ...(approval && {approval}), ...(approval==='allowed' && {confirmedBy:'local-user'})
        })
        if (!failedPlan) rememberSuccess(name, input, result)
        return result
      } catch (cause) {
        void options.audit({
          ...base,
          status: 'error',
          durationMs: Date.now() - started,
          error: cause instanceof Error ? cause.message : String(cause),
          ...(approval && {approval}), ...(approval==='allowed' && {confirmedBy:'local-user'})
        })
        throw cause
      }
    }
  }
  return {
    options: wrappedOptions,
    artifacts,
    peekers,
    toolSchemas,
    previewContext,
    verifyWriteCommit,
    targetRevision,
    diagnosisPlaybooks,
    diagnosisCatalog,
    guarded,
    guardedWrite
  }
}
