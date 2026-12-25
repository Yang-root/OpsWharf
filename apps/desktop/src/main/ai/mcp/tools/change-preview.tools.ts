import type { McpToolDefinition } from '../server'
import { previewChange, PREVIEWABLE_WRITE_TOOLS } from '../../../services/change-preview.service'
import type { OpsToolContext } from './context'

/**
 * 135 统一只读变更预演工具（write=false）：
 * - 零副作用、免写审批、在 read_only / draft / change 模式下均可调用；
 * - 白名单提取全部关联连接强校验 assertInScope + scopeRevision；
 * - 绝不消费既有 planId、不延长私有计划池 TTL、不耗尽写预览池。
 */
export function createChangePreviewTools(context: OpsToolContext): McpToolDefinition[] {
  const { guarded, previewContext } = context
  return [
    {
      name: 'ops_change_preview',
      description:
        '只读变更预演与幂等/冲突检查工具（零副作用、免写审批）。执行任何受控写工具前可先调用本工具预览目标主机/修订摘要、拟执行脚本或文件/配置/crontab/unit 差异、包版本变化、受影响服务、验证与回滚方式；若现状已满足直接返回 noop（无需变更），若存在端口/重名/文件/修订/锁占用/前置条件/策略禁用等冲突则返回结构化冲突项与修复建议。',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['tool', 'params'],
        properties: {
          tool: {
            type: 'string',
            enum: [...PREVIEWABLE_WRITE_TOOLS],
            description: '拟预演的目标写工具名称（仅限已注册受控写工具白名单）'
          },
          params: {
            type: 'object',
            description: '目标写工具的业务参数对象（禁止传入凭据、私钥、明文 Token 或 revision）'
          }
        }
      },
      handler: guarded(
        'ops_change_preview',
        async (input) => {
          const tool = typeof input.tool === 'string' ? input.tool.trim() : ''
          const params =
            input.params && typeof input.params === 'object' && !Array.isArray(input.params)
              ? (input.params as Record<string, unknown>)
              : null
          if (!tool || !params) {
            throw new Error('预演参数无效：必须提供合法的 tool 与 params 对象')
          }
          const { preview } = await previewChange(tool, params, previewContext())
          return preview
        },
        (input) => {
          if (!input || typeof input !== 'object' || Array.isArray(input)) {
            throw new Error('预演入参必须是对象')
          }
          const keys = Object.keys(input)
          if (keys.some((k) => k !== 'tool' && k !== 'params') || !Object.hasOwn(input, 'tool') || !Object.hasOwn(input, 'params')) {
            throw new Error('ops_change_preview 仅接受 tool 与 params 字段')
          }
          if (typeof input.tool !== 'string' || !PREVIEWABLE_WRITE_TOOLS.includes(input.tool)) {
            throw new Error('目标写工具不在可预演白名单内')
          }
          if (!input.params || typeof input.params !== 'object' || Array.isArray(input.params)) {
            throw new Error('params 必须是 JSON 对象')
          }
        }
      )
    }
  ]
}
