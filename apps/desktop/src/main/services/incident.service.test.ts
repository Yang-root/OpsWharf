import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AlertNotification } from '../../shared/api'
import type { MonitorAlert } from '../../shared/incidents'
import { configure, detail, incidentState, list, startIncidents, stopIncidents, sync } from './incident.service'
import { indexLocal, snapshot } from './incident.model'
import { transaction } from '../models/incident.repository'

const fixture = vi.hoisted(() => ({
  dir: '', fetch: vi.fn(), items: [{ id: 'c', name: 'test', host: 'demo', port: 22, env: 'test' as const, updatedAt: '2020-01-01' }]
}))
vi.mock('electron', () => ({
  app: { getPath: () => fixture.dir },
  safeStorage: {
    isAsyncEncryptionAvailable: async () => true,
    getSelectedStorageBackend: () => 'test',
    encryptStringAsync: async (text: string) => Buffer.from(text).reverse(),
    decryptStringAsync: async (data: Buffer) => ({ result: data.reverse().toString() })
  }
}))
vi.mock('../connectors/alertmanager', () => ({ fetchAlerts: fixture.fetch, validateAddress: (v: string) => v }))
vi.mock('../models/connection.repository', () => ({ readConnections: async () => fixture.items }))
vi.mock('../models/fault.repository', () => ({ listFaultEvents: async () => [
  { id: 'f', createdAt: new Date().toISOString(), env: 'test', status: 'open' }
] }))
vi.mock('../models/release.repository', () => ({ readReleaseRecords: async () => [
  { id: 'bad', startedAt: new Date().toISOString(), env: 'prod', connectionId: 'c' },
  { id: 'good', startedAt: new Date().toISOString(), env: 'test', connectionId: 'c' }
] }))
const alert: MonitorAlert = { title: 'CPUHigh', env: 'test', instance: 'demo:22', severity: 'critical',
  startsAt: 100, fingerprint: 'abcdef', observation: 'active' }
const config = { version: 1, enabled: false, address: 'http://127.0.0.1:18080', tokenAction: 'replace' as const, token: 'mock-secret' }
function ingest(...alerts: MonitorAlert[]) {
  return transaction((db,s) => snapshot(db,s,alerts,fixture.items,Date.now()))
}
beforeEach(() => {
  fixture.dir = mkdtempSync(join(tmpdir(),'ops068-'))
  fixture.fetch.mockReset().mockResolvedValue([alert])
  fixture.items[0].updatedAt = '2020-01-01'
})
afterEach(() => {
  stopIncidents()
  vi.useRealTimers()
  rmSync(fixture.dir, { recursive: true, force: true })
})

it('容量上限拒绝整批写入，不覆盖未关闭事件', async () => {
  ingest(alert)
  transaction(db => {
    db.exec(`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<4999)
      INSERT INTO events SELECT 'demo'||n,'key'||n,json_object('source','local','lastAt',n) FROM seq`)
  })
  expect(() => ingest({ ...alert, observation: 'suppressed' }, { ...alert, startsAt: 120 })).toThrow('上限')
  const result = await list({ source: 'external' })
  expect(result.total).toBe(1)
  expect(result.items[0].observation).toBe('active')
})

it('快照重放、抑制、缺失与新轮次分离，保留已关闭结论', async () => {
  expect(ingest(alert,alert).added).toBe(1)
  expect(ingest(alert).added).toBe(0)
  ingest({ ...alert, observation: 'suppressed' })
  ingest()
  const [row] = (await list({})).items
  expect(row).toMatchObject({ status: 'open', observation: 'missing', connectionId: 'c' })
  expect((await detail(row.id)).evidence).toHaveLength(3)
  const closed = await detail(row.id,{ id: row.id, version: row.version, action: 'close', value: '已核实' })
  expect(closed.timeline[0]).toContain('已核实')
  expect(ingest(alert, { ...alert, startsAt: 101 }, { ...alert, env: 'prod' }).added).toBe(2)
  expect((await detail(row.id)).status).toBe('closed')
  expect((await list({ unmapped: true })).total).toBe(1)
})

