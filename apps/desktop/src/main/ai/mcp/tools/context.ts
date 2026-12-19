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

export interface AgentApprovalInput {
  title: string
  /** 待执行的 SQL / 命令预览 */
  detail?: string
  kind?: string
  /** 目标连接；用于解析环境与生产二次确认 */
  connectionId?: string
}

export interface OpsToolOptions {
  planContext?: () => { validate: () => Promise<void>; save: SavePlan } | undefined
  /** 当前 prompt 的连接作用域；null 表示不限制。 */
  scope: () => ReadonlySet<string> | null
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
        args: '{}'
      }

      try {
        // 未通过白名单校验的输入可能包含日志、SQL 或凭据，不得写入审计。
        validate?.(input)
        base.connectionId = typeof input.connectionId === 'string' ? input.connectionId : undefined
        base.args = summarizeAuditArgs(input)
        if (base.connectionId) assertInScope(options.scope(), base.connectionId)
        const result = await handler(input)
        void options.audit({ ...base, status: 'ok', durationMs: Date.now() - started })
        rememberSuccess(name, input, result)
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
        connectionId,
        args: summarizeAuditArgs(input)
      }

      try {
        const blockReason = options.taskWriteBlock?.()
        if (blockReason) {
          void options.audit({
            ...base,
            status: 'error',
            durationMs: 0,
            error: blockReason,
            approval: 'denied'
          })
          throw new Error(blockReason)
        }
        if (connectionId) assertInScope(options.scope(), connectionId)
        const policy = options.getPolicy?.()
        if (policy && isWriteToolDenied(policy, name)) {
          const message = `写工具 ${name} 已被本地治理策略禁用`
          void options.audit({
            ...base,
            status: 'error',
            durationMs: 0,
            error: message,
            approval: 'denied'
          })
          throw new Error(message)
        }
        const result = await handler(input, (value) => {
          approval = value
        })
        void options.audit({
          ...base,
          status: 'ok',
          durationMs: Date.now() - started,
          ...(approval ? { approval, confirmedBy: 'local-user' } : {})
        })
        rememberSuccess(name, input, result)
        return result
      } catch (cause) {
        void options.audit({
          ...base,
          status: 'error',
          durationMs: Date.now() - started,
          error: cause instanceof Error ? cause.message : String(cause),
          ...(approval ? { approval, confirmedBy: 'local-user' } : {})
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
