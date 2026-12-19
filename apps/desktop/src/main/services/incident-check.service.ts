import type { CheckInput } from '../../shared/incidents'
import { readConnections, type StoredConnection } from '../models/connection.repository'
import { findIncident, IncidentError, persist, transaction, type IncidentSettings, type StoredIncident } from '../models/incident.repository'
import { identity } from './incident.model'
import { checkPlan, summarizeCheck } from './incident-check.model'
import { collectIncidentSignals } from './diagnosis.service'
import type { DatabaseSync } from 'node:sqlite'

const running = new Set<string>()

/** 三个入口共用同一事件的占位事务、版本校验和冷却。网络采集期间不持有 SQLite 锁。 */
export async function withIncidentCheck<T>(
  input: CheckInput, target: StoredConnection, label: string,
  reserve: ((settings: IncidentSettings, item: StoredIncident, target: StoredConnection) => void) | undefined,
  run: (item: StoredIncident, rules: ReturnType<typeof checkPlan>['rules'], validate: () => void) => Promise<T>,
  save: (item: StoredIncident, result: T) => void,
  validateRoute?: (db: DatabaseSync) => void
) {
  const { incidentId, version } = input
  const binding = identity(target)
  const { rules, snapshot } = transaction((db,s) => {
    const denied = new IncidentError('事件或资源不可用，请刷新后核对授权和绑定')
    let item
    try { item = findIncident(db,incidentId) } catch { throw denied }
    if (item.binding !== binding) throw denied
    validateRoute?.(db)
    if (item.version !== version) throw new IncidentError('事件已变更，请刷新')
    const { plan, rules } = checkPlan(item,s,target)
    if (plan.blocked) throw new IncidentError(plan.blocked)
    if (running.has(incidentId) || plan.retryAt > Date.now()) throw new IncidentError('诊断进行中或处于 60 秒冷却期')
    if (item.evidence.length >= 1000 || item.timeline.length >= 500) throw new IncidentError('事件记录已达上限')
    reserve?.(s,item,target)
    item.attemptedAt = Date.now()
    item.timeline.push(new Date().toISOString() + ' · ' + label + ' · ' + plan.label)
    persist(db,item)
    return { rules, snapshot: item }
  })
  const verify = (result?: { value: T }) => transaction((db,s) => {
    validateRoute?.(db)
    const item = findIncident(db,incidentId)
    if (item.version !== snapshot.version || item.binding !== binding || checkPlan(item,s,target).plan.blocked) {
      throw new IncidentError('事件已变更，旧诊断结果已丢弃')
    }
    if (result) {
      save(item,result.value)
      persist(db,item)
    }
  })
  running.add(incidentId)
  try {
    const result = await run(snapshot,rules,() => verify())
    verify({ value: result })
    return result
  } finally { running.delete(incidentId) }
}

export async function diagnoseIncident(input: CheckInput | Record<string,unknown>, scope: () => ReadonlySet<string> | null,
  reserve?: (settings: IncidentSettings, item: StoredIncident, target: Awaited<ReturnType<typeof readConnections>>[number]) => void) {
  const { incidentId, connectionId, version } = input ?? {}
  if (typeof incidentId !== 'string' || typeof connectionId !== 'string' ||
      !/^[\w.-]{1,128}$/.test(incidentId) || !/^[\w.-]{1,128}$/.test(connectionId) ||
      !Number.isSafeInteger(version) || Object.keys(input).some(k => !['incidentId','version','connectionId'].includes(k))) {
    throw new IncidentError('请提供有效的事件、版本与关联连接')
  }
  const denied = new IncidentError('事件或资源不可用，请刷新后核对授权和绑定')
  const permitted = () => {
    const ids = scope()
    return ids === null || ids.has(connectionId)
  }
  if (!permitted()) throw denied
  const target = (await readConnections()).find(c => c.id === connectionId)
  if (!target || !permitted()) throw denied
  const binding = identity(target)
  return withIncidentCheck({ incidentId, connectionId, version: Number(version) },target,
    reserve ? '策略自动诊断' : '发起只读诊断',reserve,
    async (_,rules) => {
      const signals = await collectIncidentSignals(target).catch(() => ({}))
      const current = (await readConnections()).find(c => c.id === connectionId)
      if (!current || identity(current) !== binding || !permitted()) throw denied
      return summarizeCheck(rules,signals)
    }, (item,result) => {
      item.lastCheck = result
      item.evidence.push(new Date(result.at).toISOString() + ' · 只读诊断 · ' + result.summary + ' · ' + result.advice)
    })
}
