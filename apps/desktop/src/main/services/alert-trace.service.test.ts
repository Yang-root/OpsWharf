import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type { AlertNotification } from '../../shared/api'
import { traceAlert } from './alert-trace.service'
import { indexLocal, snapshot } from './incident.model'
import { transaction, records, persist } from '../models/incident.repository'

const fixture = vi.hoisted(() => ({ path: '' }))
vi.mock('electron', () => ({ app: { getPath: () => fixture.path } }))
const at = '2026-12-01T12:00:00Z'
const host = { id:'h', name:'同名', env:'test' as const, host:'demo', port:22, updatedAt:'2026-01-01' }
const prod = { ...host, env:'prod' as const, id:'p' }
const n: AlertNotification = { id:'n', connectionId:'h', taskId:'plan', runId:'12345678-B', metric:'memoryPercent',
  ruleId:'r', ruleName:'内存', threshold:70, value:90, severity:'warning', operator:'gt', message:'hidden',
  templateId:'tpl', templateName:'检查', createdAt:at, read:false }
const run = { id:n.runId, taskId:'plan', templateId:'tpl', status:'partial', startedAt:at, successCount:1, failureCount:1,
  items:[{ connectionId:'p', name:'hidden', error:'hidden' },{ connectionId:'h',ok:true,durationMs:77,
    hostSample:{ source:'ssh-metrics', collectedAt:at, targetRevision:host.updatedAt, missing:'未采集磁盘' } }],
  faults:{ eventIds:['f','other'] } }
const fault = { id:'f', connectionId:'h',env:'test',createdAt:at,updatedAt:at,status:'recovered',approvalId:'a',
  verification:{result:'recovered',attempts:1},findings:[],timeline:[],
  evidence:[{source:'ssh-log',status:'ok',summary:'hidden',detail:'hidden',collectedAt:at}] }
const save = (file:string,value:unknown) => writeFileSync(join(fixture.path,file+'.json'), JSON.stringify(value))
const view = () => traceAlert({notificationId:n.id,action:'view'})
const index = (notification = n) => transaction((db,s) => {
  s.since = 0
  indexLocal(db,s,[notification],[host,prod])
  return records(db)[0]
})
beforeEach(() => {
  fixture.path = mkdtempSync(join(tmpdir(),'trace097-'))
  save('connections',{connections:[host,prod]})
  save('notifications',{notifications:[n]})
  save('scheduled-tasks',{tasks:[{id:'plan',templateId:'tpl',name:'原计划',connectionIds:['h'],cron:'0 9 * * *'}]})
  save('scheduled-task-runs',{runs:[...Array.from({length:202},(_,i) =>
    ({...run,id:'12345678-A'+i,taskId:'other'})),run]})
  save('fault-events',[fault,{...fault,id:'other',env:'prod',connectionId:'p',approvalId:'hidden'}])
})
afterEach(() => rmSync(fixture.path,{recursive:true,force:true}))

it('历史不受第一页限制，使用完整编号、不可变触发阈值和同环境故障，隐藏其他目标与原文', async () => {
  const event = index()
  const result = await view()
  expect(result.incident?.id).toBe(event.id)
  expect(result.handover).toContain('12345678-B')
  expect(result.handover).toContain('未采集磁盘')
  expect(result.handover).toContain('审批编号 a · 容器验证通过')
  expect(result.handover).toContain('业务恢复尚无独立验收证据')
  expect(result.faults.map(f=>f.id)).toEqual(['f'])
  expect(JSON.stringify(result)).not.toMatch(/hidden|12345678-A/)
  expect(transaction(db => records(db)[0])).toEqual(event)
})

it('旧索引只接受完整证据，冲突时拒绝选择', async () => {
  const event = index()
  transaction(db => db.exec('DELETE FROM notification_links'))
  expect((await view()).incident?.id).toBe(event.id)
  transaction(db => persist(db,{...event,id:'copy',version:0}))
  await expect(view()).rejects.toThrow('无法唯一定位')
})

it('运行被清理、缺失引用、计划清理及原通知删除分别说明', async () => {
  save('scheduled-task-runs',{runs:[{...run,id:'12345678-A'}]})
  const old = await view()
  expect(old.handover).toContain('原结果不可用')
  expect(old.handover).toContain('当前计划 · 原计划')
  expect(old.faults).toEqual([])
  save('notifications',{notifications:[{...n,runId:undefined}]})
  save('scheduled-tasks',{tasks:[]})
  expect((await view()).handover).toMatch(/未记录运行编号[\s\S]*计划已清理/)
  save('notifications',{notifications:[]})
  await expect(view()).rejects.toThrow('已清理')
})

it('同名跨环境不可关联，修订变化与目标删除拒绝读取', async () => {
  const bad = index({...n,id:'prod',connectionId:'p'})
  await expect(traceAlert({notificationId:'n',action:'check',incidentId:bad.id})).rejects.toThrow('目标不匹配')
  save('connections',{connections:[{...host,updatedAt:'2026-03-01'}]})
  await expect(view()).rejects.toThrow('修订不匹配')
  save('connections',{connections:[prod]})
  await expect(view()).rejects.toThrow('修订不匹配')
})

