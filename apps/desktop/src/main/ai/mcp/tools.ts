import type { McpToolDefinition } from './server'
import { createRegisteredOpsTools } from './registry'
import type { OpsToolOptions } from './tools/context'

export type { AgentApprovalInput, OpsToolOptions } from './tools/context'

/**
 * 注册运维工具。
 * 写操作与远程脚本统一标注 write，必须经审批；不暴露本地 shell、文件系统与网络工具。
 */
export function createOpsTools(options: OpsToolOptions): McpToolDefinition[] {
  return createRegisteredOpsTools(options)
}
