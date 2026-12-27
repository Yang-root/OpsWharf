import { fileReceipt } from './delivery'
import type { AgentTaskEvent } from '../../../shared/contracts/agent-task'
import { isChangeNoopReceipt, NOOP_SHORT_CIRCUIT_TOOLS } from '../../services/change-preview.model'

/** 历史查询可正常返回失败记录，只有执行工具需要核对部署终态。 */
const deploymentActions = new Set([
  'ops_lb_apply','ops_lb_adjust','ops_lb_rollback',
  'ops_project_release_execute','ops_project_release_rollback',
  'ops_k8s_cluster_create', 'ops_k8s_cluster_import', 'ops_k8s_workload_apply', 'ops_k8s_workload_rollback',
  'ops_k8s_scale_deployment', 'ops_k8s_update_image', 'ops_k8s_rollback_deployment',
  'ops_env_init_apply', 'ops_deploy_execute', 'ops_deploy_rollback',
  'ops_docker_deploy', 'ops_release_deploy', 'ops_release_promote',
  'ops_release_rollback', 'ops_release_batch',
  'ops_llm_apply', 'ops_llm_stop', 'ops_llm_rollback', 'ops_llm_uninstall', 'ops_llm_register_provider'
])

/** Summarize actual item receipts by input position. Never echo remote messages or names. */
export function batchIssue(result: unknown): string | undefined {
  const data = result as {items?: unknown, results?: unknown} | null
  const rows = data?.items ?? data?.results
  if (!Array.isArray(rows) || !rows.length) return
  const passed: number[] = [], failed: number[] = [], unknown: number[] = []
  rows.forEach((row,i)=>{
    const status = row?.status
    if (row?.ok === false || row?.success === false || row?.verified === false || row?.healthStatus === 'failed' ||
        ['failed','rolled_back','partial'].includes(status)) failed.push(i+1)
    else if (status === 'succeeded' || (!status && (row?.ok === true || row?.success === true))) passed.push(i+1)
    else unknown.push(i+1)
  })
  const list = (label:string, ids:number[]) => ids.length ?
    label + '第 ' + ids.slice(0,10).join('、') + ' 项' + (ids.length > 10 ? '等共 ' + ids.length + ' 项' : '') : ''
  if (failed.length || unknown.length) return [list('已成功',passed),list('未通过',failed),list('待核对',unknown)]
    .filter(Boolean).join('，') + '。先核对未决项，仅对失败项重新规划，不得整批重放。'
}

export function unchangedTarget(name: string, result: unknown): boolean {
  const data = result as Record<string,unknown> | null
  if (isChangeNoopReceipt(result) && NOOP_SHORT_CIRCUIT_TOOLS.has(name)) return true
  if (data?.status !== 'unchanged' || data.ok !== true || data.verified !== true ||
      typeof data.evidenceRef !== 'string' || !data.evidenceRef || data.approvalId) return false
  return name === 'ops_sftp_write' || name === 'ops_service_action' &&
    (data.action === 'start' && data.state === 'active' || data.action === 'stop' && data.state === 'inactive')
}

