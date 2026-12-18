import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createOpsTools } from './tools'
import { findIncident, persist, transaction } from '../../models/incident.repository'
import { identity } from '../../services/incident.model'
import { saveTopology, topologyState } from '../../services/incident-topology.service'

const fixture = vi.hoisted(() => ({
  dir: '',
  probe: vi.fn(),
  close: vi.fn(),
  read: vi.fn(),
  connections: ['ssh', 'mysql', 'redis'].map(type => ({
    id: type, type, host: 'private-host', env: 'test' as const, port: 22, updatedAt: 'initial', name: 'private-name'
  }))
}))
vi.mock('electron', () => new Proxy({ app: { getPath: () => fixture.dir } }, {
  get: (target, key) => Reflect.get(target, key) ?? {}
}))
vi.mock('../../models/connection.repository', () => ({ readConnections: fixture.read }))
vi.mock('../../services/investigation-probes', () => ({
  probe: fixture.probe,
  createProbeSession: () => ({ read: fixture.probe, close: fixture.close })
}))

const audit = vi.fn()
const request = { incidentId: 'evt', version: 1, connectionId: 'ssh', symptom: 'slow' }
const withDependencies = { ...request, databaseId: 'mysql', redisId: 'redis' }
const name = 'ops_incident_investigate'
function tool(scope: Set<string> | null = null, toolName = name) {
  return createOpsTools({ scope: () => scope, audit, requestApproval: async () => false })
    .find(t => t.name === toolName)!
}

beforeEach(() => {
  fixture.dir = mkdtempSync(join(tmpdir(), 'ops074-mcp-'))
  audit.mockClear()
  fixture.close.mockClear()
  fixture.read.mockReset().mockResolvedValue(fixture.connections)
  fixture.probe.mockReset().mockResolvedValue({ values: {
    memoryPercent: 30, diskPercent: 40, loadPerCpu: 0.3, total: 3, unhealthy: 0,
    connectionPercent: 35, longQueries: 2, lockWaits: 1, clients: 8, blocked: 0,
    usedBytes: 100, maxBytes: 200, payload: 'private-log'
  } })
  transaction(db => persist(db, {
    id: 'evt', key: 'evt', origin: '', version: 0, status: 'open', source: 'local', observation: 'threshold',
    title: 'private-title', severity: 'critical', instance: 'private-host', env: 'test', fingerprint: 'private',
    evidence: ['private-body'], timeline: ['private-note'], owner: 'private-owner',
    binding: identity(fixture.connections[0]), connectionId: '', resource: '', startsAt: Date.now(), lastAt: Date.now()
  }))
})
afterEach(() => rmSync(fixture.dir, { recursive: true, force: true }))

it('按需取证只使用显式依赖，输出脱敏结论并审计', async () => {
  const entry = tool(new Set(['ssh', 'mysql', 'redis']))
  expect(entry.inputSchema).toMatchObject({ additionalProperties: false, required: ['incidentId', 'version', 'connectionId'] })
  const result = await entry.handler(withDependencies)
  expect(result).toMatchObject({ hypotheses: expect.arrayContaining([expect.stringContaining('锁等待')]) })
  expect(fixture.probe.mock.calls.map(call => call[1])).toEqual(['ssh', 'ssh', 'mysql', 'mysql', 'mysql', 'redis', 'redis'])
  expect(JSON.stringify([result, audit.mock.calls])).not.toContain('private')
  expect(audit).toHaveBeenCalledWith(expect.objectContaining({ tool: name, status: 'ok', connectionId: 'ssh' }))
})

it('未传依赖时不扫描数据库、缓存，不把采集错误正文回传或审计', async () => {
  fixture.probe.mockRejectedValueOnce(new Error('private credentials'))
  const result = await tool().handler(request)
  expect(result).toMatchObject({ steps: expect.arrayContaining([expect.objectContaining({ status: 'missing' })]) })
  expect(fixture.probe.mock.calls.every(call => call[1] === 'ssh')).toBe(true)
  expect(JSON.stringify([result, audit.mock.calls])).not.toContain('private')
})

it('任一目标不在授权范围内，拒绝整次取证', async () => {
  for (const allowed of [['mysql', 'redis'], ['ssh', 'redis'], ['ssh', 'mysql']]) {
    await expect(tool(new Set(allowed)).handler(withDependencies)).rejects.toThrow()
  }
  expect(fixture.probe).not.toHaveBeenCalled()
  expect(fixture.read).not.toHaveBeenCalled()
  expect(audit).toHaveBeenCalledTimes(3)
  expect(audit).toHaveBeenCalledWith(expect.objectContaining({ tool: name, status: 'error' }))
})