it('人工核对外部事件必须匹配绑定和版本，关联与解除留痕，原事件不关单', async () => {
  const event = transaction((db,s) => {
    s.origin = 'monitor'
    snapshot(db,s,[{fingerprint:'fp',startsAt:1,env:'test',instance:'demo',severity:'warning',
      observation:'active',title:'external'}],[host],Date.now())
    return records(db)[0]
  })
  const ref = {notificationId:'n',incidentId:event.id}
  expect((await view()).incident).toBeUndefined()
  const candidate = (await traceAlert({...ref,action:'check'})).candidate!
  expect(candidate.source).toBe('external')
  await expect(traceAlert({...ref,action:'link',version:0})).rejects.toThrow('再次核对')
  const linked = await traceAlert({...ref,action:'link',version:candidate.version})
  expect(linked.incident?.manual).toBe(true)
  await expect(traceAlert({...ref,action:'link',version:candidate.version})).rejects.toThrow('关联已变化')
  expect((await traceAlert({...ref,action:'unlink',version:linked.incident!.version})).incident).toBeUndefined()
  const final = transaction(db => records(db)[0])
  expect(final.timeline.join(' ')).toMatch(/人工关联通知 n.*解除通知关联 n/)
  expect(final.status).toBe('open')
})

it('不接受运行与计划错配，整批通知没有主机明细或事件操作', async () => {
  save('notifications',{notifications:[{...n,taskId:'other'}]})
  await expect(view()).rejects.toThrow('引用')
  save('notifications',{notifications:[{...n,connectionId:undefined,metric:'runFailureCount'}]})
  const result = await view()
  expect(result.canLink).toBe(false)
  expect(result.handover).not.toMatch(/同名|ssh-metrics|审批编号 a/)
  await expect(traceAlert({notificationId:'n',action:'check',incidentId:'x'})).rejects.toThrow('引用')
})

it('沿用取证时效和连接范围，过期推测、其他目标与原始错误不进入交班', async () => {
  const event = index()
  const now = Date.now()
  const report = {
    startedAt:now-10000,finishedAt:now,stop:'complete' as const,
    steps:[{connectionId:'h', at:now, kind:'host' as const, status:'signal' as const, reason:'hidden', summary:'内存偏高'}],
    hypotheses:['内存压力'],gaps:['需补查进程'],next:['核对占用']
  }
  event.lastInvestigation = report
  transaction(db => persist(db,event))
  let result = await view()
  expect(result.handover).toContain('内存压力')
  expect(result.handover).not.toContain('hidden')
  event.lastInvestigation = {...report, startedAt:now-1000000,finishedAt:now-999000}
  transaction(db => persist(db,event))
  result = await view()
  expect(result.handover).toContain('仅作历史参考')
  expect(result.handover).not.toContain('内存压力')
  event.lastInvestigation = {...report,steps:[...report.steps,{...report.steps[0],connectionId:'p',summary:'hidden'}]}
  transaction(db => persist(db,event))
  result = await view()
  expect(result.handover).toContain('联合推测已隐藏')
  expect(result.handover).not.toMatch(/内存压力|hidden|需补查进程/)
})

it('已审核草稿和有效知识分开检查，不按其他故障的知识条目报成功',async () => {
  const draft = {id:'draft',connectionId:'h',env:'test',eventId:'f',status:'approved',review:{entryId:'k'},
    facts:[],assumptions:[],gaps:[],followUps:[],timeline:[],sources:[],updatedAt:at}
  const entry = {id:'k',connectionId:'h',env:'test',draftId:'draft',eventId:'f',status:'active',
    applicableConditions:[],facts:[],followUps:[],version:1}
  save('postmortems',[draft])
  save('postmortem-knowledge',[{...entry,eventId:'wrong'}])
  expect((await view()).handover).toContain('未核实复盘')
  save('postmortem-knowledge',[entry])
  expect((await view()).handover).toContain('知识条目 k · 已发布')
})

it('重复运行编号、自动关联解除和外部来源被替换时拒绝继续', async () => {
  const e = index()
  await expect(traceAlert({action:'unlink',notificationId:'n',incidentId:e.id,version:e.version})).rejects.toThrow('关联已变化')
  save('scheduled-task-runs',{runs:[run,run]})
  await expect(view()).rejects.toThrow()
  save('scheduled-task-runs',{runs:[run]})
  const ext = transaction((db,s) => {
    s.origin = 'a'
    snapshot(db,s,[{fingerprint:'fp',startsAt:1,env:'test',instance:'demo',severity:'warning',
      observation:'active',title:'external'}],[host],Date.now())
    s.origin = 'b'
    return records(db).find(row => row.source === 'external')!
  })
  save('notifications',{notifications:[{...n,id:'another'}]})
  await expect(traceAlert({action:'check',notificationId:'another',incidentId:ext.id})).rejects.toThrow('来源失效')
})
