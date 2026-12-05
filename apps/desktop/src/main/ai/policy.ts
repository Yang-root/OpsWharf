/** ACP 权限请求的本地策略：只读允许，变更询问，未知拒绝。 */

import type { AiApprovalRisk, Environment } from '../../shared/api'

export type PermissionDecision = 'allow' | 'ask' | 'deny'

export interface PermissionToolInfo {
  kind?: string | null
  name?: string | null
  title?: string | null
}

export interface PermissionOptionInfo {
  optionId: string
  name: string
  kind: string
}

const READ_KINDS = new Set(['read', 'search', 'fetch', 'think'])
const ASK_KINDS = new Set(['edit', 'delete', 'move', 'execute'])

/**
 * 当前阶段不提供任何写工具，因此变更类请求进入 ask 由用户决定；
 * 未知类型一律拒绝，避免新增工具后默认放行。
 */
export function decidePermission(tool: PermissionToolInfo): PermissionDecision {
  const kind = tool.kind ?? ''
  if (READ_KINDS.has(kind)) return 'allow'
  if (ASK_KINDS.has(kind)) return 'ask'
  return 'deny'
}

/**
 * 审批风险分级：只读为低；变更类在非生产为中、生产为高；未知类型按高处理。
 * 仅影响界面提示与确认强度，不改变 decidePermission 的决策。
 */
export function classifyApprovalRisk(
  tool: PermissionToolInfo,
  env?: Environment
): AiApprovalRisk {
  const kind = tool.kind ?? ''
  if (READ_KINDS.has(kind)) return 'low'
  if (ASK_KINDS.has(kind)) return env === 'prod' ? 'high' : 'medium'
  return 'high'
}

/** 按决策选择协议选项；找不到对应选项返回 null（按取消处理）。 */
export function pickPermissionOption(
  options: readonly PermissionOptionInfo[],
  decision: PermissionDecision
): string | null {
  const wanted =
    decision === 'allow' ? ['allow_once', 'allow_always'] : ['reject_once', 'reject_always']
  for (const kind of wanted) {
    const option = options.find((item) => item.kind === kind)
    if (option) return option.optionId
  }
  return null
}