it('底层异常不泄露给 Agent 或审计', async () => {
  fixture.read.mockRejectedValueOnce(new Error('private storage'))
  await expect(tool().handler(request)).rejects.toThrow('事件取证不可用')
  expect(audit).toHaveBeenCalledWith(expect.objectContaining({ tool: name, status: 'error' }))
  expect(JSON.stringify(audit.mock.calls)).not.toContain('private')
})

it('执行期间撤销依赖权限，后续探测停止且不保存结果', async () => {
  const scope = new Set(['ssh', 'mysql', 'redis'])
  fixture.probe.mockImplementationOnce(async () => {
    scope.delete('redis')
    return { values: { memoryPercent: 30, diskPercent: 40, loadPerCpu: 0.3 } }
  })
  await expect(tool(scope).handler(withDependencies)).rejects.toThrow()
  expect(fixture.probe).toHaveBeenCalledTimes(1)
  expect(transaction(db => findIncident(db, 'evt')).lastInvestigation).toBeUndefined()
})

it('非法参数在审计前丢弃，错误不携带原始输入', async () => {
  for (const patch of [{ sql: 'private SQL' }, { symptom: 'private message' }, { connectionId: 'private host' },
    { redisId: 'private endpoint' }, { version: 'private input' }]) {
    await expect(tool().handler({ ...request, ...patch })).rejects.toThrow(/^(?!.*private)/)
  }
  expect(audit).toHaveBeenCalledTimes(5)
  expect(JSON.stringify(audit.mock.calls)).not.toContain('private')
  expect(fixture.probe).not.toHaveBeenCalled()
})

const topology = 'ops_incident_topology'
const impact = 'ops_incident_impact'
const query = { incidentId:'evt', connectionId:'ssh', version:1 }
const fields = { action:'upsert', name:'订单', connectionId:'ssh', project:'private-project',
  service:'private-api', databaseId:'mysql', redisId:'redis', allowAgent:true }
async function saveRoute(params: Record<string, unknown> = {}) {
  const { token } = await topologyState()
  const saved = await saveTopology({ ...fields, token, ...params })
  return saved.routes.find(r => r.name === (params.name ?? fields.name))!
}

it.each(['ssh','mysql','redis'])('影响分析从 %s 反查可用服务，只读本机且不触发采样', async connectionId => {
  const active = await saveRoute()
  await saveRoute({name:'private-local',allowAgent:false})
  const event = transaction(db => {
    const item = findIncident(db,'evt')
    item.binding = identity(fixture.connections.find(c => c.id === connectionId)!)
    persist(db,item)
    return item
  })
  const input = { ...query, connectionId, version:event.version }
  const entry = tool(new Set(['ssh','mysql','redis']),impact)
  expect(entry.inputSchema).toMatchObject({additionalProperties:false,required:['incidentId','version','connectionId']})
  const result = await entry.handler(input)
  expect(result).toMatchObject({source:connectionId,items:[{id:active.id,priority:2,name:active.name}]})
  expect(JSON.stringify([result,audit.mock.calls])).not.toContain('private')
  expect(audit).toHaveBeenCalledWith(expect.objectContaining({tool:impact,status:'ok',connectionId}))
  expect(transaction(db => findIncident(db,'evt'))).toEqual(event)
  expect(fixture.probe).not.toHaveBeenCalled()
})

it('影响报告不暴露作用域之外的依赖或数量，拒绝越权及旧版事件', async () => {
  const allowed = tool(new Set(['ssh','mysql']),impact)
  const empty = await allowed.handler(query)
  await saveRoute()
  expect(await allowed.handler(query)).toEqual({...empty as object,generatedAt:expect.any(Number)})
  await expect(tool(new Set(),impact).handler(query)).rejects.toThrow()
  await expect(tool(null,impact).handler({...query,version:2})).rejects.toThrow()
  expect(fixture.probe).not.toHaveBeenCalled()
})

it('影响查询不接受主动检查参数，校验与存储错误不会泄漏至审计', async () => {
  const entry = tool(null,impact)
  await expect(entry.handler({...query,topologyId:'private-id',topologyRevision:'private-revision'})).rejects.toThrow()
  expect(fixture.read).not.toHaveBeenCalled()
  fixture.read.mockRejectedValueOnce(new Error('private host'))
  await expect(entry.handler(query)).rejects.toThrow('影响报告不可用')
  expect(audit).toHaveBeenCalledTimes(2)
  expect(audit).toHaveBeenCalledWith(expect.objectContaining({tool:impact,status:'error'}))
  expect(JSON.stringify(audit.mock.calls)).not.toContain('private')
  expect(fixture.probe).not.toHaveBeenCalled()
})

