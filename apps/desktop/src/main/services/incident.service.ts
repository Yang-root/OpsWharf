import { safeStorage } from 'electron'
import { enableAutoDiagnosis, scheduleChecks } from './auto-diagnosis.service'
import type { StoredIncident } from '../models/incident.repository'
import { checkPlan } from './incident-check.model'
import { randomUUID } from 'node:crypto'
import type { IncidentDetail, IncidentQuery, IncidentUpdate, MonitorConfig, MonitorState } from '../../shared/incidents'
import { fetchAlerts, validateAddress } from '../connectors/alertmanager'
import { readNotifications } from '../models/alert.repository'
import { readConnections } from '../models/connection.repository'
import { readReleaseRecords } from '../models/release.repository'
import { listFaultEvents } from '../models/fault.repository'
import { transaction, IncidentError, summaries, findIncident, type IncidentSettings } from '../models/incident.repository'
import { change, indexLocal, snapshot, project } from './incident.model'

function state(s: IncidentSettings): MonitorState {
  const { version, address, enabled, lastSuccess, error, since, gap, localError } = s
  return { version, address, enabled, lastSuccess, error, since, gap, localError, hasToken: !!s.encrypted }
}
function check(s: IncidentSettings, version: number) {
  if (s.version !== version) throw new IncidentError('配置已变更，请刷新')
}

let flight: AbortController | undefined
let timer: ReturnType<typeof setInterval> | undefined
let local = Promise.resolve()
export function indexNotifications() {
  local = local.then(async () => {
    const [rows, resources] = await Promise.all([readNotifications(), readConnections()])
    const created: StoredIncident[] = []
    transaction((db,s) => indexLocal(db, s, rows, resources, created))
    void scheduleChecks(created,resources)
  }).catch(error => {
    try {
      transaction((_,s) => { s.localError = error instanceof IncidentError ? error.message : '站内索引更新失败' })
    } catch { /* 站内通知写入独立完成 */ }
  })
  return local
}

export function startIncidents() {
  if (timer) return
  enableAutoDiagnosis(true)
  function tick() {
    try {
      const config = incidentState()
      void indexNotifications()
      if (config.enabled && !flight) void sync(config.version).catch(() => {})
    } catch { /* 配置不可用时不发起同步，下轮重试 */ }
  }
  tick()
  timer = setInterval(tick, 60000)
}
export function stopIncidents() {
  enableAutoDiagnosis(false)
  clearInterval(timer)
  timer = undefined
  flight?.abort()
}

export function incidentState() {
  return transaction((_,s) => state(s))
}

