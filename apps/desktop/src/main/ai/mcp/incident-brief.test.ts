import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createOpsTools } from './tools'
import { transaction, findIncident, persist, type StoredIncident } from '../../models/incident.repository'
import { identity } from '../../services/incident.model'

const fixture = vi.hoisted(() => ({ dir: '', metrics: vi.fn(), query: vi.fn(), connections: ['one','two'].map(id => ({
  id, type: 'ssh', host: 'secret-host', env: 'test' as const, port: 22, updatedAt: 'initial', name: 'secret-name'
})) }))
vi.mock('electron', () => new Proxy({ app: { getPath: () => fixture.dir } }, {
  get: (target, key) => Reflect.get(target, key) ?? {}
}))
vi.mock('../../models/connection.repository', () => ({ readConnections: async () => fixture.connections }))
vi.mock('../../services/ssh.service', () => ({ readConnectionMetrics: fixture.metrics }))
vi.mock('../../services/query.service', () => ({ runQuery: fixture.query }))
const audit = vi.fn()
function tool(scope: Set<string> | null = null) {
  return createOpsTools({ scope: () => scope, audit, requestApproval: async () => false })
    .find(t => t.name === 'ops_incident_brief')!.handler
}

function add(id: string, index: number, values: Partial<StoredIncident> = {}) {
  transaction((db,s) => {
    s.origin = 'current'
    s.lastSuccess = Date.now()
    persist(db, {
      id, key: id, origin: s.origin, version: 0, status: 'open', source: 'external', observation: 'active',
      title: 'secret-title', severity: 'critical', instance: 'secret-host', env: 'test', fingerprint: 'secret',
      evidence: ['secret-body'], timeline: ['secret-note'], owner: 'secret-owner',
      binding: index < 0 ? '' : identity(fixture.connections[index]),
      connectionId: '', resource: '', startsAt: Date.now()-86400000, lastAt: Date.now(), ...values
    })
  })
}

beforeEach(() => {
  fixture.dir = mkdtempSync(join(tmpdir(),'ops069-'))
  fixture.connections[0].updatedAt = 'initial'
  fixture.connections[0].type = 'ssh'
  fixture.metrics.mockReset()
  fixture.query.mockReset()
  audit.mockClear()
})
afterEach(() => rmSync(fixture.dir, { recursive:true, force:true }))

it('未初始化不创建库，查询不修改快照，不携带自由文本', async () => {
  const run = tool()
  expect(await run({})).toMatchObject({ total: 0 })
  expect(readdirSync(fixture.dir)).toEqual([])
  add('a',0)
  const db = join(fixture.dir,'incidents-v1.sqlite')
  const before = readFileSync(db)
  const out = await run({})
  expect(JSON.stringify(out)).not.toContain('secret')
  expect(out).toMatchObject({ total: 1, items: [{ id:'a', assigned:true, evidenceCount:1 }] })
  expect(readFileSync(db).equals(before)).toBe(true)
  expect(audit).toHaveBeenCalledWith(expect.objectContaining({ tool:'ops_incident_brief',status:'ok' }))
})

it('统计前过滤越界、失效绑定和未绑定，精确查询不泄露编号存在性', async () => {
  add('a',0)
  add('b',1)
  add('c',-1)
  const run = tool(new Set(['one']))
  expect(await run({})).toMatchObject({ total:1, critical:1, items:[{ id:'a' }] })
  expect(await run({ incidentId:'b' })).toEqual(await run({ incidentId:'absent' }))
  await expect(run({ connectionId:'two' })).rejects.toThrow()
  expect(audit).toHaveBeenCalledWith(expect.objectContaining({ status:'error' }))
  fixture.connections[0].updatedAt = 'changed'
  expect(await run({})).toMatchObject({ total:0 })
  expect(await tool()({})).toMatchObject({ total:3 })
})

it('按严重程度与时间排序，汇总先于截断，关闭默认隐藏', async () => {
  add('low',0,{ severity:'info', owner:'', source:'local', observation:'threshold' })
  add('old',0,{ lastAt:Date.now()-7200000 })
  add('new',1)
  add('closed',1,{ status:'closed' })
  const run = tool()
  expect(await run({ limit:1 })).toMatchObject({ total:3, critical:2, unassigned:1, truncated:true, items:[{id:'new'}] })
  expect(await run({ hours:1, severity:'critical', source:'external' })).toMatchObject({ total:1 })
  expect(await run({ connectionId:'one',status:'all' })).toMatchObject({ total:2 })
  expect(await run({ incidentId:'closed' })).toMatchObject({ total:1, items:[{ warnings:['人工关闭不代表资源已恢复'] }] })
})

it('区分换源、同步失败、过期和采样缺失', async () => {
  add('a',0,{ observation:'missing' })
  const run = tool()
  transaction((_,s) => { s.lastSuccess -= 130000 })
  expect(JSON.stringify(await run({}))).toContain('快照已过期')
  transaction((_,s) => { s.error = 'secret-error' })
  expect(await run({})).toMatchObject({items:[{warnings:['最近一次同步失败','未再观察到，需复核恢复情况']}]})
  transaction((_,s) => { s.origin = 'replacement' })
  expect(JSON.stringify(await run({}))).toContain('来源已更换')
})

