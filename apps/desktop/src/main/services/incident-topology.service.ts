import { createHash, randomUUID } from 'node:crypto'
import type { CheckInput, TopologyEdit, TopologyFields, TopologyReference, TopologyRoute, TopologyState } from '../../shared/incidents'
import { readConnections, type StoredConnection } from '../models/connection.repository'
import { readReleaseApplications } from '../models/release.repository'
import { findIncident, IncidentError, transaction } from '../models/incident.repository'
import { putRoute, removeRoute, routes, type StoredRoute } from '../models/incident-topology.repository'
import { identity } from './incident.model'
import { checkPlan } from './incident-check.model'

type Scope = () => ReadonlySet<string> | null
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const validId = (value: unknown): value is string => typeof value === 'string' && /^[\w.-]{1,128}$/.test(value)
const projectName = /^[a-z0-9][a-z0-9_-]{0,62}$/
const denied = () => new IncidentError('服务拓扑不可用，请核对事件、关系版本和授权范围')

export function parseTopologyQuery(input: unknown): CheckInput {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).some(k => !['incidentId','connectionId','version'].includes(k))) throw denied()
  const { incidentId, connectionId, version } = input as CheckInput
  if (!validId(incidentId) || !validId(connectionId) || !Number.isSafeInteger(version) || version < 1) throw denied()
  return { incidentId, connectionId, version }
}

function parseEdit(input: unknown): TopologyEdit {
  const invalid = new IncidentError('请核对服务别名、项目、可选服务名及连接')
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid
  const edit = input as TopologyEdit
  const { action, token, id } = edit
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token) || (id !== undefined && !validId(id))) throw invalid
  const keys = ['action','id','token']
  if (action === 'remove' && validId(id) && Object.keys(edit).every(k => keys.includes(k)))
    return { action, token, id }
  if (edit.action !== 'upsert') throw invalid
  const { name, project, service, connectionId, databaseId, redisId, applicationId, allowAgent } = edit
  keys.push('name','project','service','connectionId','databaseId','redisId','applicationId','allowAgent')
  if (Object.keys(edit).some(k => !keys.includes(k)) || typeof name !== 'string' ||
      !/^[\p{Script=Han}a-zA-Z0-9._ -]{1,48}$/u.test(name.trim()) ||
      typeof project !== 'string' || !projectName.test(project) || typeof allowAgent !== 'boolean' ||
      (service !== undefined && (typeof service !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,62}$/.test(service))) ||
      !validId(connectionId) || [databaseId,redisId,applicationId].some(v => v !== undefined && !validId(v))) throw invalid
  return { action:edit.action, token, id, name:name.trim(), connectionId, project, service, databaseId, redisId, applicationId, allowAgent }
}

// 只在主进程保留目标指纹，不把主机地址、Compose 正文或应用变量加入目录。
export async function catalog(connections: StoredConnection[], includeApps = true) {
  const hosts = connections.filter(c => ['ssh','mysql','postgres','redis'].includes(c.type) && validId(c.id))
  const apps = includeApps ? await readReleaseApplications() : []
  const targets = new Map(hosts.map(c => [c.id,c]))
  const applications = apps.filter(a => {
    const host = targets.get(a.connectionId)
    return host?.type === 'ssh' && host.env === a.env && validId(a.id) && projectName.test(a.project)
  }).map(({id,name,env,connectionId,project,updatedAt}) => ({id,name,env,connectionId,project,updatedAt}))
  const fingerprint = (c: StoredConnection) => digest([identity(c),c.name,c.type,c.database,c.username,c.hostKeyFingerprint])
  const token = digest([hosts.map(fingerprint),applications])

  function bind(route: TopologyFields) {
    const host = targets.get(route.connectionId)
    if (!host || host.type !== 'ssh') throw new IncidentError('请重新选择 SSH 主机')
    const bindings = [fingerprint(host)]
    for (const key of [route.databaseId,route.redisId]) {
      if (!key) continue
      const c = targets.get(key)
      if (!c || c.env !== host.env || (key === route.databaseId && c.type !== 'mysql' && c.type !== 'postgres') ||
          (key === route.redisId && c.type !== 'redis')) throw new IncidentError('依赖连接不存在、类型不符或环境不同')
      bindings.push(fingerprint(c))
    }
    if (route.applicationId) {
      const app = applications.find(a => a.id === route.applicationId)
      if (!app || app.connectionId !== host.id || app.project !== route.project)
        throw new IncidentError('发布应用与主机或项目不匹配，请重新选择')
      bindings.push(digest(app))
    }
    return digest(bindings)
  }
  function view(saved: StoredRoute): TopologyRoute {
    let issue = ''
    try {
      if (bind(saved) !== saved.binding) issue = '连接或发布应用已变更，请重新核对'
    } catch (err) {
      if (!(err instanceof IncidentError)) throw err
      issue = err.message
    }
    const { id,revision,name,connectionId,project,service,databaseId,redisId,applicationId,allowAgent } = saved
    return { id,revision,name,connectionId,project,service,databaseId,redisId,applicationId,allowAgent,issue,valid:!issue,reviewedAt:saved.reviewedAt }
  }
  function state(all: StoredRoute[]): TopologyState {
    return {
      token:digest([token,all.map(r => [r.id,r.revision])]),
      connections:hosts.map(({id,name,env,type}) => ({id,name,env,type})),
      applications:applications.map(({updatedAt:_,...a}) => a),
      routes:all.map(view)
    }
  }
  return { bind, state, view }
}

