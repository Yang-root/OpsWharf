import type { AiGovernancePolicy } from '../../shared/api'

import { WRITE_TOOLS } from '../../shared/contracts/write-tools'

export const DENIABLE_WRITE_TOOLS = WRITE_TOOLS.map(tool => tool.name)

export const GOVERNANCE_VERSION = 1

export interface PersistedGovernance {
  version: 1
  policy: AiGovernancePolicy
  updatedAt: string
}

export function defaultGovernancePolicy(): AiGovernancePolicy {
  return { deniedWriteTools: [], requireProdConfirm: true, subagentEnabled: false }
}

export function emptyPersistedGovernance(): PersistedGovernance {
  return {
    version: GOVERNANCE_VERSION,
    policy: defaultGovernancePolicy(),
    updatedAt: new Date(0).toISOString()
  }
}

function normalizeDeniedTools(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const allowed = new Set<string>(DENIABLE_WRITE_TOOLS)
  return [
    ...new Set(
      value.filter((item): item is string => typeof item === 'string' && allowed.has(item))
    )
  ]
}

/** 过滤未知工具名与非法字段；任何异常都回退到默认保守策略。 */
export function normalizePolicy(value: unknown): AiGovernancePolicy {
  const fallback = defaultGovernancePolicy()
  if (!value || typeof value !== 'object') return fallback
  const data = value as Record<string, unknown>
  return {
    deniedWriteTools: normalizeDeniedTools(data.deniedWriteTools),
    requireProdConfirm:
      typeof data.requireProdConfirm === 'boolean'
        ? data.requireProdConfirm
        : fallback.requireProdConfirm,
    // 实验能力：缺失或非法一律关闭
    subagentEnabled:
      typeof data.subagentEnabled === 'boolean' ? data.subagentEnabled : false
  }
}

export function parsePersistedGovernance(value: unknown): PersistedGovernance {
  if (!value || typeof value !== 'object') return emptyPersistedGovernance()
  const data = value as Record<string, unknown>
  if (data.version !== GOVERNANCE_VERSION) return emptyPersistedGovernance()
  return {
    version: 1,
    policy: normalizePolicy(data.policy),
    updatedAt:
      typeof data.updatedAt === 'string' ? data.updatedAt : new Date(0).toISOString()
  }
}

export function isWriteToolDenied(policy: AiGovernancePolicy, tool: string): boolean {
  return policy.deniedWriteTools.includes(tool)
}

const MODULE_ACTION_WRITE_TOOLS: Readonly<Record<string, string>> = {
  'scheduled.save': 'ops_create_inspection_plan',
  'scheduled.enable': 'ops_create_inspection_plan',
  'infra.scale': 'ops_k8s_scale_deployment',
  'infra.image': 'ops_k8s_update_image',
  'infra.revert': 'ops_k8s_rollback_deployment'
}

export interface EffectiveDeniedToolsContext {
  includesRecovery?: boolean
  moduleAction?: string
}

/**
 * 114 写工具全量联动禁用集合：统一供写守卫、135 只读预演冲突检测与 144 风险卡片复用，
 * 避免不同领域分散硬编码造成规则漂移。
 */
export function resolveEffectiveDeniedTools(
  tool: string,
  params?: Record<string, unknown>,
  context?: EffectiveDeniedToolsContext
): string[] {
  const names = new Set<string>([tool])
  const hasRollbackParam =
    params !== undefined &&
    params.rollbackVersion !== undefined &&
    params.rollbackVersion !== null

  if (tool === 'ops_file_apply' || tool === 'ops_file_restore') {
    names.add('ops_sftp_write')
  } else if (tool === 'ops_sftp_write') {
    names.add('ops_file_apply')
  }

  if (tool === 'ops_docker_deploy' || tool === 'ops_deploy_execute' || tool === 'ops_deploy_rollback') {
    names.add('ops_docker_deploy')
    names.add('ops_deploy_execute')
    if (tool === 'ops_deploy_rollback' || hasRollbackParam || context?.includesRecovery) {
      names.add('ops_deploy_rollback')
    }
  }

  if (tool === 'ops_lb_apply' || tool === 'ops_lb_adjust') {
    names.add('ops_lb_rollback')
  }

  if (tool === 'ops_project_release_execute' && context?.includesRecovery) {
    names.add('ops_project_release_rollback')
  }

  if (tool === 'ops_llm_apply' && (hasRollbackParam || context?.includesRecovery)) {
    names.add('ops_llm_rollback')
  }

  if (tool === 'ops_module_apply') {
    const action =
      context?.moduleAction ??
      (typeof params?.action === 'string' ? params.action : undefined)
    const mapped = action ? MODULE_ACTION_WRITE_TOOLS[action] : undefined
    if (mapped) names.add(mapped)
  }

  return [...names]
}

/** 返回在当前本地治理策略下实际命中禁用的工具名列表（空数组表示未命中）。 */
export function findDeniedWriteTools(
  policy: AiGovernancePolicy | undefined,
  tool: string,
  params?: Record<string, unknown>,
  context?: EffectiveDeniedToolsContext
): string[] {
  if (!policy) return []
  return resolveEffectiveDeniedTools(tool, params, context).filter((name) =>
    isWriteToolDenied(policy, name)
  )
}
