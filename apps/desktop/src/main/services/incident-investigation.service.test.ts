import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ProbeKind } from '../../shared/incidents'
import { findIncident, persist, summaries, transaction } from '../models/incident.repository'
import { writeConnections, type StoredConnection } from '../models/connection.repository'
import { identity, change } from './incident.model'
import { diagnoseIncident } from './incident-check.service'
import { investigateIncident } from './incident-investigation.service'
import { investigate, type Sample } from './investigation.model'

const f = vi.hoisted(() => ({ dir:'', probe:vi.fn(), close:vi.fn() }))
vi.mock('electron', () => ({ app: { getPath: () => f.dir } }))
vi.mock('./investigation-probes', () => ({
  probe:f.probe,
  createProbeSession: () => ({ read: f.probe, close: f.close })
}))
vi.mock('./diagnosis.service', () => ({ collectIncidentSignals:vi.fn() }))

const host: StoredConnection = { id:'ssh', name:'主机', type:'ssh', host:'example.invalid', port:22, username:'mock',
  database:'', env:'test', readonly:true, createdAt:'2020-01-01', updatedAt:'2020-01-01' }
const db: StoredConnection = { ...host, id:'db', type:'postgres' }
const redis: StoredConnection = { ...host, id:'redis', type:'redis' }
const request = { incidentId:'a', connectionId:'ssh', version:1 }
const all = () => null
const current = () => transaction(sql => findIncident(sql,'a'))
const healthy = { memoryPercent:20, diskPercent:30, loadPerCpu:0.1 }
const run = (patch = {}) => investigateIncident({ ...request, ...patch },all)
const samples: Record<ProbeKind, Sample> = {
  host:{ values: healthy },
  docker:{ values:{ total:3, unhealthy:1 }, containerId:'private-container' },
  systemLog:{ values:{ lines:20, errors:1, timeouts:0 } },
  containerLog:{ values:{ lines:30, errors:0, timeouts:2 } },
  capacity:{ values:{ connectionPercent:20 } },
  activity:{ values:{ longQueries:2 } },
  locks:{ values:{ lockWaits:1 } },
  redisClients:{ values:{ clients:12, blocked:2 } },
  redisMemory:{ values:{ usedBytes:95, maxBytes:100 } }
}
function seed(target: StoredConnection) {
  transaction(sql => persist(sql, {
    id:'a', version:0, key:'key', origin:'', binding:identity(target), source:'local', startsAt:1, lastAt:2,
    fingerprint:'r', env:'test', instance:'', title:'private-title', severity:'warning', status:'open',
    observation:'threshold', owner:'', resource:'', connectionId:'', timeline:[], evidence:[]
  }))
}
beforeEach(async () => {
  f.dir = mkdtempSync(join(tmpdir(),'ops074-'))
  f.probe.mockReset().mockImplementation(async (kind:ProbeKind) => samples[kind])
  f.close.mockReset()
  await writeConnections([host,db,redis])
  seed(host)
})
afterEach(() => {
  vi.useRealTimers()
  rmSync(f.dir,{recursive:true,force:true})
})

it('普通资源采样未见压力即停止，不误报已恢复，和普通诊断共享冷却', async () => {
  const report = await run()
  expect(report.steps.map(s => s.kind)).toEqual(['host'])
  expect(report.hypotheses).toEqual([])
  expect(report.gaps.join()).toContain('暂不能确定')
  expect(current().lastInvestigation).toEqual(report)
  expect(transaction(sql => summaries(sql)[0].lastInvestigation)).toBeUndefined()
  expect(current().lastCheck).toBeUndefined()
  await expect(diagnoseIncident({...request,version:current().version},all)).rejects.toThrow('冷却')
  transaction((sql,s) => {
    const item = findIncident(sql,'a')
    change(sql,s,item,{id:'a',action:'unbind',version:item.version,value:''},[host])
  })
  expect(current().lastInvestigation).toBeUndefined()
})

it('资源压力触发系统日志，异常容器触发日志，超时线索转向指定数据库并在第七步停止', async () => {
  f.probe.mockResolvedValueOnce({ values:{...healthy, memoryPercent:90} })
  const report = await run({databaseId:'db',redisId:'redis'})
  expect(report.steps.map(s => s.kind)).toEqual(['host','systemLog','docker','containerLog','capacity','activity','locks'])
  expect(report.stop).toBe('budget')
  expect(report.hypotheses.join()).toContain('事务阻塞')
  expect(f.probe.mock.calls[3]).toEqual(['containerLog','ssh','private-container'])
  expect(JSON.stringify(report)).not.toContain('private')
  expect(report.gaps.join()).toContain('Redis')
})

