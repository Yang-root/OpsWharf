import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createOpsTools } from './tools'
import { transaction, persist, type StoredIncident } from '../../models/incident.repository'
import { identity } from '../../services/incident.model'
import type { IncidentAnalysis, InvestigationReport } from '../../../shared/incidents'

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
async function analyze(input: Record<string, unknown>, scope: Set<string> | null = null) {
  return await tool(scope)(input) as IncidentAnalysis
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

function fullReport(at: number): InvestigationReport {
  return {
    topology: { id: 'private-topology-id', revision: 'private-revision', name: 'private-topology-name' },
    startedAt: at - 5000, finishedAt: at, stop: 'complete',
    steps: [
      { kind: 'host', connectionId: 'one', at: at - 4000, reason: 'private-reason',
        status: 'signal', summary: '内存使用率 95% · 磁盘使用率 30% · 每核负载 2' },
      { kind: 'systemLog', connectionId: 'one', at: at - 3500, reason: 'private-reason',
        status: 'signal', summary: '最近 2 行，错误关键词 1 行，超时关键词 0 行' },
      { kind: 'docker', connectionId: 'one', at: at - 3000, reason: 'private-reason',
        status: 'missing', summary: '未获得有效数据，请核对连接' },
      { kind: 'containerLog', connectionId: 'one', at: at - 2000, reason: 'private-reason',
        status: 'signal', summary: '最近 200 行，错误关键词 2 行，超时关键词 2 行',
        logAnalysis: {
          start: new Date(at - 600000).toISOString(), middle: new Date(at - 300000).toISOString(),
          end: new Date(at).toISOString(), current: 1, previous: 2, outside: 1, skippedLines: 1, truncated: true,
          context: {
            facts: ['错误模式 · 样本第 4 行 · 本期 1 次 · 上期 2 次'],
            candidates: [{
              cause: '连接容量不足或下游不可达', support: '第 4 行模式在当前窗口出现 1 次',
              counter: '日志只能确认出现错误字样，还需核实请求结果与依赖状态。',
              next: '对照同时间段客户端连接池和数据库活动会话。'
            }],
            gaps: ['缺少比较基线。'], references: ['private-reference']
          }
        } }
    ],
    hypotheses: ['内存使用率达到警戒值，内存压力可能拖慢请求。'],
    gaps: ['取证结论仍需复核。'],
    next: ['核对进程常驻内存、缓存和交换区变化。'],
    hostCheck: {
      steps: [
        { title: '主机资源指标', status: 'ok', summary: 'private-host-step' },
        { title: '系统日志尾部', status: 'error', summary: '执行失败', error: 'private-host-error' },
        { title: '认证日志尾部', status: 'skipped', summary: '缺少可用日志' }
      ],
      findings: [{ severity: 'warning', title: '主机内存使用率偏高' }]
    }
  }
}

it('压缩最近动态取证的主机发现、日志两窗口与候选原因，脱敏只读且不复制自由文本', async () => {
  const at = Date.now()
  add('evt', 0, { startsAt: at - 600000, lastAt: at, lastInvestigation: fullReport(at) })
  const path = join(fixture.dir, 'incidents-v1.sqlite')
  const before = readFileSync(path)
  const result = await analyze(request, new Set(['one']))
  expect(result.facts).toEqual(expect.arrayContaining([
    expect.stringContaining('最近动态取证'),
    expect.stringContaining('检查结束 · 共 4 步，有线索 3 步，缺少数据 1 步'),
    expect.stringContaining('动态取证步骤 · 主机资源 · 有线索 · 内存使用率 95%'),
    expect.stringContaining('主机排查 · 共 3 步 · 正常 1 步 · 需关注 0 步 · 失败 1 步 · 跳过 1 步'),
    '主机排查发现 · 警告 · 主机内存使用率偏高',
    expect.stringContaining('容器日志两窗口分析'),
    expect.stringContaining('最近 5 分钟 1 条 · 此前 5 分钟 2 条 · 窗口外 1 条 · 无法解析 1 行 · 样本已截断'),
    '容器日志 · 错误模式 · 样本第 4 行 · 本期 1 次 · 上期 2 次'
  ]))
  expect(result.hypotheses).toEqual(expect.arrayContaining([
    expect.objectContaining({
      cause: '内存使用率达到警戒值，内存压力可能拖慢请求。',
      basis: expect.stringContaining('动态取证'),
      verify: '核对进程常驻内存、缓存和交换区变化。'
    }),
    expect.objectContaining({
      cause: '连接容量不足或下游不可达',
      basis: '容器日志两窗口分析 · 第 4 行模式在当前窗口出现 1 次',
      verify: expect.stringContaining('日志只能确认出现错误字样，还需核实请求结果与依赖状态。 对照同时间段客户端连接池和数据库活动会话。')
    })
  ]))
  expect(result.gaps).toEqual(expect.arrayContaining([
    expect.stringContaining('1 步缺少数据（容器状态）'),
    '主机排查有 2 步失败或跳过，结论不完整。',
    '容器日志：缺少比较基线。',
    '动态取证：取证结论仍需复核。'
  ]))
  expect(JSON.stringify(result)).not.toContain('private')
  expect(JSON.stringify(audit.mock.calls)).not.toContain('private')
  expect(audit).toHaveBeenCalledWith(expect.objectContaining({ tool: 'ops_incident_analysis', status: 'ok' }))
  expect(readFileSync(path).equals(before)).toBe(true)
  expect(fixture.metrics).not.toHaveBeenCalled()
  expect(fixture.query).not.toHaveBeenCalled()
})

it('过期、早于事件开始或晚于生成时间的取证仅作历史参考，不进入当前候选', async () => {
  const now = Date.now()
  const cases = [
    { id: 'stale', startsAt: now - 3600000, startedAt: now - 1005000, finishedAt: now - 1000000 },
    { id: 'early', startsAt: now + 600000, startedAt: now - 310000, finishedAt: now - 300000 },
    { id: 'future', startsAt: now - 600000, startedAt: now + 30000, finishedAt: now + 60000 }
  ]
  for (const item of cases) {
    add(item.id, 0, { startsAt: item.startsAt, lastAt: now, lastInvestigation: {
      startedAt: item.startedAt, finishedAt: item.finishedAt, stop: 'timeout',
      steps: [{ kind: 'host', connectionId: 'one', at: item.finishedAt, reason: '主机', status: 'signal', summary: '内存使用率 95%' }],
      hypotheses: ['内存使用率达到警戒值，内存压力可能拖慢请求。'], gaps: ['取证缺口。'], next: ['核对内存。']
    } })
    const result = await analyze({ ...request, incidentId: item.id }, new Set(['one']))
    expect(result.facts).toEqual(expect.arrayContaining([expect.stringContaining('最近动态取证')]))
    expect(result.hypotheses).toEqual([])
    expect(result.gaps).toEqual(expect.arrayContaining([
      expect.stringContaining('仅作历史参考'),
      '动态取证未完成（超时停止），存在未检查项。',
      '动态取证：取证缺口。'
    ]))
  }
})

it('取证早于最近观察时提示核对，缺失步骤可区分', async () => {
  const finish = Date.now() - 1000
  add('evt', 0, { startsAt: finish - 600000, lastAt: finish + 5000, lastInvestigation: {
    startedAt: finish - 1000, finishedAt: finish, stop: 'budget',
    steps: [
      { kind: 'host', connectionId: 'one', at: finish - 500, reason: '主机', status: 'signal', summary: '每核负载 3' },
      { kind: 'docker', connectionId: 'one', at: finish - 400, reason: '容器', status: 'missing', summary: '未获得有效数据' }
    ],
    hypotheses: ['负载较高可能增加延迟。'], gaps: [], next: []
  } })
  const result = await analyze(request)
  expect(result.gaps).toEqual(expect.arrayContaining([
    '取证之后仍有更新的事件观察，请核对最新状态。',
    '动态取证未完成（达到步数上限），存在未检查项。',
    expect.stringContaining('1 步缺少数据（容器状态）')
  ]))
  expect(result.hypotheses).toEqual(expect.arrayContaining([expect.objectContaining({
    cause: '负载较高可能增加延迟。', verify: '逐项复核动态取证线索，必要时重新取证确认当前状态。'
  })]))
})

it('旧版取证报告按已有字段兼容，无取证或异常报告保持原输出', async () => {
  const at = Date.now()
  add('legacy', 0, { startsAt: at - 600000, lastAt: at, lastInvestigation: {
    startedAt: at - 5000, finishedAt: at, stop: 'complete',
    steps: [{ kind: 'host', connectionId: 'one', at: at - 4000, reason: '先检查主机资源', status: 'signal',
      summary: '内存使用率 95% · 磁盘使用率 30% · 每核负载 2' }],
    hypotheses: ['内存使用率达到警戒值，内存压力可能拖慢请求。'],
    gaps: ['现有采样暂不能确定原因。'], next: ['核对进程常驻内存。']
  } })
  const legacy = await analyze({ ...request, incidentId: 'legacy' })
  expect(legacy.facts).toEqual(expect.arrayContaining([expect.stringContaining('动态取证步骤 · 主机资源 · 有线索 · 内存使用率 95%')]))
  expect(legacy.hypotheses).toEqual(expect.arrayContaining([expect.objectContaining({
    cause: '内存使用率达到警戒值，内存压力可能拖慢请求。', verify: '核对进程常驻内存。'
  })]))
  expect(legacy.gaps).toEqual(expect.arrayContaining(['动态取证：现有采样暂不能确定原因。']))
  expect(JSON.stringify(legacy)).not.toMatch(/主机排查|容器日志/)
  add('plain', 0, { startsAt: at - 600000, lastAt: at })
  add('broken', 0, { startsAt: at - 600000, lastAt: at, lastInvestigation: { startedAt: 'bad' } as unknown as InvestigationReport })
  for (const id of ['plain', 'broken']) {
    const result = await analyze({ ...request, incidentId: id })
    expect(JSON.stringify(result)).not.toMatch(/动态取证|主机排查|容器日志/)
  }
})

it('仅压缩当前授权范围内连接的取证步骤，报告级聚合不跨范围泄露', async () => {
  const at = Date.now()
  add('evt', 0, { startsAt: at - 600000, lastAt: at, lastInvestigation: {
    startedAt: at - 5000, finishedAt: at, stop: 'complete',
    steps: [
      { kind: 'host', connectionId: 'one', at: at - 4000, reason: '主机', status: 'signal', summary: '内存使用率 95%' },
      { kind: 'capacity', connectionId: 'two', at: at - 3000, reason: '数据库', status: 'signal', summary: '连接使用率 97%' }
    ],
    hypotheses: ['依赖连接容量达到警戒值'], gaps: ['依赖取证缺口'], next: ['依赖核查步骤']
  } })
  const limited = await analyze(request, new Set(['one']))
  expect(limited.facts).toEqual(expect.arrayContaining([expect.stringContaining('内存使用率 95%')]))
  expect(JSON.stringify(limited)).not.toMatch(/连接使用率 97%|依赖连接容量|依赖取证缺口/)
  const full = await analyze(request)
  expect(JSON.stringify(full)).toContain('连接使用率 97%')
  expect(JSON.stringify(full)).toContain('依赖连接容量')
})
