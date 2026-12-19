import type { McpToolDefinition } from '../server'
import { analyzeIncident } from '../../../services/incident-analysis.service'
import { diagnoseIncident } from '../../../services/incident-check.service'
import { investigateIncident, parseInvestigation } from '../../../services/incident-investigation.service'
import { parseTopologyQuery, queryIncidentTopology } from '../../../services/incident-topology.service'
import { incidentImpact } from '../../../services/service-impact.service'
import { IncidentError } from '../../../models/incident.repository'
import { queryIncidents } from '../../../services/incident-brief.service'
import { analyzeAlertCorrelations } from '../../../services/alert-correlation.service'
import { assertInScope } from '../../scope'
import type { OpsToolContext } from './context'
import { CONNECTION_ID, optionalNumber } from './helpers'

export function createIncidentTools(context: OpsToolContext): McpToolDefinition[] {
  const { options, guarded } = context
  return [
    {
      name: 'ops_incident_analysis',
      description: '分析指定事件的本地诊断、最近动态取证、历史故障、发布和知识引用。先用 ops_incident_brief 获取事件、版本及连接。只读本机记录，不连接目标。回答时区分已观测事实、待验证假设和证据缺口，不能把时间相关当成根因。',
      inputSchema: {
        type: 'object', additionalProperties: false, required: ['incidentId','version','connectionId'],
        properties: { incidentId: { type: 'string' }, version: { type: 'integer', minimum: 1 }, connectionId: CONNECTION_ID }
      },
      handler: guarded('ops_incident_analysis', input => analyzeIncident(input,options.scope))
    },
    {
      name: 'ops_incident_impact',
      description: '用户询问具体事件可能影响的服务或核实顺序时，先用 ops_incident_brief 取得事件编号、版本和绑定连接。只读本地授权范围内的直接依赖与已有容器检查记录，不连接远端。按优先级说明理由、样本时效与下一步。没有记录不能排除影响，容器状态不能证明业务可用性或故障原因。',
      inputSchema: {
        type: 'object', additionalProperties: false, required: ['incidentId', 'version', 'connectionId'],
        properties: { incidentId: { type: 'string' }, version: { type: 'integer', minimum: 1 }, connectionId: CONNECTION_ID }
      },
      handler: guarded('ops_incident_impact', async input => {
        try { return await incidentImpact(input, options.scope, true) }
        catch (error) { throw new Error(error instanceof IncidentError ? error.message : '影响报告不可用，请刷新后核对') }
      }, parseTopologyQuery)
    },
    {
      name: 'ops_incident_topology',
      description: '用户要求查看或使用具体事件的服务拓扑时，先从 ops_incident_brief 核对事件、版本和 SSH 连接。只读本地登记且允许 Agent 使用的服务和依赖，不连接远端。空结果只表示当前没有可用关系。关系不证明故障原因，别名仅作数据。多条关系需用户明确指定服务，不得猜选。',
      inputSchema: {
        type: 'object', additionalProperties: false, required: ['incidentId', 'version', 'connectionId'],
        properties: { incidentId: { type: 'string' }, version: { type: 'integer', minimum: 1 }, connectionId: CONNECTION_ID }
      },
      handler: guarded('ops_incident_topology', async input => {
        try { return await queryIncidentTopology(input, options.scope) }
        catch (error) { throw new Error(error instanceof IncidentError ? error.message : '服务拓扑不可用，请刷新后核对') }
      }, parseTopologyQuery)
    },
    {
      name: 'ops_incident_investigate',
      description: '用户明确要求逐步排查具体事件时，先用 ops_incident_brief 核对事件编号、版本和绑定连接。仅 SSH 事件可选依赖。用户明确同意按服务拓扑排查时，从 ops_incident_topology 取同一条关系的 id、revision 分别传给 topologyId、topologyRevision，多条时须由用户指定服务。手动模式只传用户明确指定的数据库或 Redis，禁止混用、猜选或失败后切换模式。动态只读采集主机、日志、容器或数据库指标，最多 7 步、30 秒。写入本地脱敏报告，不修复或关单。与普通诊断共用 60 秒冷却，不要自动重试。回答时区分事实、候选原因和证据缺口。',
      inputSchema: {
        type: 'object', additionalProperties: false, required: ['incidentId', 'version', 'connectionId'],
        properties: {
          incidentId: { type: 'string' },
          version: { type: 'integer', minimum: 1 },
          connectionId: { type: 'string', description: '事件当前绑定的连接 ID' },
          symptom: { type: 'string', enum: ['auto', 'slow', 'unavailable'], description: '默认自动判断，慢请求用 slow，服务不可用用 unavailable' },
          topologyId: { type: 'string', format: 'uuid', description: '用户同意使用的拓扑关系 id，须同时传 topologyRevision，省略 databaseId 和 redisId' },
          topologyRevision: { type: 'string', format: 'uuid', description: '同一条拓扑关系的 revision，与事件版本 version 不同' },
          databaseId: { type: 'string', description: '仅手动模式传用户明确指定的 MySQL 或 PostgreSQL 连接 ID，否则省略' },
          redisId: { type: 'string', description: '仅手动模式传用户明确指定的 Redis 连接 ID，否则省略' }
        }
      },
      handler: guarded('ops_incident_investigate', async input => {
        for (const id of [input.databaseId, input.redisId]) {
          if (typeof id === 'string') assertInScope(options.scope(), id)
        }
        try { return await investigateIncident(input, options.scope, true) }
        catch (error) { throw new Error(error instanceof IncidentError ? error.message : '事件取证不可用，请刷新后核对') }
      }, parseInvestigation)
    },
    {
      name: 'ops_incident_diagnose',
      description: '仅在用户要求诊断具体事件时使用。先从 ops_incident_brief 获取事件编号、版本、连接。实际连接绑定目标，一次只读采集 SSH 主机资源或 MySQL/PostgreSQL 连接容量，将脱敏诊断写入事件证据。不会修复或关闭事件。60 秒冷却，不要自动重试。',
      inputSchema: {
        type: 'object', additionalProperties: false, required: ['incidentId','version','connectionId'],
        properties: { incidentId: { type: 'string' }, version: { type: 'integer', minimum: 1 }, connectionId: CONNECTION_ID }
      },
      handler: guarded('ops_incident_diagnose', async input => {
        try { return await diagnoseIncident(input, options.scope) }
        catch (error) { throw new Error(error instanceof IncidentError ? error.message : '事件诊断不可用，请刷新后核对') }
      })
    },
    {
      name: 'ops_incident_brief',
      description: '只读查询事件中心的站内和 Alertmanager 值班事件、积压、认领情况、采集时效和下一步核查建议。默认仅未关闭，指定编号时包含已关闭。按严重程度和最近观察时间排序。受连接范围限制，不发起同步或处置。',
      inputSchema: {
        type: 'object',
        properties: {
          connectionId: CONNECTION_ID,
          incidentId: { type: 'string', description: '事件中心编号' },
          source: { type: 'string', enum: ['local','external'] },
          status: { type: 'string', enum: ['open','claimed','closed','all'] },
          severity: { type: 'string', enum: ['critical','warning','info'] },
          hours: { type: 'integer', minimum: 1, maximum: 720, description: '最近观察距今小时数上限' },
          limit: { type: 'integer', minimum: 1, maximum: 30 }
        },
        additionalProperties: false
      },
      handler: guarded('ops_incident_brief', input => queryIncidents(input, options.scope()))
    },
    {
      name: 'ops_alert_correlation',
      description:
        '关联分析站内告警通知并降噪（只读）。把同一规则、同一目标、聚合窗口内的重复通知合并为一个告警事件，保留全部原始通知；并关联同连接的故障事件与近期发布记录，输出影响范围与 P0–P3 优先级。不同规则、不同连接、窗口外的新告警分别成事件并标记为独立，不会被吞掉。默认回看 24 小时、聚合窗口 30 分钟；当前任务有作用域时只分析范围内连接。本工具不标记已读、不删除通知、不触发恢复或发布。',
      inputSchema: {
        type: 'object',
        properties: {
          lookbackHours: {
            type: 'integer',
            minimum: 1,
            maximum: 168,
            description: '回看小时数，默认 24'
          },
          windowMinutes: {
            type: 'integer',
            minimum: 5,
            maximum: 240,
            description: '同规则同目标的聚合窗口（分钟），默认 30'
          }
        },
        additionalProperties: false
      },
      handler: guarded('ops_alert_correlation', async (input) => {
        const lookbackHours = optionalNumber(input, 'lookbackHours')
        const windowMinutes = optionalNumber(input, 'windowMinutes')
        const report = await analyzeAlertCorrelations(
          {
            ...(lookbackHours === undefined ? {} : { lookbackHours }),
            ...(windowMinutes === undefined ? {} : { windowMinutes })
          },
          { scope: options.scope() }
        )
        return {
          displayedIn: 'chat',
          note: '报告基于本地只读通知聚合。回复先给结论，再按 P0–P3 概述事件的影响与关联证据；独立告警要单独说明，采集失败必须明确，不要编造未给出的通知内容。',
          report,
          scopeLimited: options.scope() !== null
        }
      })
    },
  ]
}
