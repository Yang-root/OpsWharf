import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { FaultEventDetail } from '../../shared/api'
import { incidentCase, onCaseFault } from './incident-case.service'
import { reviewPostmortem } from './postmortem.service'
import { transaction, findIncident, persist } from '../models/incident.repository'
import { saveFaultEvent } from '../models/fault.repository'
import { listPostmortemDrafts, readPostmortemKnowledge } from '../models/postmortem.repository'
import { writeConnections, type StoredConnection } from '../models/connection.repository'
import { identity, change } from './incident.model'

const mock = vi.hoisted(() => ({dir:''}))
vi.mock('electron', () => ({ app:{getPath:()=>mock.dir} }))

function event(overrides: Partial<FaultEventDetail> = {}): FaultEventDetail {
  return {
    id: 'event-1',
    connectionId: 'conn-a',
    connectionName: '测试机',
    env: 'test',
    source: 'monitor',
    status: 'recovered',
    severity: 'warning',
    title: '容器 api 健康异常',
    targetContainerId: 'abc123def456',
    targetContainerName: 'api-1',
    project: 'shop',
    policyId: 'policy-1',
    createdAt: '2026-12-11T10:00:00.000Z',
    updatedAt: '2026-12-11T10:30:00.000Z',
    conclusion: '',
    evidence: [],
    findings: [],
    timeline: [],
    plan: null,
    verification: {
      windowMs: 60_000,
      intervalMs: 3_000,
      attempts: 0,
      lastProbeAt: null,
      result: null,
      detail: ''
    },
    approvalId: null,
    handover: null,
    autoRecovered: false,
    ...overrides
  }
}
const target: StoredConnection = {id:'conn-a',name:'测试机',type:'ssh',host:'demo',port:22,username:'demo',
  database:'',env:'test',readonly:true,createdAt:'2020-01-01',updatedAt:'2020-01-01'}
const view = { incidentId:'inc', version:1, connectionId:'conn-a', action:'view' as const }
const link = { ...view, action:'link' as const, faultId:'event-1' }
beforeEach(async () => {
  mock.dir = mkdtempSync(join(tmpdir(),'ops073-'))
  await writeConnections([target])
  const time = Date.parse(event().createdAt)
  transaction(db => persist(db, {
    id:'inc',version:0,key:'k',origin:'',binding:identity(target),source:'local',startsAt:time,lastAt:time,
    fingerprint:'r',env:'test',instance:'',title:'test',severity:'warning',status:'open',observation:'threshold',
    owner:'',resource:'',connectionId:'',timeline:[],evidence:[]
  }))
})
afterEach(() => rmSync(mock.dir,{recursive:true,force:true}))

it('候选按连接、环境和时间过滤，拒绝版本冲突与错误关联',async () => {
  for (const value of [event(),event({id:'prod',env:'prod'}),event({id:'other',connectionId:'c2'}),
    event({id:'late',createdAt:'2026-12-12T10:00:01Z'})]) await saveFaultEvent(value)
  expect((await incidentCase(view)).candidates.map(c => c.id)).toEqual(['event-1'])
  for (const faultId of ['prod','other','late','missing']) await expect(incidentCase({...link,faultId})).rejects.toThrow()
  await expect(incidentCase({...link,version:2})).rejects.toThrow()
  await writeConnections([{...target,host:'different'}])
  await expect(incidentCase(link)).rejects.toThrow()
})

it('终态立即生成，未执行验证不能标为通过，人工批准后重复回调保留审核',async () => {
  await saveFaultEvent(event({verification:{...event().verification,result:'recovered'}}))
  const state = await incidentCase(link)
  expect(state).toMatchObject({version:2,verified:false,terminal:true,draft:{status:'draft'}})
  const [draft] = await listPostmortemDrafts()
  expect(draft.facts.some(f => f.id === 'verification-passed')).toBe(false)
  expect(await readPostmortemKnowledge()).toHaveLength(0)
  await reviewPostmortem({draftId:draft.id,decision:'approved',reviewer:'reviewer',applicableConditions:['测试环境']})
  await onCaseFault(event())
  expect((await incidentCase({...view,version:2})).draft).toEqual({id:draft.id,status:'approved'})
  expect(await listPostmortemDrafts()).toHaveLength(1)
  expect(await readPostmortemKnowledge()).toHaveLength(1)
  expect(transaction(db => findIncident(db,'inc').status)).toBe('open')
})

it('进行中不建草稿，终态多次并发只保存一份，保留验证次数和既有草稿',async () => {
  await saveFaultEvent(event({status:'verifying'}))
  expect((await incidentCase(link)).draft).toBeNull()
  const done = event({verification:{...event().verification,result:'recovered',attempts:3}})
  await saveFaultEvent(done)
  await Promise.all([onCaseFault(done),onCaseFault(done),onCaseFault(done)])
  const state = await incidentCase({...view,version:2})
  expect(state).toMatchObject({verified:true,attempts:3,draft:{status:'draft'}})
  const rows = await listPostmortemDrafts()
  expect(rows).toHaveLength(1)
  await incidentCase({...view,version:2,action:'retry'})
  expect(await listPostmortemDrafts()).toEqual(rows)
})

it.each(['unlink','unbind'] as const)('解除关联或换绑后终态不生成 %s',async action => {
  await saveFaultEvent(event({status:'open'}))
  await incidentCase(link)
  if (action === 'unlink') await incidentCase({...view,version:2,action})
  else transaction((db,s) => change(db,s,findIncident(db,'inc'),{id:'inc',version:2,action,value:''},[target]))
  await saveFaultEvent(event())
  await onCaseFault(event())
  expect(await listPostmortemDrafts()).toHaveLength(0)
  expect(transaction(db => findIncident(db,'inc').linkedFaultId)).toBeUndefined()
})

it('缺少应用名的旧发布记录可复盘，排除同连接的其他环境', async () => {
  const legacy = {id:'legacy',applicationId:'app',deployId:'demo',connectionId:'conn-a',env:'test',
    startedAt:event().createdAt,status:'succeeded'}
  writeFileSync(join(mock.dir,'releases.json'),JSON.stringify([legacy,{...legacy,id:'foreign',env:'prod'}]))
  await saveFaultEvent(event())
  expect((await incidentCase(link)).draft?.status).toBe('draft')
  const [draft] = await listPostmortemDrafts()
  expect(JSON.stringify(draft)).toContain('应用名缺失')
  expect(JSON.stringify(draft)).not.toMatch(/foreign|undefined/)
})

it('损坏文件不被覆盖，修复后可重试，失败处置不报恢复',async () => {
  await saveFaultEvent(event({status:'failed'}))
  const path = join(mock.dir,'postmortems.json')
  writeFileSync(path,'broken')
  expect((await incidentCase(link)).draft).toBeNull()
  expect(readFileSync(path,'utf8')).toBe('broken')
  writeFileSync(path,'[]')
  const state = await incidentCase({...view,version:2,action:'retry'})
  expect(state).toMatchObject({verified:false,draft:{status:'draft'}})
})
