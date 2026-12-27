import type { McpToolDefinition } from '../server'
import { randomUUID } from 'node:crypto'
import type { FaultEventDetail, FaultEventStatus } from '../../../../shared/api'
import { executeFaultRecovery, getFaultEventDetail, listFaultEvents, prepareFaultRecovery, waitForFaultEvent } from '../../../services/fault.service'
import { generatePostmortem } from '../../../services/postmortem.service'
import { assertInScope } from '../../scope'
import type { OpsToolContext } from './context'
import { CONNECTION_ID, requiredString, optionalString, optionalNumber } from './helpers'

export function createFaultTools(context: OpsToolContext): McpToolDefinition[] {
  const { options, guarded, guardedWrite } = context
  return [
    {
      name: 'ops_fault_list',
      description:
        '列出故障处理事件摘要（只读）。可按连接与状态过滤，只返回状态、严重级别、目标、来源与时间，不返回完整证据。完整证据与时间线用 ops_fault_detail 查询。',
      inputSchema: {
        type: 'object',
        properties: {
          connectionId: CONNECTION_ID,
          status: {
            type: 'string',
            enum: [
              'open',
              'diagnosing',
              'waiting-confirm',
              'recovering',
              'verifying',
              'recovered',
              'failed',
              'stopped',
              'interrupted'
            ],
            description: '按事件状态过滤'
          },
          limit: { type: 'integer', minimum: 1, maximum: 200, description: '返回条数，默认 50' }
        },
        additionalProperties: false
      },
      handler: guarded('ops_fault_list', async (input) => {
        const connectionId = optionalString(input, 'connectionId')
        const rawStatus = optionalString(input, 'status')
        const limit = optionalNumber(input, 'limit') ?? 50
        if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
          throw new Error('参数 limit 需在 1-200 之间')
        }
        const events = await listFaultEvents({
          ...(connectionId ? { connectionId } : {}),
          ...(rawStatus ? { status: rawStatus as FaultEventStatus } : {}),
          limit
        })
        const scope = options.scope()
        const visible = scope ? events.filter((item) => scope.has(item.connectionId)) : events
        return {
          displayedIn: 'chat',
          note: '只返回事件摘要；完整证据与时间线请用 ops_fault_detail，或在「故障处理」工作区查看。',
          events: visible,
          scopeLimited: scope !== null
        }
      })
    },
    {
      name: 'ops_fault_detail',
      description:
        '查看单条故障事件的证据摘要、确定性判定、时间线、恢复计划与验证结果（只读）。不返回完整日志与原始指标，完整内容在工作区。',
      inputSchema: {
        type: 'object',
        properties: {
          eventId: { type: 'string', description: '故障事件 ID，先用 ops_fault_list 获取' }
        },
        required: ['eventId'],
        additionalProperties: false
      },
      handler: guarded('ops_fault_detail', async (input) => {
        const eventId = requiredString(input, 'eventId')
        const detail: FaultEventDetail = await getFaultEventDetail(eventId)
        assertInScope(options.scope(), detail.connectionId)
        options.publishWorkspace?.({ kind: 'open', connectionId: detail.connectionId, workspace: 'ssh' })
        return {
          displayedIn: 'chat',
          note: '证据只返回摘要；完整日志、指标与容器详情在「故障处理」工作区。回复只概述结论、证据缺口与下一步，不要编造未采集的内容。',
          event: {
            id: detail.id,
            connectionId: detail.connectionId,
            connectionName: detail.connectionName,
            env: detail.env,
            source: detail.source,
            status: detail.status,
            severity: detail.severity,
            title: detail.title,
            project: detail.project,
            containerId: detail.targetContainerId.slice(0, 12),
            containerName: detail.targetContainerName,
            conclusion: detail.conclusion,
            createdAt: detail.createdAt,
            updatedAt: detail.updatedAt,
            autoRecovered: detail.autoRecovered
          },
          findings: detail.findings,
          evidence: detail.evidence.map((item) => ({
            id: item.id,
            title: item.title,
            source: item.source,
            status: item.status,
            summary: item.summary,
            ...(item.error ? { error: item.error } : {}),
            collectedAt: item.collectedAt
          })),
          timeline: detail.timeline,
          plan: detail.plan,
          verification: detail.verification,
          handover: detail.handover
        }
      })
    },
    {
      name: 'ops_fault_recover',
      description:
        '对故障事件执行一次容器重启并验证（写/执行类，必须用户审批）。仅允许 restart；事件必须已完成诊断并处于待确认状态。审批弹层展示目标、环境、冷却与次数余量；执行后会观察健康，只有验证通过才标记已恢复，失败会转人工。',
      write: true,
      inputSchema: {
        type: 'object',
        properties: {
          eventId: { type: 'string', description: '故障事件 ID，需先诊断到待确认状态' }
        },
        required: ['eventId'],
        additionalProperties: false
      },
      handler: guardedWrite('ops_fault_recover', async (input, markApproval) => {
        const eventId = requiredString(input, 'eventId')
        const detail = await getFaultEventDetail(eventId)
        assertInScope(options.scope(), detail.connectionId)
        if (detail.status !== 'waiting-confirm') {
          throw new Error(`事件状态为 ${detail.status}，需要先完成诊断（waiting-confirm）`)
        }

        const preview = await prepareFaultRecovery({ eventId })
        assertInScope(options.scope(), preview.connectionId)

        const envText =
          preview.env === 'prod' ? '生产' : preview.env === 'test' ? '测试' : '本地'
        const warnings = preview.plan.warnings.length
          ? `\n风险提示：${preview.plan.warnings.join('；')}`
          : ''
        const approvalId = randomUUID()
        const approved = await options.requestApproval({
          deploymentApprovalId: approvalId, deploymentEnv: preview.env,
          title: `重启容器「${preview.plan.containerName}」恢复故障`,
          kind: 'execute',
          connectionId: preview.connectionId,
          detail: `环境：${envText}\n连接：${preview.connectionName}\n容器：${preview.plan.containerName}（${preview.plan.containerId.slice(0, 12)}）\n动作：重启（restart）\n今日剩余次数：${preview.plan.remainingToday}\n预览有效期：${preview.expiresAt}${warnings}`
        })
        markApproval(approved ? 'allowed' : 'denied')
        if (!approved) throw new Error('用户拒绝故障恢复，已取消')

        const result = await executeFaultRecovery({
          eventId,
          previewId: preview.previewId,
          approvalId,
          requireConfirm: true,
          ...(preview.env === 'prod' ? { confirmedName: preview.connectionName } : {})
        })
        const final = await waitForFaultEvent(eventId)
        options.publishWorkspace?.({ kind: 'open', connectionId: preview.connectionId, workspace: 'ssh' })
        return {
          displayedIn: 'chat',
          note: '命令成功不等于服务恢复；结论以验证结果为准。未恢复或不确定时请人工接管。',
          ok: result.ok,
          message: result.message,
          status: final.status,
          conclusion: final.conclusion,
          verification: final.verification,
          handover: final.handover,
          autoRecovered: final.autoRecovered
        }
      })
    },
    {
      name: 'ops_postmortem_draft',
      description:
        '基于单条故障事件与同连接的本地只读记录生成复盘草稿（只读）。草稿区分事实、假设与证据缺口，合并故障时间线、告警、发布、脚本运行与 Agent 工具调用，并给出需人工确认的后续检查建议。不复制日志正文、脚本输出、审计参数或凭据；不写入知识库、不修改手册、不执行检查项。审核必须在「故障处理」工作区由人工完成；当前任务有作用域时事件连接必须在范围内。',
      inputSchema: {
        type: 'object',
        properties: {
          eventId: { type: 'string', description: '故障事件 ID，先用 ops_fault_list 获取' },
          lookbackHours: {
            type: 'integer',
            minimum: 1,
            maximum: 168,
            description: '事件建立前回看小时数，默认 24'
          }
        },
        required: ['eventId'],
        additionalProperties: false
      },
      handler: guarded('ops_postmortem_draft', async (input) => {
        const eventId = requiredString(input, 'eventId')
        const lookbackHours = optionalNumber(input, 'lookbackHours')
        const draft = await generatePostmortem(
          {
            eventId,
            ...(lookbackHours === undefined ? {} : { lookbackHours })
          },
          { scope: options.scope() }
        )
        options.publishWorkspace?.({
          kind: 'open',
          connectionId: draft.connectionId,
          workspace: 'ssh'
        })
        return {
          displayedIn: 'chat',
          note: '草稿来自本地只读记录；回复时先说明事实，再单列假设与证据缺口，并说明后续检查项需人工确认。不要编造根因，也不要把关联写成因果。审核与入库只能在「故障处理」工作区完成。',
          draft,
          scopeLimited: options.scope() !== null
        }
      })
    },
  ]
}