export async function configure(input: MonitorConfig) {
  const prior = incidentState()
  if (input?.version !== prior.version) throw new IncidentError('配置已变更，请刷新')
  let address = '', enabled = false, encrypted: string | undefined = ''
  if (!('clear' in input && input.clear === true)) {
    if ('clear' in input || typeof input.enabled !== 'boolean' || typeof input.address !== 'string') throw new IncidentError('配置无效')
    try { address = validateAddress(input.address) } catch { throw new IncidentError('请填写 HTTPS 服务地址，仅本机回环可使用 HTTP') }
    enabled = input.enabled
    if (input.tokenAction === 'replace') {
      if (!input.token || typeof input.token !== 'string' || !/^[a-zA-Z0-9._~+/=-]{1,4096}$/.test(input.token)) throw new IncidentError('令牌格式无效')
      if (!await safeStorage.isAsyncEncryptionAvailable() ||
        (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')) throw new IncidentError('系统加密不可用')
      encrypted = (await safeStorage.encryptStringAsync(input.token)).toString('base64')
    } else if (input.tokenAction === 'keep') {
      if (prior.hasToken && address !== prior.address) throw new IncidentError('更换地址时请重新填写或删除令牌')
      encrypted = undefined
    } else if (input.tokenAction !== 'delete') throw new IncidentError('令牌操作无效')
  }
  const saved = transaction((db,s) => {
    check(s,input.version)
    if (!address || s.address !== address) {
      s.origin = address ? randomUUID() : ''
      s.policyVersion = (s.policyVersion ?? 0) + 1
      s.lastSuccess = 0
      s.error = ''
      db.exec('DELETE FROM mapping')
    }
    s.version++
    s.address = address
    s.enabled = enabled
    if (encrypted !== undefined) s.encrypted = encrypted
    return state(s)
  })
  flight?.abort()
  return saved
}

export async function sync(version: number) {
  const settings = transaction((_,s) => { check(s,version); return s })
  if (!settings.address || flight) throw new IncidentError('请先保存地址并等待当前同步结束')
  const controller = new AbortController()
  flight = controller
  try {
    const token = settings.encrypted ? (await safeStorage.decryptStringAsync(Buffer.from(settings.encrypted,'base64'))).result : ''
    controller.signal.throwIfAborted()
    const alerts = await fetchAlerts(settings.address, token, controller.signal)
    const resources = await readConnections()
    controller.signal.throwIfAborted()
    const created: StoredIncident[] = []
    const result = transaction((db,s) => {
      check(s, version)
      return snapshot(db,s,alerts,resources,Date.now(),created)
    })
    void scheduleChecks(created,resources)
    return result
  } catch (error) {
    const message = error instanceof IncidentError ? error.message : '同步失败，请检查网络、授权和响应格式。已保留上次快照'
    transaction((_,s) => { check(s,version); s.error = message })
    throw new IncidentError(message)
  } finally {
    flight = undefined
  }
}

export async function list(query: IncidentQuery) {
  const page = query?.page ?? 1
  if (!query || !Number.isSafeInteger(page) || page < 1 || page > 5000 ||
    (query.source !== undefined && !['local','external'].includes(query.source)) ||
    (query.status !== undefined && !['open','claimed','closed'].includes(query.status)) ||
    (query.unmapped !== undefined && typeof query.unmapped !== 'boolean')) throw new IncidentError('筛选条件无效')
  await local
  const resources = await readConnections()
  const rows = transaction(db => summaries(db)).filter(r => (!query.source || query.source === r.source)
    && (!query.status || query.status === r.status)).map(r => project(r, resources))
    .filter(r => !query.unmapped || !r.connectionId).sort((a,b) => b.lastAt - a.lastAt)
  return { items: rows.slice((page-1)*20, page*20), total: rows.length }
}

export async function detail(id: string, edit?: IncidentUpdate): Promise<IncidentDetail> {
  if (!id || typeof id !== 'string' || id.length > 64) throw new IncidentError('事件编号无效')
  const resources = await readConnections()
  const item = transaction((db,s) => {
    const current = findIncident(db,id)
    if (edit) change(db,s,current,edit,resources)
    const projected = project(current,resources)
    const target = resources.find(c => c.id === projected.connectionId)
    const { plan } = checkPlan(current,s,target)
    return { ...projected, plan, lastCheck: target ? current.lastCheck : undefined,
      lastInvestigation: target ? current.lastInvestigation : undefined, sourceCurrent: current.source === 'local' || current.origin === s.origin }
  })
  const target = resources.find(c => c.id === item.connectionId)
  const related: string[] = []
  if (target) {
    const recent = (time: string) => Date.parse(time) >= item.lastAt - 86400000 && Date.parse(time) <= item.lastAt + 86400000
    const peers = transaction(db => summaries(db)).filter(other =>
      other.source !== item.source && Math.abs(other.lastAt - item.lastAt) <= 86400000 &&
      project(other, [target]).connectionId === target.id)
    for (const peer of peers) {
      related.push((peer.source === 'local' ? '站内告警' : '外部告警') + ' · ' + peer.title + ' · ' + peer.id)
    }
    try {
      for (const f of await listFaultEvents({ connectionId: target.id, limit: 500 })) {
        if (f.env === target.env && recent(f.createdAt)) related.push('容器故障 · ' + f.createdAt + ' · ' + f.status + ' · ' + f.id)
      }
    } catch { related.push('故障记录读取失败') }
    try {
      for (const r of await readReleaseRecords()) {
        if (r.connectionId === target.id && r.env === target.env && recent(r.startedAt)) related.push('发布 · ' + r.startedAt + ' · ' + r.status + ' · ' + r.id)
      }
    } catch { related.push('发布记录读取失败') }
  }
  return { ...item, connections: resources.map(({ id,name,env,type }) => ({ id,name,env,type })), related }
}
