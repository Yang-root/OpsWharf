import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createOpsTools } from './tools'
import { transaction, persist, type StoredIncident } from '../../models/incident.repository'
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
const sources = vi.hoisted(() => ({ releases:vi.fn(), faults:vi.fn(), search:vi.fn() }))
vi.mock('../../models/release.repository', () => ({ readReleaseRecords:sources.releases }))
vi.mock('../../models/fault.repository', () => ({ listFaultEvents:sources.faults, getFaultEvent:vi.fn() }))
vi.mock('../../services/knowledge.service', () => ({ searchKnowledge:sources.search }))
const audit = vi.fn()
function tool(scope: Set<string> | null = null) {
  return createOpsTools({ scope: () => scope, audit, requestApproval: async () => false })
    .find(t => t.name === 'ops_incident_analysis')!.handler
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
  fixture.dir = mkdtempSync(join(tmpdir(),'ops072-'))
  fixture.connections[0].updatedAt = 'initial'
  fixture.connections[0].type = 'ssh'
  fixture.metrics.mockReset()
  fixture.query.mockReset()
  sources.releases.mockReset().mockResolvedValue([])
  sources.faults.mockReset().mockResolvedValue([])
  sources.search.mockReset().mockResolvedValue({sourceStates:[],hits:[],conflicts:[]})
  audit.mockClear()
})

afterEach(() => rmSync(fixture.dir, { recursive:true, force:true }))

const request = { incidentId:'evt', connectionId:'one', version:1 }
const check = { at:Date.now(), summary:'secret', advice:'secret', status:'critical' as const, metrics:{memoryPercent:98} }

it('分析引用实测数值、保留核查步骤，审计且不改库或接触目标', async () => {
  add('evt',0,{ lastCheck:check })
  const path = join(fixture.dir,'incidents-v1.sqlite')
  const before = readFileSync(path)
  const result = await tool(new Set(['one']))(request)
  expect(result).toMatchObject({hypotheses:[{cause:expect.stringContaining('内存'),basis:expect.stringContaining('98%'),verify:expect.stringContaining('缓存')}]})
  expect(JSON.stringify(result)).not.toContain('secret')
  expect(readFileSync(path).equals(before)).toBe(true)
  expect(audit).toHaveBeenCalledWith(expect.objectContaining({tool:'ops_incident_analysis',status:'ok'}))
  expect(fixture.metrics).not.toHaveBeenCalled()
  expect(fixture.query).not.toHaveBeenCalled()
})

it('只关联发生前的同目标同环境记录，时间窗口下界包含在内', async () => {
  const startsAt = Date.now()-60000
  add('evt',0,{startsAt})
  const row = (id:string, hours:number, connectionId='one', env='test') => {
    const date = new Date(startsAt-hours*3600000).toISOString()
    return {id,env,connectionId,createdAt:date,startedAt:date}
  }
  sources.faults.mockResolvedValue([row('f',168),row('other',1,'two'),row('outside',169)])
  sources.releases.mockResolvedValue([row('r',24),row('other',1,'one','prod'),row('after',-1),row('outside',25)])
  const result = await tool()(request)
  expect(result).toMatchObject({hypotheses:[{basis:expect.stringContaining('记录 f')},{basis:expect.stringContaining('记录 r')}]})
  expect(JSON.stringify(result)).not.toMatch(/other|after|outside/)
})

it('失效、未绑定、越权、版本与额外参数错误均拒绝，分析中撤权也不回传',async () => {
  add('evt',0)
  add('orphan',-1)
  await expect(tool(new Set(['two']))(request)).rejects.toThrow()
  for (const patch of [{ incidentId:'orphan' },{version:2},{connectionId:'two'},{sql:'secret'}]) {
    await expect(tool()({...request,...patch})).rejects.toThrow()
  }
  expect(sources.search).not.toHaveBeenCalled()
  const scope = new Set(['one'])
  sources.releases.mockImplementationOnce(async () => {scope.clear();return []})
  await expect(tool(scope)(request)).rejects.toThrow()
  fixture.connections[0].updatedAt = 'changed'
  await expect(tool()(request)).rejects.toThrow()
})

it('过期、旧记录、采集失败和正常指标不推断当前异常',async () => {
  for (const [id,patch,text] of [
    ['old',{at:Date.now()-1000000},'历史参考'],
    ['legacy',{metrics:undefined},'旧版'],
    ['failed',{status:'failed'},'采集失败'],
    ['normal',{metrics:{memoryPercent:2,diskPercent:3,loadPerCpu:0}},'未达诊断警戒值']
  ] as const) {
    add(id,0,{lastCheck:{...check,...patch}})
    const result = await tool()({...request,incidentId:id})
    expect(result).toMatchObject({hypotheses:[]})
    expect(JSON.stringify(result)).toContain(text)
  }
})

it('仅引用适用章节，不返回原文、冲突、过期及跨连接文档', async () => {
  add('evt',0,{lastCheck:check})
  const hit = (id:string, status='active', connectionIds=['one']) => ({
    document:{id,status,kind:'markdown',connectionIds}, applicability:{status:'match'},
    citations:[{documentId:id,sectionId:'s1',snippet:'secret'}]
  })
  sources.search.mockResolvedValue({sourceStates:[],conflicts:[{documentIds:['conflict']}],
    hits:[hit('good'),hit('conflict'),hit('past','expired'),hit('both','active',['one','two'])]})
  const result = await tool()(request)
  expect(result).toMatchObject({references:['手册 good · 章节 s1']})
  expect(JSON.stringify(result)).not.toContain('secret')
})

it('数据库容量分析在关联来源故障时仍有结果',async () => {
  fixture.connections[0].type='postgres'
  add('evt',0,{lastCheck:{...check,metrics:{connectionPercent:92}}})
  for (const source of Object.values(sources)) source.mockRejectedValue(new Error('secret'))
  const result = await tool()(request)
  expect(result).toMatchObject({hypotheses:[{cause:expect.stringContaining('数据库')}],
    gaps:expect.arrayContaining(['历史故障读取失败。','发布记录读取失败。','知识库检索失败。'])})
  expect(JSON.stringify(result)).not.toContain('secret')
})