it('本地拓扑只读查询返回授权关系的必要字段，查询不触发取证或更新事件', async () => {
  const { id, revision } = await saveRoute()
  await saveRoute({ name:'private-local', allowAgent:false })
  const entry = tool(null,topology)
  expect(entry.inputSchema).toMatchObject({ additionalProperties:false, required:['incidentId','version','connectionId'] })
  const result = await entry.handler(query)
  expect(result).toEqual({ routes:[{ id, revision, name:'订单', databaseId:'mysql', redisId:'redis' }] })
  expect(fixture.probe).not.toHaveBeenCalled()
  expect(transaction(db => findIncident(db,'evt')).version).toBe(1)
  expect(audit).toHaveBeenCalledWith(expect.objectContaining({tool:topology,status:'ok',connectionId:'ssh'}))
  expect(JSON.stringify([result,audit.mock.calls])).not.toContain('private')
})

it('事件版本、绑定和作用域在服务拓扑查询和取证中生效', async () => {
  const { id:topologyId, revision:topologyRevision } = await saveRoute()
  const limited = new Set(['ssh','mysql'])
  await expect(tool(limited,topology).handler(query)).resolves.toEqual({routes:[]})
  await expect(tool(limited).handler({...request,topologyId,topologyRevision})).rejects.toThrow()
  await expect(tool(null,topology).handler({...query,version:2})).rejects.toThrow()
  await expect(tool(new Set(),topology).handler(query)).rejects.toThrow()
  expect(fixture.probe).not.toHaveBeenCalled()
  expect(transaction(db => findIncident(db,'evt')).version).toBe(1)
})

it('Agent 使用授权关系取证，报告和审计不泄露 Compose 参数', async () => {
  const { id:topologyId, revision:topologyRevision } = await saveRoute()
  const entry = tool(new Set(['ssh','mysql','redis']))
  expect(entry.inputSchema).toMatchObject({ properties:{topologyId:{format:'uuid'},topologyRevision:{format:'uuid'}} })
  const result = await entry.handler({ ...request, topologyId, topologyRevision })
  expect(result).toMatchObject({ topology:{ id:topologyId, revision:topologyRevision, name:'订单' } })
  expect(fixture.probe).toHaveBeenCalledWith('docker','ssh',undefined,{project:fields.project,service:fields.service})
  expect(fixture.probe.mock.calls.map(call => call[1])).toEqual(expect.arrayContaining(['ssh','mysql','redis']))
  expect(audit).toHaveBeenCalledWith(expect.objectContaining({tool:name,status:'ok',args:expect.stringContaining(topologyRevision)}))
  expect(JSON.stringify([result,audit.mock.calls])).not.toContain('private')
})

it('已知关系编号也不允许越过 Agent 开关或使用旧版', async () => {
  const {id,revision} = await saveRoute()
  const disabled = await saveRoute({id,allowAgent:false})
  for (const topologyRevision of [revision,disabled.revision])
    await expect(tool().handler({...request,topologyId:id,topologyRevision})).rejects.toThrow()
  expect(fixture.probe).not.toHaveBeenCalled()
  expect(transaction(db => findIncident(db,'evt')).version).toBe(1)
})

it('首步采集期间撤销 Agent 拓扑授权，后续采集和报告入库被拒绝', async () => {
  const { id:topologyId, revision:topologyRevision } = await saveRoute()
  fixture.probe.mockImplementationOnce(async () => {
    await saveRoute({id:topologyId,allowAgent:false})
    return {values:{memoryPercent:20,diskPercent:30,loadPerCpu:0.1}}
  })
  await expect(tool().handler({...request,topologyId,topologyRevision})).rejects.toThrow()
  expect(fixture.probe).toHaveBeenCalledTimes(1)
  expect(transaction(db => findIncident(db,'evt')).lastInvestigation).toBeUndefined()
  expect(audit).toHaveBeenCalledWith(expect.objectContaining({tool:name,status:'error'}))
})

it('拓扑关系禁止混传或缺参，非法查询及内部错误不记录明文', async () => {
  const { id:topologyId, revision:topologyRevision } = await saveRoute()
  for (const patch of [{topologyId},{topologyRevision},{topologyId,topologyRevision,redisId:'private-id'},
    {topologyId,topologyRevision,databaseId:'private-db'}])
    await expect(tool().handler({...request,...patch})).rejects.toThrow()
  await expect(tool(null,topology).handler({...query,config:'private-config'})).rejects.toThrow()
  fixture.read.mockRejectedValueOnce(new Error('private host'))
  await expect(tool(null,topology).handler(query)).rejects.toThrow('服务拓扑不可用')
  expect(audit).toHaveBeenCalledTimes(6)
  expect(JSON.stringify(audit.mock.calls)).not.toContain('private')
  expect(fixture.probe).not.toHaveBeenCalled()
})
