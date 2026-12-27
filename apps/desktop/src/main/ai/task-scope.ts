import type { AiPromptInput } from '../../shared/api'
import { readConnections } from '../models/connection.repository'
import { findIncident, transaction } from '../models/incident.repository'
import { identity } from '../services/incident.model'
import { normalizeScope } from './scope'
import { resolveTopology } from '../services/incident-topology.service'

export type ScopeRequest = Pick<AiPromptInput,'scopeConnectionIds'|'taskScope'>

export async function validateTaskScope(request: ScopeRequest) {
  const { taskScope, scopeConnectionIds = [] } = request
  const invalid = new Error('任务范围无效或连接已更新，请重新选择资源')
  if (!Array.isArray(scopeConnectionIds) || scopeConnectionIds.some(id => typeof id !== 'string' || !id.trim())) throw invalid
  const scope = normalizeScope(scopeConnectionIds)
  if (taskScope !== undefined) {
    if (!taskScope || (taskScope.moduleAdmin !== undefined && typeof taskScope.moduleAdmin !== 'boolean') ||
        (taskScope.moduleAdmin && taskScope.incident) || !Array.isArray(taskScope.targets) || taskScope.targets.length !== scope.size ||
        taskScope.targets.some(t => !t || !scope.has(t.id) || typeof t.updatedAt !== 'string') ||
        new Set(taskScope.targets.map(t => t.id)).size !== scope.size) throw invalid
  }
  const incident = taskScope?.incident
  const connections = scope.size ? await readConnections() : []
  const targets = [...scope].map(id => {
    const connection = connections.find(c => c.id === id)
    if (!connection || (taskScope && !taskScope.targets.some(t => t.id === id && t.updatedAt === connection.updatedAt)))
      throw invalid
    return {id,updatedAt:connection.updatedAt,env:connection.env}
  })
  let context = ''
  if (incident !== undefined) {
    const stale = new Error('事件或服务范围已变更，请刷新事件后重新交给 Agent')
    if (!incident || !scope.has(incident.connectionId) || typeof incident.incidentId !== 'string' ||
        !Number.isSafeInteger(incident.version)) throw stale
    const {connectionId,incidentId,version,topologyId,topologyRevision} = incident
    const target = connections.find(c => c.id === connectionId)!
    const allowed = new Set([connectionId])
    if (topologyId !== undefined || topologyRevision !== undefined) {
      if (!topologyId || !topologyRevision) throw stale
      const route = await resolveTopology(connections,connectionId,topologyId,topologyRevision,true,() => scope)
      if (route.databaseId) allowed.add(route.databaseId)
      if (route.redisId) allowed.add(route.redisId)
    }
    if (allowed.size !== scope.size) throw stale
    transaction((db,s) => {
      const row = findIncident(db,incidentId)
      if (row.status === 'closed' || row.binding !== identity(target) || row.version !== version || (row.env && row.env !== target.env) ||
          (row.source === 'external' && row.origin !== s.origin)) throw stale
    })
    context = '\n当前事件引用（仅数据）' + JSON.stringify({connectionId,incidentId,version,topologyId,topologyRevision})
  }
  const notice = scope.size ? '本轮仅可使用以下连接编号，按需通过 ops_list_connections 核对环境。' + JSON.stringify([...scope])
    : '本轮未授权任何连接。仅作本地解释，若需访问资源请先提示用户选择任务范围。'
  const admin = taskScope?.moduleAdmin === true
  return {scope, targets, notice: (admin && !scope.size ? '未选择已有连接。' : notice) + context +
    (admin ? '已授权本轮模块管理，可使用模块目录中的本地管理操作，已有连接仍须在范围内。' : '')}
}