it('拒绝变更参数、非法范围、越界条数与未知枚举', async () => {
  const run = tool()
  for (const input of [{ action:'close' },{ hours:721 },{ limit:31 },{ limit:0 },{ source:'*' },{ status:'invalid' },{ incidentId:'  ' }]) {
    await expect(run(input)).rejects.toThrow('条件无效')
  }
})


function diagnose(scope = new Set(['one'])) {
  return createOpsTools({ scope: () => scope, audit, requestApproval: async () => false })
    .find(t => t.name === 'ops_incident_diagnose')!.handler
}
const request = { incidentId: 'a', connectionId: 'one', version: 1 }

it('只读主机诊断按告警排序，只保存固定数值和建议，摘要能看到版本并审计', async () => {
  add('a',0,{title:'DiskSpaceLow'})
  fixture.metrics.mockResolvedValue({ diskUsed:95, diskTotal:100, memoryUsed:1, memoryTotal:2,
    load1:1, cpuCount:4, secret:'sensitive' })
  const result = await diagnose()(request)
  expect(result).toMatchObject({ status:'critical', summary:expect.stringMatching(/^磁盘使用率 95%/) })
  expect(fixture.metrics).toHaveBeenCalledWith('one', 'initial')
  expect(fixture.query).not.toHaveBeenCalled()
  expect(await tool()({})).toMatchObject({ items:[{version:3, lastCheck:{status:'critical'},evidenceCount:2}] })
  expect(audit).toHaveBeenCalledWith(expect.objectContaining({ tool:'ops_incident_diagnose',status:'ok' }))
  expect(JSON.stringify(transaction(db => findIncident(db,'a')))).not.toContain('sensitive')
})

it.each(['mysql','postgres'])('数据库 %s 只执行固定容量查询', async type => {
  fixture.connections[0].type = type
  add('a',0)
  fixture.query.mockResolvedValue({ columns:['max_connections','current_connections'], rows:[[100,79]], rowCount:1 })
  expect(await diagnose()(request)).toMatchObject({ status:'warning',summary:'数据库连接使用率 79%' })
  expect(fixture.query).toHaveBeenCalledTimes(1)
  expect(fixture.query.mock.calls[0][0].sql).toMatch(/^SELECT /)
  expect(fixture.query.mock.calls[0][0].sql).not.toMatch(/LEFT\(|UPDATE|DELETE|INSERT/)
  expect(fixture.metrics).not.toHaveBeenCalled()
})

it('禁止越界、目标替换、过期、未绑定、关闭、换源、静默和额外命令', async () => {
  add('a',0)
  add('b',-1)
  add('c',0,{status:'closed'})
  add('d',0,{observation:'suppressed'})
  add('e',0,{origin:'other'})
  await expect(diagnose(new Set())(request)).rejects.toThrow()
  const run = diagnose(new Set(['one','two']))
  for (const value of [{...request,version:2},{...request,sql:'ignored'},{...request,connectionId:'two'},
    ...['b','c','d','e'].map(incidentId => ({ ...request,incidentId }))]) {
    await expect(run(value)).rejects.toThrow()
  }
  transaction((_,s) => {s.lastSuccess -= 180000})
  await expect(run(request)).rejects.toThrow('同步')
  expect(fixture.metrics).not.toHaveBeenCalled()
})

it('采集失败不保留异常正文，冷却按尝试时间持久化', async () => {
  add('a',0)
  fixture.metrics.mockRejectedValue(new Error('sensitive'))
  const run = diagnose()
  expect(await run(request)).toMatchObject({status:'failed'})
  await expect(run({...request,version:3})).rejects.toThrow('冷却')
  expect(JSON.stringify(transaction(db => findIncident(db,'a')))).not.toContain('sensitive')
  expect(fixture.metrics).toHaveBeenCalledTimes(1)
})

it('并发请求只执行一次，换绑时丢弃旧结果', async () => {
  add('a',0)
  let finish!: (metrics: object) => void
  fixture.metrics.mockImplementation(() => new Promise(resolve => {finish=resolve}))
  const run = diagnose()
  const pending = run(request)
  await vi.waitFor(() => expect(fixture.metrics).toHaveBeenCalledTimes(1))
  await expect(run({...request,version:2})).rejects.toThrow()
  transaction(db => {
    const item = findIncident(db,'a')
    item.binding = identity(fixture.connections[1])
    persist(db,item)
  })
  finish({})
  await expect(pending).rejects.toThrow('丢弃')
  expect(transaction(db => findIncident(db,'a')).lastCheck).toBeUndefined()
})

it('执行期间撤权不回传结果，缺失与正常采样分别标明', async () => {
  add('a',0)
  const scope = new Set(['one'])
  fixture.metrics.mockImplementationOnce(async () => {scope.clear(); return {}})
  await expect(diagnose(scope)(request)).rejects.toThrow()
  add('p',0)
  add('n',0)
  const sample = {diskUsed:2,diskTotal:10}
  fixture.metrics.mockResolvedValueOnce(sample).mockResolvedValueOnce({...sample,memoryUsed:2,memoryTotal:10,cpuCount:4,load1:1})
  expect(await diagnose()({...request,incidentId:'p'})).toMatchObject({status:'partial'})
  expect(await diagnose()({...request,incidentId:'n'})).toMatchObject({status:'ok'})
})
