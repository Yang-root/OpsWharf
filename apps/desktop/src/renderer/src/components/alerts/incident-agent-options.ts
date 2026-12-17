import type { AgentTaskScope, ConnectionSummary } from '@shared/api'
import type { IncidentDetail, TopologyRoute } from '@shared/incidents'

type Target = Pick<ConnectionSummary,'id'|'env'|'type'|'name'|'updatedAt'>
type Event = Pick<IncidentDetail,'id'|'version'|'connectionId'|'env'|'sourceCurrent'|'status'>

export function incidentAgentOptions(item: Event, connections: Target[], routes: TopologyRoute[]) {
  const byId = new Map(connections.map(c => [c.id,c]))
  const host = byId.get(item.connectionId)
  if (!host || !host.updatedAt || !item.sourceCurrent || item.status === 'closed' ||
      (item.env && item.env !== host.env)) return []
  function choice(resources: Target[], route?: TopologyRoute) {
    const scope: AgentTaskScope = {
      targets:resources.map(({id,updatedAt}) => ({id,updatedAt})),
      incident:{incidentId:item.id,version:item.version,connectionId:item.connectionId,
        ...(route && {topologyId:route.id,topologyRevision:route.revision})}
    }
    return {
      scope, id:route?.id ?? '', label:route?.name ?? '仅当前连接',
      summary:resources.map(c => c.name + ' · ' + c.type + ' · ' + c.env).join('，')
    }
  }
  const options = [choice([host])]
  if (host.type !== 'ssh') return options
  for (const route of routes) {
    if (!route.valid || !route.allowAgent || route.connectionId !== host.id) continue
    const db = route.databaseId ? byId.get(route.databaseId) : undefined
    const cache = route.redisId ? byId.get(route.redisId) : undefined
    if (route.databaseId && db?.type !== 'mysql' && db?.type !== 'postgres') continue
    if (route.redisId && cache?.type !== 'redis') continue
    const resources = [host,...(db ? [db] : []),...(cache ? [cache] : [])]
    if (resources.every(c => c.env === host.env && c.updatedAt)) options.push(choice(resources,route))
  }
  return options
}
