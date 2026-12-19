import type { AiGovernancePolicy } from '../../shared/api'

/** 允许被本地策略禁用的写工具；新增写工具时需同步此白名单。 */
export const DENIABLE_WRITE_TOOLS = [
  'ops_create_inspection_plan',
  'ops_mysql_write',
  'ops_postgres_write',
  'ops_redis_write',
  'ops_sftp_write'
] as const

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