it('数据库连接未达警戒值时按症状追查活动查询和锁，未指定依赖不越界', async () => {
  seed(db)
  const target = { connectionId:'db', symptom:'slow' }
  await expect(run({...target,redisId:'redis'})).rejects.toThrow()
  const report = await run(target)
  expect(report.steps.map(s => s.kind)).toEqual(['capacity','activity','locks'])
  expect(report.steps.every(s => s.connectionId === 'db')).toBe(true)
  expect(report.steps[1].summary).toContain('当前账户可见')
})

it('数据库容量压力触发长查询检查，无长查询或服务症状时不追加锁检查', async () => {
  seed(db)
  f.probe.mockResolvedValueOnce({ values:{connectionPercent:80} }).mockResolvedValueOnce({values:{longQueries:0}})
  const report = await run({connectionId:'db'})
  expect(report.steps.map(s => s.kind)).toEqual(['capacity','activity'])
  expect(report.hypotheses).toHaveLength(1)
})

it('缓存阻塞触发内存检查，未配置上限不能判断余量', async () => {
  f.probe.mockResolvedValueOnce(samples.host).mockResolvedValueOnce(samples.redisClients)
    .mockResolvedValueOnce({values:{usedBytes:100,maxBytes:0}})
  const report = await run({redisId:'redis'})
  expect(report.steps.map(s => s.kind)).toEqual(['host','redisClients','redisMemory'])
  expect(report.gaps.join()).toContain('上限')
  expect(report.hypotheses).toHaveLength(1)
})

it('采样不完整触发补查，日志出错只报告缺口', async () => {
  f.probe.mockResolvedValueOnce({ values:{memoryPercent:20, loadPerCpu:NaN} })
    .mockRejectedValueOnce(new Error('private path'))
  const report = await run()
  expect(report.steps[1]).toMatchObject({kind:'systemLog',status:'missing'})
  expect(report.gaps.join()).toContain('磁盘')
  expect(JSON.stringify(report)).not.toContain('private')
})

it('跨环境、错误依赖类型、旧版本和额外命令都在占位前拒绝', async () => {
  await writeConnections([host, {...db,env:'prod'}, redis])
  for (const bad of [{databaseId:'db'},{databaseId:'redis'},{redisId:'ssh'},{version:2},{command:'extra'}])
    await expect(run(bad)).rejects.toThrow()
  expect(current().version).toBe(1)
  expect(f.probe).not.toHaveBeenCalled()
})

it('采集期间依赖身份变化，丢弃数据并停止后续读取', async () => {
  f.probe.mockImplementationOnce(async () => {
    await writeConnections([host, {...db,host:'changed.invalid'}])
    return samples.host
  })
  await expect(run({databaseId:'db'})).rejects.toThrow('依赖不可用')
  expect(f.probe).toHaveBeenCalledTimes(1)
  expect(current().lastInvestigation).toBeUndefined()
})

it('采集期间事件编辑，旧报告不得覆盖新版本', async () => {
  f.probe.mockImplementationOnce(async () => {
    transaction(sql => persist(sql,{...findIncident(sql,'a'),owner:'新负责人'}))
    return samples.host
  })
  await expect(run()).rejects.toThrow('变更')
  expect(current().owner).toBe('新负责人')
  expect(current().lastInvestigation).toBeUndefined()
})

it('30 秒共用总预算，迟到的结果不改变已返回报告', async () => {
  vi.useFakeTimers()
  let finish!: (sample:Sample) => void
  const read = vi.fn().mockImplementationOnce(async () => {
    await new Promise(resolve => setTimeout(resolve,25000))
    return samples.host
  }).mockImplementationOnce(() => new Promise<Sample>(resolve => { finish = resolve }))
  const task = investigate(request,true,'ServiceUnavailable',async () => {},read)
  await vi.advanceTimersByTimeAsync(30000)
  const report = await task
  expect(report.stop).toBe('timeout')
  finish(samples.docker)
  await vi.runAllTimersAsync()
  expect(report.steps.map(s => s.status)).toEqual(['ok','missing'])
  expect(read).toHaveBeenCalledTimes(2)
})
