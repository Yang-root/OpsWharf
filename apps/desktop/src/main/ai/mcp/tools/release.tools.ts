import type { McpToolDefinition } from '../server'
import { randomUUID } from 'node:crypto'
import { readConnections } from '../../../models/connection.repository'
import { executeRelease, executeReleaseBatch, executeRollback, getRelease, getReleaseBatch, listReleaseApplications, listReleaseTickets, listReleases, preparePromotion, prepareRelease, prepareReleaseBatch, prepareRollback, waitForRelease } from '../../../services/release.service'
import { assertInScope, isInScope } from '../../scope'
import type { OpsToolContext } from './context'
import { summarizeReleaseApplication, summarizeReleaseRecord, summarizeReleaseTicket, summarizeReleaseBatch, releaseApprovalDetail, requiredString, optionalString } from './helpers'

export function createReleaseTools(context: OpsToolContext): McpToolDefinition[] {
  const { options, guarded, guardedWrite } = context
  return [
    {
      name: 'ops_release_list',
      description:
        '列出已注册的发布应用与最近一次发布状态（只读）。返回名称、环境、连接、Compose 项目、制品变量与健康检查；不执行部署，也不返回环境变量值与 Compose 全文。',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      handler: guarded('ops_release_list', async () => {
        const applications = await listReleaseApplications()
        const connections = await readConnections()
        const scope = options.scope()
        const records = await listReleases(undefined, 200)
        return {
          applications: applications
            .filter((application) => isInScope(scope, application.connectionId))
            .map((application) => {
              const last = records.find((item) => item.applicationId === application.id)
              return {
                ...summarizeReleaseApplication(
                  application,
                  connections.find((item) => item.id === application.connectionId)?.name ?? ''
                ),
                lastRelease: last ? summarizeReleaseRecord(last) : null
              }
            })
        }
      })
    },
    {
      name: 'ops_release_detail',
      description:
        '查看发布应用与发布记录（只读）。按 applicationId 返回应用信息与最近发布记录；按 releaseId 返回单条发布记录。不返回环境变量值与 Compose 全文。',
      inputSchema: {
        type: 'object',
        properties: {
          applicationId: { type: 'string', description: '发布应用 ID' },
          releaseId: { type: 'string', description: '发布记录 ID；与 applicationId 二选一' }
        },
        additionalProperties: false
      },
      handler: guarded('ops_release_detail', async (input) => {
        const releaseId = optionalString(input, 'releaseId')
        if (releaseId) {
          const record = await getRelease(releaseId)
          assertInScope(options.scope(), record.connectionId)
          return summarizeReleaseRecord(record)
        }

        const applicationId = requiredString(input, 'applicationId')
        const application = (await listReleaseApplications()).find(
          (item) => item.id === applicationId
        )
        if (!application) throw new Error('发布应用不存在')
        assertInScope(options.scope(), application.connectionId)
        const connection = (await readConnections()).find(
          (item) => item.id === application.connectionId
        )
        return {
          application: summarizeReleaseApplication(application, connection?.name ?? ''),
          releases: (await listReleases(applicationId, 20)).map(summarizeReleaseRecord)
        }
      })
    },
    {
      name: 'ops_release_observation',
      description:
        '查看发布前检查与发布后观察结果（只读）。按 releaseId 返回检查门禁、检查项、HTTP 基线，以及观察状态、采样、错误率、平均延迟、日志关键字命中与回滚/转人工建议。不返回 Compose 全文、环境变量值或日志正文。',
      inputSchema: {
        type: 'object',
        properties: {
          releaseId: { type: 'string', description: '发布记录 ID' }
        },
        required: ['releaseId'],
        additionalProperties: false
      },
      handler: guarded('ops_release_observation', async (input) => {
        const releaseId = requiredString(input, 'releaseId')
        const record = await getRelease(releaseId)
        assertInScope(options.scope(), record.connectionId)
        return {
          releaseId: record.id,
          applicationName: record.applicationName,
          env: record.env,
          imageTag: record.imageTag,
          status: record.status,
          precheck: record.precheck ?? null,
          observation: record.observation ?? null
        }
      })
    },
    {
      name: 'ops_release_deploy',
      description:
        '按已注册应用发布指定镜像 tag（写/执行类，必须用户审批）。会先复用 Compose 部署预检（compose config、端口、磁盘）与镜像 tag 白名单/制品校验，审批弹层展示目标、应用、项目、镜像 tag、工单、镜像 digest、端口、变量键与风险提示；生产环境必须携带已通过的审批工单 ticketId。执行后等待部署与健康检查结束并落发布记录。健康失败或部署失败不会标记成功。',
      write: true,
      inputSchema: {
        type: 'object',
        properties: {
          applicationId: { type: 'string', description: '发布应用 ID' },
          imageTag: { type: 'string', description: '镜像 tag，如 v1.2.3' },
          ticketId: { type: 'string', description: '生产发布审批工单 ID（非生产可省略）' }
        },
        required: ['applicationId', 'imageTag'],
        additionalProperties: false
      },
      handler: guardedWrite('ops_release_deploy', async (input, markApproval) => {
        const applicationId = requiredString(input, 'applicationId')
        const imageTag = requiredString(input, 'imageTag')
        const ticketId = optionalString(input, 'ticketId')
        const application = (await listReleaseApplications()).find(
          (item) => item.id === applicationId
        )
        if (!application) throw new Error('发布应用不存在')
        assertInScope(options.scope(), application.connectionId)

        const preview = await prepareRelease(
          { applicationId, imageTag, ...(ticketId ? { ticketId } : {}) },
          { origin: 'agent' }
        )
        assertInScope(options.scope(), preview.connectionId)

        const approvalId = randomUUID()
        const approved = await options.requestApproval({
          deploymentApprovalId: approvalId, deploymentEnv: preview.env,
          title: `发布应用「${preview.applicationName}」${preview.imageTag}`,
          kind: 'execute',
          connectionId: preview.connectionId,
          detail: releaseApprovalDetail(preview)
        })
        markApproval(approved ? 'allowed' : 'denied')
        if (!approved) throw new Error('用户拒绝执行发布，已取消')

        const record = await executeRelease({
          previewId: preview.previewId,
          approvalId,
          confirmedName: preview.connectionName
        })
        const final = await waitForRelease(record.id)
        options.publishWorkspace?.({
          kind: 'open',
          connectionId: final.connectionId,
          workspace: 'ssh'
        })
        return summarizeReleaseRecord(final)
      })
    },
    {
      name: 'ops_release_rollback',
      description:
        '把已注册应用回滚到上一成功发布的 Compose 版本（写/执行类，必须用户审批）。读取该应用最近一次成功发布的部署版本归档重新部署，审批弹层展示回滚目标版本与镜像 tag；执行后等待部署与健康检查结束，记录 rollbackOf。',
      write: true,
      inputSchema: {
        type: 'object',
        properties: {
          applicationId: { type: 'string', description: '发布应用 ID' }
        },
        required: ['applicationId'],
        additionalProperties: false
      },
      handler: guardedWrite('ops_release_rollback', async (input, markApproval) => {
        const applicationId = requiredString(input, 'applicationId')
        const application = (await listReleaseApplications()).find(
          (item) => item.id === applicationId
        )
        if (!application) throw new Error('发布应用不存在')
        assertInScope(options.scope(), application.connectionId)

        const preview = await prepareRollback(applicationId, { origin: 'agent' })
        assertInScope(options.scope(), preview.connectionId)

        const approvalId = randomUUID()
        const approved = await options.requestApproval({
          deploymentApprovalId: approvalId, deploymentEnv: preview.env,
          title: `回滚应用「${preview.applicationName}」到部署 v${preview.targetDeployVersion}`,
          kind: 'execute',
          connectionId: preview.connectionId,
          detail: releaseApprovalDetail(preview)
        })
        markApproval(approved ? 'allowed' : 'denied')
        if (!approved) throw new Error('用户拒绝执行回滚，已取消')

        const record = await executeRollback({
          previewId: preview.previewId,
          approvalId,
          confirmedName: preview.connectionName
        })
        const final = await waitForRelease(record.id)
        options.publishWorkspace?.({
          kind: 'open',
          connectionId: final.connectionId,
          workspace: 'ssh'
        })
        return summarizeReleaseRecord(final)
      })
    },
    {
      name: 'ops_release_promote',
      description:
        '把低环境成功发布的镜像 tag 晋升到更高环境同名应用（写/执行类，必须用户审批）。仅允许同名应用按 local → test → prod 单向晋升；会使用目标应用自己的 Compose 与环境变量重新预检，审批弹层展示源环境、源发布、目标环境、镜像与端口；晋升到生产必须携带已通过的审批工单 ticketId。执行后等待部署与健康检查结束并记录 promotionOf。',
      write: true,
      inputSchema: {
        type: 'object',
        properties: {
          sourceReleaseId: { type: 'string', description: '源环境的成功发布记录 ID' },
          targetApplicationId: { type: 'string', description: '目标环境的同名应用 ID' },
          ticketId: { type: 'string', description: '生产目标审批工单 ID（非生产可省略）' }
        },
        required: ['sourceReleaseId', 'targetApplicationId'],
        additionalProperties: false
      },
      handler: guardedWrite('ops_release_promote', async (input, markApproval) => {
        const sourceReleaseId = requiredString(input, 'sourceReleaseId')
        const targetApplicationId = requiredString(input, 'targetApplicationId')
        const ticketId = optionalString(input, 'ticketId')
        const preview = await preparePromotion(
          {
            sourceReleaseId,
            targetApplicationId,
            ...(ticketId ? { ticketId } : {})
          },
          { origin: 'agent' }
        )
        assertInScope(options.scope(), preview.connectionId)

        const approvalId = randomUUID()
        const approved = await options.requestApproval({
          deploymentApprovalId: approvalId, deploymentEnv: preview.env,
          title: `晋升应用「${preview.applicationName}」${preview.sourceEnv} → ${preview.env}`,
          kind: 'execute',
          connectionId: preview.connectionId,
          detail: releaseApprovalDetail(preview)
        })
        markApproval(approved ? 'allowed' : 'denied')
        if (!approved) throw new Error('用户拒绝执行晋升，已取消')

        const record = await executeRelease({
          previewId: preview.previewId,
          approvalId,
          confirmedName: preview.connectionName
        })
        const final = await waitForRelease(record.id)
        options.publishWorkspace?.({
          kind: 'open',
          connectionId: final.connectionId,
          workspace: 'ssh'
        })
        return summarizeReleaseRecord(final)
      })
    },
    {
      name: 'ops_release_tickets',
      description:
        '查看发布审批工单（只读）。可按 applicationId 过滤；返回工单状态、环境、镜像 tag、申请人/审批人、有效期与核销发布 ID。生产发布前用此工具查找 approved 且 tag 匹配的工单。',
      inputSchema: {
        type: 'object',
        properties: {
          applicationId: { type: 'string', description: '按应用过滤（可选）' }
        },
        additionalProperties: false
      },
      handler: guarded('ops_release_tickets', async (input) => {
        const applicationId = optionalString(input, 'applicationId')
        const applications = await listReleaseApplications()
        const visible = new Set(
          applications
            .filter((application) => {
              try {
                assertInScope(options.scope(), application.connectionId)
                return true
              } catch {
                return false
              }
            })
            .map((application) => application.id)
        )
        const tickets = (await listReleaseTickets(applicationId)).filter((ticket) =>
          visible.has(ticket.applicationId)
        )
        return { tickets: tickets.map(summarizeReleaseTicket) }
      })
    },
    {
      name: 'ops_release_batch',
      description:
        '同环境多应用批量/灰度发布（写/执行类，必须用户审批）。按批次数或百分比分组顺序发布，失败默认停止后续批次；每项复用单应用预检、冻结窗口、工单与自动回滚。生产应用必须为每项提供已通过的 ticketId，并在审批弹层确认批次与应用清单。工具立即返回计划，使用 ops_release_batch_detail 查询执行进度。',
      write: true,
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '计划名称' },
          items: {
            type: 'array',
            description: '应用与镜像 tag，1–20 项',
            items: {
              type: 'object',
              properties: {
                applicationId: { type: 'string' },
                imageTag: { type: 'string' },
                ticketId: { type: 'string', description: '生产应用审批工单 ID' }
              },
              required: ['applicationId', 'imageTag'],
              additionalProperties: false
            }
          },
          batchMode: {
            type: 'string',
            enum: ['count', 'percent'],
            description: '分批方式，默认 count'
          },
          batchCount: { type: 'number', description: '批次数 1–10，默认 2' },
          batchPercent: { type: 'number', description: '每批占比 10–100，percent 模式使用' },
          intervalSec: { type: 'number', description: '批次间观察窗口秒数 0–600，默认 0' },
          stopOnFailure: { type: 'boolean', description: '失败停止后续批次，默认 true' }
        },
        required: ['name', 'items'],
        additionalProperties: false
      },
      handler: guardedWrite('ops_release_batch', async (input, markApproval) => {
        const name = requiredString(input, 'name')
        if (!Array.isArray(input.items)) throw new Error('items 必须是数组')
        const items = input.items.map((raw, index) => {
          if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
            throw new Error(`第 ${index + 1} 项参数无效`)
          }
          const item = raw as Record<string, unknown>
          const ticketId = optionalString(item, 'ticketId')
          return {
            applicationId: requiredString(item, 'applicationId'),
            imageTag: requiredString(item, 'imageTag'),
            ...(ticketId ? { ticketId } : {})
          }
        })
        const preview = await prepareReleaseBatch(
          {
            name,
            items,
            batchMode: input.batchMode === 'percent' ? 'percent' : 'count',
            batchCount: Number(input.batchCount ?? 2),
            batchPercent: Number(input.batchPercent ?? 50),
            intervalMs: Math.max(0, Number(input.intervalSec ?? 0)) * 1000,
            stopOnFailure: input.stopOnFailure !== false
          },
          { origin: 'agent' }
        )
        for (const item of preview.items) assertInScope(options.scope(), item.connectionId)

        const approvalId = randomUUID()
        const approved = await options.requestApproval({
          deploymentApprovalId: approvalId, deploymentEnv: preview.env,
          highRisk: true,
          title: `批量发布「${preview.name}」${preview.env} · ${preview.items.length} 个应用`,
          kind: 'execute',
          connectionId: preview.items[0]?.connectionId ?? '',
          detail: [
            `环境：${preview.env}`,
            `批次：${preview.batches.length} 个，间隔 ${Math.round(preview.intervalMs / 1000)} 秒`,
            preview.stopOnFailure ? '失败策略：停止后续批次' : '失败策略：继续执行',
            '',
            ...preview.batches.map((group) =>
              [
                `批次 ${group.index}：`,
                ...group.itemIndexes.map((index) => {
                  const item = preview.items[index]
                  return item
                    ? `- ${item.applicationName} ${item.imageTag}（${item.connectionName}${item.ticketId ? `，工单 ${item.ticketId}` : ''}）`
                    : ''
                })
              ].join('\n')
            )
          ].join('\n')
        })
        markApproval(approved ? 'allowed' : 'denied')
        if (!approved) throw new Error('用户拒绝执行批量发布，已取消')

        const confirmedNames = Object.fromEntries(
          preview.items
            .filter((item) => item.env === 'prod')
            .map((item) => [item.applicationId, item.connectionName])
        )
        const record = await executeReleaseBatch({
          previewId: preview.previewId,
          ...(Object.keys(confirmedNames).length > 0 ? { confirmedNames } : {}),
          approvalId
        })
        return summarizeReleaseBatch(record)
      })
    },
    {
      name: 'ops_release_batch_detail',
      description:
        '查询批量发布计划进度（只读）。返回批次分组、每个应用的发布状态、发布记录 ID 与计划消息；计划运行中可重复调用。',
      inputSchema: {
        type: 'object',
        properties: {
          planId: { type: 'string', description: '批量计划 ID' }
        },
        required: ['planId'],
        additionalProperties: false
      },
      handler: guarded('ops_release_batch_detail', async (input) => {
        const planId = requiredString(input, 'planId')
        const record = await getReleaseBatch(planId)
        for (const item of record.items) assertInScope(options.scope(), item.connectionId)
        return summarizeReleaseBatch(record)
      })
    },
  ]
}
