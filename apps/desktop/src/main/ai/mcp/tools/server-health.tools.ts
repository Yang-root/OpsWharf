import type { McpToolDefinition } from '../server'
import type { OpsToolContext } from './context'
import { assertInScope } from '../../scope'
import { SERVER_HEALTH_SECTIONS } from '../../../../shared/contracts/server-health'
import {
  collectServerHealth,
  getServerHealthHistory
} from '../../../services/server-health.service'
import {
  createTrendEvidenceRef,
  downsampleTrendPoints,
  validateHistoryInput,
  validateSnapshotInput
} from '../../../services/server-health.model'
import { CONNECTION_ID, requiredString } from './helpers'

type Args = Record<string, unknown>

export function createServerHealthTools({
  options,
  guarded
}: OpsToolContext): McpToolDefinition[] {
  function requireAuthorizedHost(args: Args) {
    const connectionId = requiredString(args, 'connectionId')
    assertInScope(options.scope(), connectionId)
    const revision = options.scopeRevision?.(connectionId)
    const signal = options.taskSignal?.()
    if (!revision || !signal || signal.aborted) {
      throw new Error('授权目标或任务已失效，请重新选择 SSH 范围')
    }
    return { connectionId, revision, signal }
  }

  return [
    {
      name: 'ops_server_health',
      description:
        '对已授权 SSH 主机执行按需组合的只读服务器状态监测（与「服务器监测」面板同源）：支持 CPU/系统、GPU（多卡/驱动/显存/温度/功耗/ECC/进程）、内存/Swap/OOM、磁盘/inode/IO/SMART/RAID/LVM、网络/端口/TCP/本地 DNS、进程/线程/僵尸/FD/失败 systemd 单元。全只读免审批，缺失项或无 GPU 如实说明。',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['connectionId'],
        properties: {
          connectionId: CONNECTION_ID,
          sections: {
            type: 'array',
            minItems: 1,
            maxItems: SERVER_HEALTH_SECTIONS.length,
            uniqueItems: true,
            items: { type: 'string', enum: [...SERVER_HEALTH_SECTIONS] },
            description: '按需采集维度；省略时采集全部 6 类'
          },
          topN: {
            type: 'integer',
            minimum: 1,
            maximum: 20,
            description: 'Top CPU/内存进程数量，默认 10'
          }
        }
      },
      handler: guarded(
        'ops_server_health',
        async (input) => {
          const { revision, signal } = requireAuthorizedHost(input)
          return collectServerHealth(
            { ...input, expectedRevision: revision },
            {
              ownerId: `agent:${options.taskId?.() ?? 'session'}`,
              signal
            }
          )
        },
        (input) => {
          if ('expectedRevision' in input) {
            throw new Error('禁止从工具参数传入连接修订')
          }
          validateSnapshotInput(input)
        }
      )
    },
    {
      name: 'ops_server_health_trend',
      description:
        '只读查询已授权 SSH 主机在当前会话主进程内存中保留的近 5/15/30 分钟短期监测趋势汇总、关键采样点与一行摘要，零额外 SSH 连接。无样本时如实返回空趋势，不编造历史。',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['connectionId'],
        properties: {
          connectionId: CONNECTION_ID,
          minutes: {
            type: 'integer',
            enum: [5, 15, 30],
            description: '查询时间窗口（分钟），可选 5 / 15 / 30，默认 30'
          }
        }
      },
      handler: guarded(
        'ops_server_health_trend',
        async (input) => {
          const { revision } = requireAuthorizedHost(input)
          const history = await getServerHealthHistory(input, { expectedRevision: revision })
          return {
            ...history,
            points: downsampleTrendPoints(history.points, 36),
            evidenceRef: createTrendEvidenceRef(),
            untrusted: true
          }
        },
        (input) => {
          validateHistoryInput(input)
        }
      )
    }
  ]
}