export async function topologyState() {
  return topologyForConnections(await readConnections())
}

export async function topologyForConnections(connections: StoredConnection[]) {
  const directory = await catalog(connections)
  return transaction(db => directory.state(routes(db)))
}

export async function saveTopology(input: unknown) {
  const edit = parseEdit(input)
  const directory = await catalog(await readConnections())
  return transaction(db => {
    const all = routes(db)
    if (edit.token !== directory.state(all).token) throw new IncidentError('拓扑或资源已变更，请刷新后重新确认')
    if (edit.id && !all.some(r => r.id === edit.id)) throw new IncidentError('关系已不存在')
    if (edit.action === 'remove') removeRoute(db,edit.id)
    else {
      const { action:_,token:_token,id,...fields } = edit
      if (!id && all.length >= 200) throw new IncidentError('服务拓扑已达 200 条上限')
      if (all.some(r => r.id !== id && r.connectionId === fields.connectionId &&
          r.name.toLowerCase() === fields.name.toLowerCase())) throw new IncidentError('同一主机已存在该服务别名')
      putRoute(db, { ...fields, id:id ?? randomUUID(), revision:randomUUID(), reviewedAt:new Date().toISOString(), binding:directory.bind(fields) })
    }
    return directory.state(routes(db))
  })
}

export function reference(route: TopologyRoute): TopologyReference {
  const { id,revision,name,databaseId,redisId } = route
  return { id,revision,name,...(databaseId && {databaseId}),...(redisId && {redisId}) }
}
export function routeAccessible(route: TopologyRoute, agent: boolean, scope: Scope) {
  const granted = scope()
  return route.valid && (!agent || route.allowAgent === true)
    && [route.connectionId,route.databaseId,route.redisId].every(key => !key || granted === null || granted.has(key))
}

export async function queryIncidentTopology(input: unknown, scope: Scope) {
  const { incidentId,connectionId,version } = parseTopologyQuery(input)
  const granted = scope()
  if (granted && !granted.has(connectionId)) throw denied()
  const connections = await readConnections()
  const host = connections.find(c => c.id === connectionId)
  if (!host || host.type !== 'ssh') throw denied()
  const directory = await catalog(connections)
  return transaction((db,s) => {
    const item = findIncident(db,incidentId)
    if (item.version !== version || item.binding !== identity(host) || checkPlan(item,s,host).plan.blocked) throw denied()
    return { routes:routes(db).filter(r => r.connectionId === connectionId).map(directory.view)
      .filter(r => routeAccessible(r,true,scope)).map(reference) }
  })
}

/** 按保存的版本重新展开，调用方不能覆盖任何依赖连接。 */
export async function resolveTopology(connections: StoredConnection[], connectionId: string,
  id: string, revision: string, agent: boolean, scope: Scope) {
  const saved = transaction(db => routes(db).find(r => r.id === id && r.revision === revision))
  if (!saved || saved.connectionId !== connectionId || (agent && !saved.allowAgent)) throw denied()
  const directory = await catalog(connections, !!saved.applicationId)
  const route = directory.view(saved)
  if (!routeAccessible(route,agent,scope)) throw denied()
  return route
}
