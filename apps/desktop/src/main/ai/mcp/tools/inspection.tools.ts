import type { McpToolDefinition } from '../server'
import { createInspectionPlan, planSchema } from '../inspection-plan'
import { listScheduledRuns } from '../../../models/scheduled-task.repository'
import { selectRunHistory } from '../../history-context'
import { generateHandoverReport } from '../../../services/handover.service'
import type { OpsToolContext } from './context'
import { optionalString, optionalNumber } from './helpers'

export function createInspectionTools(context: OpsToolContext): McpToolDefinition[] {
  const { options, guarded, guardedWrite } = context
  return [
    {
      name: 'ops_create_inspection_plan',
      write: true,
      description: '根据自然语言创建并启用只读定时巡检。仅支持本机每天、周一至周五或每周指定一天，仅留工作台。主机指标用 ssh-host-metrics，容器健康用 ssh-docker-health。目标、时间、频率不明时先询问。要求外发、自动处置或其他时区时不得擅自改为本地计划。审批前不保存，禁止重复提交。',
      inputSchema: planSchema,
      handler: guardedWrite('ops_create_inspection_plan', (input, mark) => createInspectionPlan(input, options, mark))
    },
    {
      name: 'ops_task_history',
      description:
        '列出最近的定时巡检任务运行记录（只读）。可按任务 ID 或连接 ID 过滤，最多返回 20 条。返回任务名、状态、时间、成功 / 失败数、逐项结果、AI 分析摘要与自动转故障事件计数；当前任务有作用域时，范围外连接明细与跨连接摘要会被剔除。本工具不会触发任务、补跑或修改任何记录。',
      inputSchema: {
        type: 'object',
        properties: {
          taskId: { type: 'string', description: '可选：只看指定任务的运行记录' },
          connectionId: {
            type: 'string',
            description: '可选：只看包含该连接的运行结果；有作用域时连接必须在范围内'
          },
          limit: {
            type: 'integer',
            minimum: 1,
            maximum: 20,
            description: '返回条数，默认 5'
          }
        },
        additionalProperties: false
      },
      handler: guarded('ops_task_history', async (input) => {
        const taskId = optionalString(input, 'taskId')
        const connectionId = optionalString(input, 'connectionId')
        const limit = optionalNumber(input, 'limit') ?? 5
        // 先取较多记录再按作用域裁剪，避免范围过滤后样本不足
        const runs = await listScheduledRuns({ ...(taskId ? { taskId } : {}), limit: 50 })
        const result = selectRunHistory(runs, options.scope(), {
          ...(connectionId ? { connectionId } : {}),
          limit
        })
        return {
          displayedIn: 'chat',
          note: '只返回运行摘要；完整巡检报告请在定时任务运行历史中查看。回复只概述任务状态与失败连接，不要罗列全部记录或编造结果。',
          runs: result.entries,
          hiddenConnections: result.hiddenConnections,
          hiddenRuns: result.hiddenRuns,
          scopeLimited: options.scope() !== null
        }
      })
    },
    {
      name: 'ops_handover_report',
      description:
        '生成日常巡检与交接班报告（只读）。汇总定时巡检运行、故障事件、告警通知与发布观察，按周期对比上一周期，输出新增 / 持续 / 已恢复异常、待处理项、采集失败与连接覆盖。周期默认 24 小时；当前任务有作用域时只聚合范围内连接。本工具不触发巡检、诊断、恢复或发布，采集失败与数据不足不能当作正常。',
      inputSchema: {
        type: 'object',
        properties: {
          periodHours: {
            type: 'integer',
            minimum: 1,
            maximum: 168,
            description: '统计周期小时数，默认 24'
          }
        },
        additionalProperties: false
      },
      handler: guarded('ops_handover_report', async (input) => {
        const periodHours = optionalNumber(input, 'periodHours')
        const report = await generateHandoverReport(
          periodHours === undefined ? {} : { periodHours },
          { scope: options.scope() }
        )
        return {
          displayedIn: 'chat',
          note: '报告基于本地只读记录聚合。回复先给出整体结论（正常 / 需要关注 / 严重 / 采集不完整），再按新增、遗留与待处理顺序概述；采集失败必须明确说明，不要编造未给出的证据。',
          report
        }
      })
    },
  ]
}
