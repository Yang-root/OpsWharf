import type { McpToolDefinition } from '../server'
import { groupTargets } from '../../../services/diagnosis-templates'
import { runDiagnosis } from '../../../services/diagnosis.service'
import { runCollaborationTasks } from '../../collaboration'
import { MAX_COLLABORATION_TASKS, normalizeCollaborationTasks } from '../../collaboration.model'
import { assertInScope } from '../../scope'
import type { OpsToolContext } from './context'
import { CONNECTION_ID, requiredString, optionalString } from './helpers'

export function createDiagnosisTools(context: OpsToolContext): McpToolDefinition[] {
  const { options, guarded, diagnosisPlaybooks, diagnosisCatalog } = context
  return [
    {
      name: 'ops_run_diagnosis',
      description:
        `运行只读诊断剧本。多主机对比请用 host-group 和 sshConnectionIds，不传单连接字段。初步排查可选 adaptive-triage 按指标追加检查，跨 SSH 与数据库采集证据并生成结论。可用剧本：${diagnosisCatalog}。剧本步骤与 SQL / 日志命令均固定在主进程，不接受自定义语句或命令；完整证据会自动显示在诊断视图，本工具只返回结论与步骤摘要。执行前会校验所有连接均在当前任务作用域内。`,
      inputSchema: {
        type: 'object',
        properties: {
          playbookId: {
            type: 'string',
            enum: diagnosisPlaybooks.map((item) => item.id),
            description: '诊断剧本 ID'
          },
          sshConnectionIds: {
            type: 'array', items: CONNECTION_ID, minItems: 2, maxItems: 8, uniqueItems: true,
            description: '仅 host-group 使用，传入 2 至 8 个已授权 SSH 连接 ID'
          },
          sshConnectionId: {
            type: 'string',
            description: '单主机剧本所需 SSH 连接 ID'
          },
          sqlConnectionId: {
            type: 'string',
            description: 'MySQL / PostgreSQL 连接 ID；剧本需要数据库时必填'
          }
        },
        required: ['playbookId'],
        additionalProperties: false
      },
      handler: guarded('ops_run_diagnosis', async (input) => {
        const playbookId = requiredString(input, 'playbookId')
        const sshConnectionIds = groupTargets(playbookId, input)
        const sshConnectionId = optionalString(input, 'sshConnectionId')
        const sqlConnectionId = optionalString(input, 'sqlConnectionId')

        // 多连接工具：逐个校验作用域，避免通过诊断入口访问范围外连接
        for (const id of sshConnectionIds ?? [sshConnectionId, sqlConnectionId]) {
          if (id) assertInScope(options.scope(), id)
        }

        const report = await runDiagnosis({ playbookId, sshConnectionId, sqlConnectionId, sshConnectionIds })
        options.publishWorkspace?.({ kind: 'diagnosis', report })
        return {
          displayedIn: 'diagnosis-view',
          note: '完整证据已显示在诊断视图。回复只需给出结论与关键证据，不要罗列全部日志、SQL 或数据行。',
          conclusion: report.conclusion,
          findings: report.findings,
          targets: report.targets.map((item) => `${item.name}（${item.type}）`),
          steps: report.steps.map((step) => ({
            id: step.id,
            title: step.title,
            status: step.status,
            summary: step.summary,
            ...(step.error ? { error: step.error } : {})
          })),
          scopeConnectionIds: report.scopeConnectionIds
        }
      })
    },
    {
      name: 'ops_collaborate',
      description:
        `并行执行最多 ${MAX_COLLABORATION_TASKS} 个相互独立的只读取证任务，再根据摘要汇总。支持 sql_query（单条只读 SQL）、redis_overview、ssh_metrics、diagnosis（固定剧本）与 task_history。所有连接必须位于当前任务作用域内；写语句会被拒绝且不会进入审批。完整结果自动显示在工作区，本工具只返回每个任务的一行摘要；任务失败不影响其他任务，需要更多证据时再发起一次调用。可用诊断剧本：${diagnosisCatalog}。`,
      inputSchema: {
        type: 'object',
        properties: {
          tasks: {
            type: 'array',
            minItems: 1,
            maxItems: MAX_COLLABORATION_TASKS,
            description: '相互独立的只读任务，最多 4 个',
            items: {
              type: 'object',
              properties: {
                id: {
                  type: 'string',
                  description: '任务标识，1–32 位字母、数字、- 或 _，任务内唯一'
                },
                kind: {
                  type: 'string',
                  enum: ['sql_query', 'redis_overview', 'ssh_metrics', 'diagnosis', 'task_history'],
                  description: '任务类型'
                },
                connectionId: CONNECTION_ID,
                sql: {
                  type: 'string',
                  description: 'sql_query 必填：单条只读 SELECT'
                },
                playbookId: {
                  type: 'string',
                  description: 'diagnosis 必填：诊断剧本 ID'
                },
                sshConnectionId: {
                  type: 'string',
                  description: 'diagnosis 可选：需要 SSH 证据时提供'
                },
                limit: {
                  type: 'integer',
                  minimum: 1,
                  maximum: 20,
                  description: 'task_history 返回条数，默认 5'
                }
              },
              required: ['id', 'kind'],
              additionalProperties: false
            }
          }
        },
        required: ['tasks'],
        additionalProperties: false
      },
      handler: guarded('ops_collaborate', async (input) => {
        const normalized = normalizeCollaborationTasks(input.tasks)
        if (!normalized.ok) throw new Error(normalized.error)

        const summary = await runCollaborationTasks(normalized.tasks, {
          scope: options.scope,
          audit: options.audit,
          ...(options.publishWorkspace ? { publishWorkspace: options.publishWorkspace } : {}),
          ...(options.remember ? { remember: options.remember } : {})
        })
        const hasWorkspace = normalized.tasks.some((task) => task.kind !== 'task_history')
        return {
          displayedIn: hasWorkspace ? 'workspace' : 'chat',
          note: '任务结果已按摘要返回；完整查询、指标与诊断证据在工作区。回复只综合关键结论，不要罗列数据行或重复 SQL；需要补充证据时再调用一次。',
          tasks: summary.tasks,
          succeeded: summary.succeeded,
          failed: summary.failed,
          scopeLimited: options.scope() !== null
        }
      })
    },
  ]
}