export function acpToolFailure(name: string, result: unknown): string | undefined {
  const data = result && typeof result === 'object' ? result as Record<string, unknown> : {}
  if (unchangedTarget(name,result)) return
  if (name === 'ops_release_batch' || deploymentActions.has(name) && Array.isArray(data.results)) {
    const issue = batchIssue(data)
    if (issue) return issue
    if (name === 'ops_release_batch' && (!Array.isArray(data.items) || !data.items.length)) return '缺少批量发布明细，请核对原计划'
  }
  if (['ops_file_apply','ops_sftp_write','ops_file_restore'].includes(name) && !fileReceipt(name,result))
    return '文件缺少写后回读校验值，需核对原目标和备份'
  if ((name === 'ops_deploy_verify' || name === 'ops_llm_verify') && data.ok !== true) return '缺少部署复验成功回执'
  if (['ops_llm_stop', 'ops_llm_uninstall', 'ops_llm_register_provider'].includes(name) &&
      (data.status !== 'succeeded' || data.verified !== true))
    return '大模型受控变更未确认完成或缺少核验回执'
  if (['ops_docker_deploy','ops_deploy_execute','ops_deploy_rollback','ops_llm_apply','ops_llm_rollback'].includes(name) &&
      (data.healthStatus !== 'passed' || data.recovery))
    return '部署健康检查未通过或已进入恢复流程，不能确认本次发布成功'
  if (name === 'ops_runbook_run' && data.status !== 'succeeded') return '手册尚未验证成功，请核对步骤回执'
  if (name === 'ops_module_apply' && (data.status !== 'succeeded' || data.verified !== true))
    return data.status === 'submitted' ? '任务已提交，尚需查询原记录核验' : '模块变更未确认，请核对原页面'
  if (data.verified === false || data.healthStatus === 'failed' || data.verifyStatus === 'failed' ||
      data.status === 'partial' || data.status === 'partial_failure' || data.status === 'rolled_back' ||
      (Array.isArray(data.results) && data.results.some(row => row?.ok === false || row?.success === false || row?.verified === false || row?.healthStatus === 'failed' || ['failed','cancelled','partial','rolled_back','unknown'].includes(row?.status)))) {
    return '存在未通过的验证、部分失败或回滚，请逐项核对实际状态'
  }
  if (data.ok === false || data.success === false || data.isError === true) {
    return `工具 ${name} 返回失败，请核对原始回执`
  }
  if (deploymentActions.has(name) && (data.status !== 'succeeded' || data.healthStatus === 'failed')) {
    return '部署未确认成功，请按原记录核对执行与健康状态'
  }
  if (['ops_file_apply', 'ops_sftp_write', 'ops_file_restore', 'ops_host_change_apply', 'ops_service_action'].includes(name) &&
      (data.status !== 'succeeded' || data.verified !== true)) return 'SSH 变更未复验，请在工作区接管'
  if (name === 'ops_ssh_run_script' &&
      (data.status !== 'succeeded' || data.exitCode !== 0 || data.verifyStatus !== 'passed')) {
    return 'SSH 脚本执行或验证未确认成功，请核对原运行记录'
  }
  return undefined
}

/** 待办重排或删除后，仍按这一轮的完整事件核对失败和未决审批。 */
export function reviewAcpEvents(events: AgentTaskEvent[]) {
  const issues = new Set<string>()
  const pending = new Set<string>()
  const approved = new Set<string>()
  const failures = new Map<string,string>()
  let hasAction = false
  for (const event of events) {
    if (event.type === 'tool_call' || event.type === 'tool_result' || event.type === 'approval') {
      hasAction = true
    }
    if (event.type === 'tool_result') {
      const result = event.payload
      const key = JSON.stringify([event.taskId,event.stepId,result.tool,result.checkKey])
      if (!result.ok) {
        const failure = result.error || `工具 ${result.tool} 执行失败`
        if (result.checkKey && !result.write) failures.set(key,failure)
        else issues.add(failure)
      } else if (!result.write && result.checkKey && result.evidenceRef) {
        failures.delete(key)
      }
      if (result.write) {
        if (result.approvalId) {
          if (!approved.delete(result.approvalId)) issues.add('变更回执与审批编号不匹配')
        } else if (result.attemptId) {
          // M135-5：仅当写工具失败且明确标记审批前阻断（conflict/policy_denied/hard_blocked）时豁免缺审批号；
          // result.ok === true && result.write && !result.approvalId 永不豁免。
          if (!(!result.ok && result.preApprovalBlocked)) {
            issues.add('缺少本次变更审批编号')
          }
        } else if (approved.size === 1) {
          // 旧版记录没有尝试编号，仅兼容唯一待核对的许可。
          approved.clear()
        }
      }
    }
    if (event.type === 'approval') {
      const { approvalId, status, hardBlockRuleId } = event.payload
      if (status === 'requested') pending.add(approvalId)
      else pending.delete(approvalId)
      if (status === 'allowed') approved.add(approvalId)
      if (status === 'denied') issues.add('审批已拒绝，变更未执行')
      if (status === 'expired') issues.add('审批已过期，变更未执行')
      if (status === 'revised') issues.add('已退回修改，变更未执行')
      if (status === 'hard_blocked') {
        issues.add(
          hardBlockRuleId
            ? `命中安全红线（${hardBlockRuleId}），已硬拒绝且未执行`
            : '命中安全红线，已硬拒绝且未执行'
        )
      }
    }
  }
  if (pending.size) issues.add('审批尚未完成，请核对变更状态')
  for (const reason of failures.values()) issues.add(reason)
  if (approved.size) issues.add('已审批但缺少变更回执，请人工核对，勿重复提交')
  return { issues, hasAction }
}
