import { createHash, randomUUID } from 'node:crypto'
import type { PolicyState, PolicyInput, CheckResult } from '../../shared/incidents'
import { readConnections, type StoredConnection } from '../models/connection.repository'
import { IncidentError, transaction, type IncidentSettings, type StoredIncident, type StoredPolicy } from '../models/incident.repository'
import { identity } from './incident.model'
import { diagnoseIncident } from './incident-check.service'
import { publishDiagnosis } from './feishu.service'

const supported = (c: StoredConnection) => ['ssh','mysql','postgres'].includes(c.type)
function grant(c: StoredConnection) {
  return createHash('sha256').update(JSON.stringify([identity(c), c.type, c.username, c.database])).digest('hex')
}
function recent(s: IncidentSettings) {
  return (s.attempts ?? []).filter(entry => entry.at > Date.now() - 3600000)
}
function valid(p: StoredPolicy, s: IncidentSettings, c?: StoredConnection) {
  return !!c && supported(c) && grant(c) === p.binding && (!p.external || !!s.origin && p.origin === s.origin)
}
function view(s: IncidentSettings, resources: StoredConnection[]): PolicyState {
  const attempts = recent(s)
  return {
    version: s.policyVersion ?? 0, externalAvailable: !!s.origin,
    targets: resources.filter(supported).map(c => ({ id:c.id, name:c.name, env:c.env, type:c.type, binding:grant(c) })),
    policies: (s.policies ?? []).map(p => {
      const { connectionId, local, external, minimum, hourly, notify, last } = p
      return { connectionId, local, external, minimum, hourly, notify, last,
        valid: valid(p,s,resources.find(c => c.id === connectionId)),
        used: attempts.filter(a => a.id === connectionId).length }
    })
  }
}
export async function listPolicies() {
  const resources = await readConnections()
  return transaction((_,s) => view(s,resources))
}
export async function savePolicy(input: PolicyInput) {
  const resources = await readConnections()
  return transaction((_,s) => {
    if (!input || typeof input.connectionId !== 'string' || !input.connectionId || (s.policyVersion ?? 0) !== input.version) {
      throw new IncidentError('策略已变更，请刷新')
    }
    const connectionId = input.connectionId
    const others = (s.policies ?? []).filter(p => p.connectionId !== connectionId)
    if ('remove' in input) {
      if (input.remove !== true || others.length === s.policies?.length || !s.policies) throw new IncidentError('策略不存在')
    } else {
      const { local, external, minimum, hourly, notify, binding } = input
      const c = resources.find(c => c.id === connectionId)
      if (!c || !supported(c) || grant(c) !== binding) throw new IncidentError('目标已变更，请刷新后重新授权')
      if (![local,external,notify].every(v => typeof v === 'boolean') || !(local || external)
        || (external && !s.origin) || !['critical','warning'].includes(minimum)
        || !Number.isInteger(hourly) || hourly < 1 || hourly > 6) throw new IncidentError('请核对来源、等级和每小时次数')
      others.push({ connectionId, binding, local, external, minimum, hourly, notify, origin:s.origin,
        revision:randomUUID(), since:Date.now(), last:'等待新事件' })
    }
    s.policies = others
    s.policyVersion = input.version + 1
    s.attempts = recent(s)
    return view(s,resources)
  })
}

function reason(p: StoredPolicy, item: StoredIncident, since: number) {
  const now = Date.now()
  if (!p[item.source]) return '来源未授权'
  if (item.severity !== 'critical' && (item.severity !== 'warning' || p.minimum !== 'warning')) return '未达到策略等级'
  if (!Number.isFinite(item.startsAt) || item.startsAt <= Math.max(p.since,since) ||
    item.startsAt > now || now - item.startsAt > 120000) return '历史事件或时间不符'
  if (item.status !== 'open' || (item.source === 'external' && item.observation !== 'active')) return '非活动新事件'
  return ''
}

function log(p: StoredPolicy, id: string, text: string) {
  p.last = new Date().toLocaleString('zh-CN') + ' · ' + id.slice(0,8) + ' · ' + text
}
const labels: Record<CheckResult['status'],string> = {
  ok:'未达诊断阈值', warning:'警告', critical:'严重', partial:'数据不完整', failed:'采集失败'
}

let session = 0
let queue = Promise.resolve()
let pending = 0
export function enableAutoDiagnosis(active: boolean) {
  session = active ? Date.now() : 0
}

async function run(item: StoredIncident, policy: StoredPolicy, since: number) {
  const { connectionId, revision } = policy
  const lookup = (s: IncidentSettings) => s.policies?.find(p => p.revision === revision && p.connectionId === connectionId)
  try {
    const result = await diagnoseIncident({ incidentId:item.id, version:item.version, connectionId },
      () => session === since ? new Set([connectionId]) : new Set<string>(), (s,current,target) => {
        const p = lookup(s)
        if (!p || !valid(p,s,target) || session !== since) throw new IncidentError('策略已失效')
        const blocked = reason(p,current,since)
        if (blocked) throw new IncidentError(blocked)
        const attempts = recent(s)
        const used = attempts.filter(a => a.id === connectionId)
        if (used.length >= p.hourly) throw new IncidentError('每小时额度已用完')
        if (used.some(a => Date.now() - a.at < 60000)) throw new IncidentError('连接冷却中')
        s.attempts = [...attempts,{ id:connectionId, at:Date.now() }]
        log(p,item.id,'已提交')
      })
    const notify = transaction((_,s) => {
      const p = lookup(s)
      if (p) log(p,item.id,labels[result.status])
      return p?.notify === true
    })
    if (notify) void publishDiagnosis(item.id,result.status,item.severity === 'critical' ? 'critical' : 'warning',
      () => session === since && transaction((_,s) => {
        const p = lookup(s)
        return !!p?.notify && (!p.external || p.origin === s.origin)
      })).catch(() => {})
  } catch (error) {
    transaction((_,s) => {
      const p = lookup(s)
      if (p) log(p,item.id,error instanceof IncidentError ? error.message : '自动诊断未完成')
    })
  }
}

// 只消费本轮已提交的新事件。超限和退出都不重放。
export function scheduleChecks(created: StoredIncident[], resources: StoredConnection[]): Promise<void> {
  const since = session
  if (!since || !created.length) return queue
  try {
    const jobs = transaction((_,s) => {
      if (!s.policies?.length) return []
      const targets = new Map(resources.map(c => [identity(c),c]))
      const policies = new Map(s.policies.map(p => [p.connectionId,p]))
      const batch: { item: StoredIncident; policy: StoredPolicy }[] = []
      for (const item of created) {
        const c = targets.get(item.binding)
        const policy = c && policies.get(c.id)
        if (!policy || !valid(policy,s,c)) continue
        const blocked = reason(policy,item,since)
        if (blocked || batch.length + pending >= 32) {
          log(policy,item.id,blocked || '队列已满')
          continue
        }
        batch.push({ item,policy })
      }
      return batch
    })
    for (const job of jobs) {
      pending++
      queue = queue.then(() => run(job.item,job.policy,since)).catch(() => {}).finally(() => { pending-- })
    }
  } catch { /* 自动检查不可用时仍保留已入库的告警。 */ }
  return queue
}
