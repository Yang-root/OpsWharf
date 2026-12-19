import type { DatabaseSync } from 'node:sqlite'
import type { CheckInput, ImpactReport, TopologyRoute } from '../../shared/incidents'
import { readConnections } from '../models/connection.repository'
import { findIncident, IncidentError, transaction } from '../models/incident.repository'
import { routes } from '../models/incident-topology.repository'
import { readHealth, reserveHealth, storeHealth, type Sample } from '../models/service-health.repository'
import { checkPlan } from './incident-check.model'
import { identity } from './incident.model'
import { catalog, parseTopologyQuery, routeAccessible } from './incident-topology.service'
import { probe } from './investigation-probes'

type Scope = () => ReadonlySet<string> | null
const denied = () => new IncidentError('事件或关联服务已变更或不可用，请刷新并核对授权')
const local = () => null

// 在同一事件事务里重新核对绑定和关系，避免检查期间编辑或删除后写回旧结果。
async function snapshot<T>(query: CheckInput, scope: Scope, agent: boolean,
  use: (db: DatabaseSync, matches: TopologyRoute[], start: number, source: ImpactReport['source']) => T) {
  const {incidentId,connectionId,version} = query
  const allowed = () => scope()?.has(connectionId) ?? true
  if (!allowed()) throw denied()
  const connections = await readConnections()
  const target = connections.find(c => c.id === connectionId)
  if (!target) throw denied()
  const source = target.type
  if (source !== 'ssh' && source !== 'redis' && source !== 'mysql' && source !== 'postgres') throw denied()
  const directory = await catalog(connections)
  return transaction((db,s) => {
    const event = findIncident(db,incidentId)
    if (!allowed() || event.version !== version || event.binding !== identity(target)) throw denied()
    const {blocked} = checkPlan(event,s,target,true).plan
    if (blocked) throw new IncidentError(blocked)
    const matches = routes(db).filter(r => [r.connectionId,r.databaseId,r.redisId].includes(connectionId))
      .map(directory.view).filter(r => routeAccessible(r,agent,scope))
    return use(db,matches,event.startsAt,source)
  })
}

const reasons = {
  abnormal:'发现异常容器，优先核实业务影响',
  missing:'未取得完整运行数据',
  empty:'未匹配到指定容器',
  timeout:'容器检查超时',
  stale:'采样已过期或早于事件',
  clear:'本次容器采样未见异常，业务可用性仍需核实'
}

function report(db: DatabaseSync, matches: TopologyRoute[], start: number, source: ImpactReport['source']): ImpactReport {
  const generatedAt = Date.now()
  const items = matches.map<ImpactReport['items'][number]>(route => {
    const {retryAt,health} = readHealth(db,route)
    if (health && (health.at < start || health.at > generatedAt || generatedAt-health.at > 900000))
      health.status = 'stale'
    const priority = health?.status === 'abnormal' ? 1 : health?.status === 'clear' ? 3 : 2
    const next = priority === 1 ? '对照请求错误率和实例状态，核实异常容器与当前事件的关系。'
      : priority === 3 ? '对照业务延迟、错误率与依赖告警时间。'
      : '核对部署位置、标签与读取权限后检查容器。'
    return {id:route.id,revision:route.revision,name:route.name,priority,retryAt,health,
      reason:health ? reasons[health.status] : '暂无当前关系的检查结果',next}
  })
  return {generatedAt,source,items:items.sort((a,b) => a.priority-b.priority || a.name.localeCompare(b.name,'zh-CN'))}
}

export async function incidentImpact(input: unknown, scope: Scope, agent = true) {
  return snapshot(parseTopologyQuery(input),scope,agent,report)
}

async function collect(route: TopologyRoute, at: number): Promise<Sample> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const result = await Promise.race([
      probe('docker',route.connectionId,undefined,{project:route.project,service:route.service}),
      new Promise<null>(resolve => { timer = setTimeout(() => resolve(null),15000) })
    ])
    if (!result) return {at,status:'timeout'}
    const {total,unhealthy,inactive} = result.values
    if (![total,unhealthy].every(n => Number.isSafeInteger(n) && n >= 0) || unhealthy > total)
      return {at,status:'missing'}
    if (inactive && !unhealthy) return {at,status:'missing'}
    const status = !total ? 'empty' : unhealthy ? 'abnormal' : 'clear'
    return {at,status,total,unhealthy}
  } catch { return {at,status:'missing'} }
  finally { clearTimeout(timer) }
}

export async function checkServiceHealth(input: unknown) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw denied()
  const { topologyId,topologyRevision,...base } = input as Record<string,unknown>
  const query = parseTopologyQuery(base)
  const selected = (list: TopologyRoute[]) => {
    const match = list.find(r => r.id === topologyId && r.revision === topologyRevision)
    if (!match) throw denied()
    return match
  }
  const {route,at} = await snapshot(query,local,false,(db,list) => {
    const route = selected(list)
    return {route,at:reserveHealth(db,route)}
  })
  const sample = await collect(route,at)
  return snapshot(query,local,false,(db,list,start,source) => {
    storeHealth(db,selected(list),sample)
    return report(db,list,start,source)
  })
}
