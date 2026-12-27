import { AgentToolGate } from '../../services/operation-limits'
import { createLbTools } from './tools/lb.tools'
﻿import type { McpToolDefinition } from './server'
import { createToolContext, type OpsToolContext, type OpsToolOptions } from './tools/context'
import { createDatabaseTools } from './tools/database.tools'
import { createModuleTools } from './modules/tools'
import { createMaintenanceTools } from './tools/maintenance.tools'
import { createSshTools } from './tools/ssh.tools'
import { createDockerTools } from './tools/docker.tools'
import { createKubeTools } from './tools/kube.tools'
import { createGraphTools } from './tools/k8s-graph.tools'
import { createProjectTools } from './tools/project.tools'
import { createWorkflowTools } from './tools/workflow.tools'
import { createInspectionTools } from './tools/inspection.tools'
import { createDiagnosisTools } from './tools/diagnosis.tools'
import { createIncidentTools } from './tools/incident.tools'
import { createFaultTools } from './tools/fault.tools'
import { createReleaseTools } from './tools/release.tools'
import { createKnowledgeTools } from './tools/knowledge.tools'
import { createLlmDeployTools } from './tools/llm-deploy.tools'
import { createServerHealthTools } from './tools/server-health.tools'
import { createChangePreviewTools } from './tools/change-preview.tools'
import { createHostProfileTools } from './tools/host-profile.tools'
import { createLogDiagnosticTools } from './tools/log-diagnostics.tools'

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
  'ops_collaborate',
  'ops_env_probe',
  'ops_env_init_plan',
  'ops_env_init_apply',
  'ops_deploy_plan',
  'ops_deploy_execute',
  'ops_deploy_status',
  'ops_deploy_logs',
  'ops_deploy_verify',
  'ops_deploy_rollback',
  'ops_k8s_cluster_plan', 'ops_k8s_cluster_create', 'ops_k8s_cluster_import',
  'ops_k8s_workload_plan', 'ops_k8s_workload_apply', 'ops_k8s_workload_rollback',
  'ops_k8s_status', 'ops_k8s_events', 'ops_k8s_logs',
  'ops_k8s_graph_overview', 'ops_k8s_graph_cluster', 'ops_k8s_graph_node', 'ops_k8s_graph_events',
  'ops_k8s_workloads', 'ops_k8s_workload_logs', 'ops_k8s_scale_deployment', 'ops_k8s_update_image', 'ops_k8s_rollback_deployment',
  'ops_project_release_plan','ops_project_release_execute','ops_project_release_verify','ops_project_release_rollback',
  'ops_ssh_task_guide', 'ops_host_overview', 'ops_process_list', 'ops_systemd_status', 'ops_network_probe',
  'ops_file_read', 'ops_file_search', 'ops_file_diff', 'ops_file_apply', 'ops_file_restore',
  'ops_host_change_plan', 'ops_host_change_apply',
  'ops_module_catalog', 'ops_module_open', 'ops_module_query', 'ops_module_preview', 'ops_module_apply',
  'ops_lb_plan','ops_lb_precheck','ops_lb_apply','ops_lb_status','ops_lb_verify','ops_lb_adjust','ops_lb_rollback',
  'ops_llm_probe','ops_llm_plan','ops_llm_apply','ops_llm_status','ops_llm_verify','ops_llm_logs','ops_llm_stop','ops_llm_rollback','ops_llm_uninstall','ops_llm_register_provider',
  'ops_server_health','ops_server_health_trend','ops_change_preview',
  'ops_host_profile','ops_host_profile_find','ops_log_diagnose'
] as const

export interface DomainToolFactory {
  domain: string
  create: (context: OpsToolContext) => McpToolDefinition[]
}

export const DOMAIN_FACTORIES: readonly DomainToolFactory[] = [
  { domain: 'database', create: createDatabaseTools },
  { domain: 'modules', create: createModuleTools },
  { domain: 'maintenance', create: createMaintenanceTools },
  { domain: 'ssh', create: createSshTools },
  { domain: 'docker', create: createDockerTools },
  { domain: 'kubernetes', create: createKubeTools },
  { domain: 'k8sGraph', create: createGraphTools },
  { domain: 'project', create: createProjectTools },
  { domain: 'workflow', create: createWorkflowTools },
  { domain: 'inspection', create: createInspectionTools },
  { domain: 'diagnosis', create: createDiagnosisTools },
  { domain: 'incident', create: createIncidentTools },
  { domain: 'fault', create: createFaultTools },
  { domain: 'release', create: createReleaseTools },
  { domain: 'knowledge', create: createKnowledgeTools },
  { domain: 'loadBalancing', create: createLbTools },
  { domain: 'llmDeploy', create: createLlmDeployTools },
  { domain: 'serverHealth', create: createServerHealthTools },
  { domain: 'changePreview', create: createChangePreviewTools },
  { domain: 'hostProfile', create: createHostProfileTools },
  { domain: 'logDiagnostics', create: createLogDiagnosticTools }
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
  // P4：将全部已注册工具的 inputSchema 注入 context.toolSchemas，供 ops_change_preview 严格白名单过滤
  for (const tool of tools) {
    context.toolSchemas.set(tool.name, tool.inputSchema)
  }
  const gate=new AgentToolGate()
  return tools.map(tool=>({
    ...tool,
    handler:async input=>{
      const write=!!tool.write
      const reason=(write && options.taskWriteBlock?.()) || (options.taskSignal?.()?.aborted && '任务已取消')
      const release=reason || gate.enter(write)
      if(typeof release==='string') {
        await options.audit({at:new Date().toISOString(),source:'agent',tool:tool.name,taskId:options.taskId?.(),
          connectionId:typeof input.connectionId==='string'?input.connectionId:undefined,
          status:'error',durationMs:0,args:'{}',error:release,...(write && {approval:'denied'})})
        throw Error(release)
      }
      try { return await tool.handler(input) }
      finally { release() }
    }
  }))
}
