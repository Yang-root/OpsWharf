import { acpToolFailure, unchangedTarget } from '../../agent-task/acp-outcome'
import { hostSummary } from '../../../../shared/host-metrics'
import type { AiGovernancePolicy, AiWorkspaceAction } from '../../../../shared/api'
import { createQueryArtifacts } from '../query-artifacts'
import { readConnections } from '../../../models/connection.repository'
import { listDiagnosisPlaybooks } from '../../../services/diagnosis.service'
import { summarizeAuditArgs, type AiAuditEntry } from '../../audit'
import { isWriteToolDenied } from '../../governance.model'
import type { MemoryUseInput } from '../../memory.model'
import { assertInScope } from '../../scope'
import type { SavePlan } from '../inspection-plan'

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

export function createToolContext(options: OpsToolOptions): OpsToolContext {
  const artifacts = createQueryArtifacts()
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
        base.args = /^ops_(?:lb_|llm_|server_|module_|file_|host_|network_|ssh_|systemd_|process_|service_)/.test(name) || name === 'ops_deploy_plan' || name === 'ops_env_init_plan' || name.startsWith('ops_k8s_') || name.startsWith('ops_project_release_') ? '{}' : summarizeAuditArgs(input)
        if (base.connectionId) assertInScope(options.scope(), base.connectionId)
        const result = await handler(input)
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
            if (policy && isWriteToolDenied(policy,name)) throw Error('写工具 '+name+' 已被本地治理策略禁用')
          } catch (error) {
            approval='denied'
            throw error
          }
        }
        recheck()
        const result = await handler(input, (value) => {
          approval = value
          if(value==='allowed') recheck()
        })
        const usesReceipt = receiptWrites.has(name)
        const receipt = usesReceipt && result && typeof result === 'object' ? result as Record<string, unknown> : null
        if (receipt) {
          const { planId, planHash, approvalId, deployId, runId, status, recovery, backup, evidenceRef, verified, action, targetIds, resourceId } = receipt
          base.args = summarizeAuditArgs({ planId, planHash, approvalId, deployId, runId, status, recovery, backup, evidenceRef, verified, action, targetIds, resourceId })
        }
        const failedPlan = (usesReceipt && !unchangedTarget(name,result) && (receipt?.status !== 'succeeded' || receipt.ok === false || receipt.verified===false)) ||
          !!acpToolFailure(name,result)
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
    options,
    artifacts,
    targetRevision,
    diagnosisPlaybooks,
    diagnosisCatalog,
    guarded,
    guardedWrite
  }
}
