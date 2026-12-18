import type { InvestigationInput, ProbeKind } from '../../shared/incidents'
import { readConnections } from '../models/connection.repository'
import { IncidentError } from '../models/incident.repository'
import { identity } from './incident.model'
import { withIncidentCheck } from './incident-check.service'
import { investigate } from './investigation.model'
import { createProbeSession, probe } from './investigation-probes'
import { assertRouteCurrent } from '../models/incident-topology.repository'
import { reference, resolveTopology } from './incident-topology.service'

const allowed = new Set(['incidentId','connectionId','version','symptom','databaseId','redisId','topologyId','topologyRevision'])
const uuid = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(v)
const id = (value: unknown): value is string => typeof value === 'string' && /^[\w.-]{1,128}$/.test(value)

export function parseInvestigation(input: unknown): InvestigationInput {
  const invalid = new IncidentError('请核对事件编号、版本、症状与依赖连接')
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).some(key => !allowed.has(key))) throw invalid
  const { incidentId, connectionId, version, symptom, databaseId, redisId } = input as InvestigationInput
  if (!id(incidentId) || !id(connectionId) || !Number.isSafeInteger(version) || version < 1 ||
      (symptom !== undefined && symptom !== 'auto' && symptom !== 'slow' && symptom !== 'unavailable') ||
      (databaseId !== undefined && !id(databaseId)) || (redisId !== undefined && !id(redisId))) throw invalid
  const result: InvestigationInput = { incidentId, connectionId, version }
  const { topologyId, topologyRevision } = input as InvestigationInput
  if (topologyId !== undefined || topologyRevision !== undefined) {
    if (!uuid(topologyId) || !uuid(topologyRevision) || databaseId || redisId)
      throw new IncidentError('请选择有效的服务拓扑版本，不能同时手选依赖')
    result.topologyId = topologyId
    result.topologyRevision = topologyRevision
  }
  if (symptom) result.symptom = symptom
  if (databaseId) result.databaseId = databaseId
  if (redisId) result.redisId = redisId
  return result
}

export async function investigateIncident(raw: unknown, scope: () => ReadonlySet<string> | null, agent = true) {
  const input = parseInvestigation(raw)
  const { connectionId, topologyId, topologyRevision } = input
  const denied = new IncidentError('事件或依赖不可用，请核对绑定、连接类型、同环境授权和最新状态')
  const connections = await readConnections()
  const route = topologyId && topologyRevision
    ? await resolveTopology(connections,connectionId,topologyId,topologyRevision,agent,scope) : undefined
  if (route) {
    input.databaseId = route.databaseId
    input.redisId = route.redisId
  }
  const { databaseId, redisId } = input
  const target = connections.find(c => c.id === connectionId)
  if (!target || (target.type !== 'ssh' && (databaseId || redisId))) throw denied
  const ids = [connectionId, databaseId, redisId].filter(id)
  function authorized() {
    const current = scope()
    return current === null || ids.every(key => current.has(key))
  }
  if (!authorized()) throw denied
  const bindings = ids.map(key => {
    const c = connections.find(row => row.id === key)
    if (!c || c.env !== target.env ||
        (key === databaseId && c.type !== 'mysql' && c.type !== 'postgres') ||
        (key === redisId && c.type !== 'redis')) throw denied
    return { key, type: c.type, binding: identity(c) }
  })

  return withIncidentCheck(input,target,route ? '服务取证 · ' + route.name : '发起动态取证',undefined,
    async (item,_,validate) => {
      async function verify() {
        const latest = await readConnections()
        if (route) await resolveTopology(latest,connectionId,route.id,route.revision,agent,scope)
        if (!authorized() || bindings.some(({key,type,binding}) => {
          const c = latest.find(row => row.id === key)
          return !c || c.type !== type || identity(c) !== binding
        })) throw denied
        validate()
      }
      const session = target.type === 'ssh' ? createProbeSession(connectionId) : undefined
      const selector = route ? { project: route.project, service: route.service } : undefined
      const read = (kind: ProbeKind, key: string, container?: string) => selector
        ? (session ? session.read(kind, key, container, selector) : probe(kind, key, container, selector))
        : (session ? session.read(kind, key, container) : probe(kind, key, container))
      try {
        const report = await investigate(input,target.type === 'ssh',item.title,verify,read)
        await verify()
        if (route) report.topology = reference(route)
        return report
      } finally {
        session?.close()
      }
    }, (item,report) => {
      item.lastInvestigation = report
      const signals = report.steps.filter(s => s.status === 'signal').length
      const missing = report.steps.filter(s => s.status === 'missing').length
      const stop = { complete: '检查结束', budget: '达到步数上限', timeout: '超时停止' }[report.stop]
      item.evidence.push(new Date(report.finishedAt).toISOString() + ' · 动态取证 · ' +
        (route ? route.name + ' · ' + route.revision + ' · ' : '') + stop +
        ' · 共 ' + report.steps.length + ' 步，异常线索 ' + signals + ' 步，采集缺失 ' + missing + ' 步')
    }, route ? db => assertRouteCurrent(db,route.id,route.revision) : undefined)
}
