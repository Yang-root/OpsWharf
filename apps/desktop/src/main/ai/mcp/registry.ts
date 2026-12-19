import type { McpToolDefinition } from './server'
import { createToolContext, type OpsToolContext, type OpsToolOptions } from './tools/context'
import { createDatabaseTools } from './tools/database.tools'
import { createSshTools } from './tools/ssh.tools'
import { createDockerTools } from './tools/docker.tools'
import { createWorkflowTools } from './tools/workflow.tools'
import { createInspectionTools } from './tools/inspection.tools'
import { createDiagnosisTools } from './tools/diagnosis.tools'
import { createIncidentTools } from './tools/incident.tools'
import { createFaultTools } from './tools/fault.tools'
import { createReleaseTools } from './tools/release.tools'
import { createKnowledgeTools } from './tools/knowledge.tools'

/** 拆分前的固定工具顺序；聚合结果必须严格按此顺序输出。 */
export const EXPECTED_TOOL_ORDER = [
  'ops_list_connections',
  'ops_mysql_query',
  'ops_postgres_query',
  'ops_sqlite_query',
  'ops_mongodb_find',
  'ops_mongodb_aggregate',
  'ops_explain_query',
  'ops_compare_sql_plans',
  'ops_render_chart',
  'ops_redis_overview',
  'ops_redis_scan',
  'ops_redis_inspect',
  'ops_redis_command',
  'ops_ssh_metrics',
  'ops_run_diagnosis',
  'ops_mysql_write',
  'ops_postgres_write',
  'ops_redis_write',
  'ops_ssh_list_dir',
  'ops_sftp_write',
  'ops_workflow_start',
  'ops_workflow_list',
  'ops_runbook_list',
  'ops_runbook_detail',
  'ops_runbook_run',
  'ops_release_list',
  'ops_release_detail',
  'ops_release_observation',
  'ops_release_deploy',
  'ops_release_rollback',
  'ops_release_promote',
  'ops_release_tickets',
  'ops_release_batch',
  'ops_release_batch_detail',
  'ops_docker_ps',
  'ops_docker_logs',
  'ops_docker_action',
  'ops_service_status',
  'ops_service_logs',
  'ops_service_action',
  'ops_docker_deploy',
  'ops_ssh_run_script',
  'ops_create_inspection_plan',
  'ops_task_history',
  'ops_handover_report',
  'ops_incident_analysis',
  'ops_incident_impact',
  'ops_incident_topology',
  'ops_incident_investigate',
  'ops_incident_diagnose',
  'ops_incident_brief',
  'ops_alert_correlation',
  'ops_knowledge_search',
  'ops_storage_scan',
  'ops_storage_cleanup',
  'ops_fault_list',
  'ops_fault_detail',
  'ops_fault_recover',
  'ops_postmortem_draft',
  'ops_collaborate'
] as const

export interface DomainToolFactory {
  domain: string
  create: (context: OpsToolContext) => McpToolDefinition[]
}

export const DOMAIN_FACTORIES: readonly DomainToolFactory[] = [
  { domain: 'database', create: createDatabaseTools },
  { domain: 'ssh', create: createSshTools },
  { domain: 'docker', create: createDockerTools },
  { domain: 'workflow', create: createWorkflowTools },
  { domain: 'inspection', create: createInspectionTools },
  { domain: 'diagnosis', create: createDiagnosisTools },
  { domain: 'incident', create: createIncidentTools },
  { domain: 'fault', create: createFaultTools },
  { domain: 'release', create: createReleaseTools },
  { domain: 'knowledge', create: createKnowledgeTools }
]

export function createDomainToolLists(context: OpsToolContext): McpToolDefinition[][] {
  return DOMAIN_FACTORIES.map((factory) => factory.create(context))
}

/**
 * 按固定顺序聚合工具：重名、漏项与未预期名称都会直接抛错，禁止静默覆盖或重复注册。
 */
export function aggregateTools(
  lists: readonly (readonly McpToolDefinition[])[],
  expected: readonly string[] = EXPECTED_TOOL_ORDER
): McpToolDefinition[] {
  if (new Set(expected).size !== expected.length) {
    throw new Error('预期工具清单存在重复名称')
  }
  const byName = new Map<string, McpToolDefinition>()
  for (const list of lists) {
    for (const tool of list) {
      if (byName.has(tool.name)) {
        throw new Error(`工具名称重复：${tool.name}`)
      }
      byName.set(tool.name, tool)
    }
  }
  const expectedSet = new Set(expected)
  const missing = expected.filter((name) => !byName.has(name))
  if (missing.length > 0) {
    throw new Error(`缺少预期工具：${missing.join(', ')}`)
  }
  const extra = [...byName.keys()].filter((name) => !expectedSet.has(name))
  if (extra.length > 0) {
    throw new Error(`出现未预期工具：${extra.join(', ')}`)
  }
  return expected.map((name) => byName.get(name)!)
}

export function createRegisteredOpsTools(options: OpsToolOptions): McpToolDefinition[] {
  const context = createToolContext(options)
  const tools = aggregateTools(createDomainToolLists(context))
  return tools.map((tool) => {
    if (!tool.write) return tool
    return {
      ...tool,
      // 只读/草稿模式下在参数解析、作用域解析与业务 handler 之前统一拦截写工具
      handler: async (input) => {
        const blockReason = options.taskWriteBlock?.()
        if (!blockReason) return tool.handler(input)
        const connectionId = typeof input.connectionId === 'string' ? input.connectionId : undefined
        await options.audit({
          at: new Date().toISOString(),
          source: 'agent',
          tool: tool.name,
          connectionId,
          status: 'error',
          durationMs: 0,
          args: '{}',
          error: blockReason,
          approval: 'denied'
        })
        throw new Error(blockReason)
      }
    }
  })
}