it('按连接和环境取证，认领、备注和版本冲突，连接变更后不沿用旧绑定', async () => {
  ingest(alert)
  const [row] = (await list({})).items
  const input = { id: row.id, version: row.version, action: 'claim' as const, value: '小林' }
  const item = await detail(row.id,input)
  expect(item.related.join()).toContain('good')
  expect(item.related.join()).not.toContain('bad')
  expect(item.owner).toBe('小林')
  await expect(detail(row.id,input)).rejects.toThrow('变更')
  await expect(detail(row.id,{ ...input, version: item.version, action: 'close', value: ' ' })).rejects.toThrow()
  await detail(row.id,{ ...input, version: item.version, action: 'note', value: '复查中' })
  fixture.items[0].updatedAt = '2021-01-01'
  expect(await detail(row.id)).toMatchObject({ related: [], connectionId: '' })
})

it('待核对项可手工映射，解除后后续轮次不沿用', async () => {
  const a = { ...alert, instance: 'other' }
  ingest(a)
  const [row] = (await list({})).items
  const bound = await detail(row.id,{ id: row.id, version: row.version, action: 'bind', value: 'c' })
  expect(bound.connectionId).toBe('c')
  await detail(row.id,{ id: row.id, version: bound.version, action: 'unbind', value: '' })
  expect(ingest({ ...a, startsAt: 200 }).unmapped).toBe(1)
})

it('站内通知重放幂等，目标、任务和窗口互相隔离', async () => {
  const now = incidentState().since
  function local(i: number, taskId = 't', connectionId = 'c'): AlertNotification {
    return { id: String(i), createdAt: new Date(now + i*60000).toISOString(), connectionId, taskId,
      ruleId: 'r', ruleName: 'local', metric: 'rowCount', threshold: 1, operator: 'gt', severity: 'critical',
      value: 3, templateId: 'tpl', templateName: '', message: 'hidden', read: false }
  }
  const rows = [local(1),local(3),local(4,'t2'),local(5,'t','other'),local(20)]
  for (let i=0;i<2;i++) transaction((db,s) => indexLocal(db,s,rows,fixture.items))
  const result = await list({ source: 'local' })
  expect(result.total).toBe(4)
  const details = await Promise.all(result.items.map(i => detail(i.id)))
  expect(details.flatMap(i => i.evidence)).toHaveLength(5)
  expect(JSON.stringify(result)).not.toContain('hidden')
})

it('默认不轮询，启用每分钟一次，停用中止，状态不回显令牌', async () => {
  vi.useFakeTimers()
  startIncidents()
  await vi.advanceTimersByTimeAsync(60000)
  expect(fixture.fetch).not.toHaveBeenCalled()
  const saved = await configure({ ...config, enabled: true })
  expect(JSON.stringify(saved)).not.toContain(config.token)
  expect(readFileSync(join(fixture.dir,'incidents-v1.sqlite')).toString()).not.toContain(config.token)
  await vi.advanceTimersByTimeAsync(60000)
  expect(fixture.fetch).toHaveBeenCalledTimes(1)
  await configure({ ...config, version: saved.version, tokenAction: 'keep' })
  await vi.advanceTimersByTimeAsync(60000)
  expect(fixture.fetch).toHaveBeenCalledTimes(1)
  await list({})
})

it('并发同步受限，换源撤销旧请求，错误不覆盖上次快照', async () => {
  const saved = await configure(config)
  await sync(saved.version)
  fixture.fetch.mockRejectedValueOnce(new Error(config.token))
  await expect(sync(saved.version)).rejects.toThrow('同步失败')
  expect(incidentState().error).not.toContain(config.token)
  expect((await list({})).items[0].observation).toBe('active')
  let resolve!: (a: MonitorAlert[]) => void
  fixture.fetch.mockImplementationOnce(() => new Promise(done => { resolve = done }))
  const pending = sync(saved.version)
  await expect(sync(saved.version)).rejects.toThrow('等待')
  const next = { ...config, address: config.address + '1', version: saved.version }
  await expect(configure({ ...next, tokenAction: 'keep' })).rejects.toThrow('令牌')
  const active = await configure({ ...next, tokenAction: 'delete' })
  resolve([])
  await expect(pending).rejects.toThrow('变更')
  expect((await list({})).items[0].observation).toBe('active')
  await sync(active.version)
  expect((await list({})).total).toBe(2)
  expect((await configure({ clear: true, version: active.version })).hasToken).toBe(false)
})
