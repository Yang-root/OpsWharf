import { describe, expect, it, vi } from 'vitest'
import { createOpsTools } from './mcp/tools'
import { createToolContext } from './mcp/tools/context'
import { DENIABLE_WRITE_TOOLS, normalizePolicy } from './governance.model'
import { summarizeGovernance } from './governance-overview'
import { buildAuditCsv, formatAuditLine, selectAuditEntries, type AiAuditEntry } from './audit-format'
import { AgentToolGate, AdmissionWindow } from '../services/operation-limits'
import { claimDeployment, withDeploymentLock } from '../services/deployment-lock'
import { capabilities } from './mcp/modules/gateway'

vi.mock('electron',()=>new Proxy({app:{getPath:()=>process.env.TEMP??'.'}},{get:(t,k)=>Reflect.get(t,k)??{}}))

describe('统一权限清单',()=>{
  it('所有写工具在解析参数前可禁止，拒绝只记一条审计，关联发起时任务',async()=>{
    const audit=vi.fn(), requestApproval=vi.fn(async()=>true)
    const tools=createOpsTools({audit,requestApproval,scope:()=>null,taskId:()=>'task-114',
      getPolicy:()=>normalizePolicy({deniedWriteTools:DENIABLE_WRITE_TOOLS})})
    const writes=tools.filter(t=>t.write)
    expect(writes).toHaveLength(35)
    for(const tool of writes) await expect(tool.handler({})).rejects.toThrow(/禁用/)
    expect(audit).toHaveBeenCalledTimes(writes.length)
    for(const [entry] of audit.mock.calls) expect(entry).toMatchObject({approval:'denied',status:'error',taskId:'task-114'})
    expect(requestApproval).not.toHaveBeenCalled()
  })
  it('审批返回后策略加严，旧许可不能提交',async()=>{
    const audit=vi.fn(),submit=vi.fn()
    const denied:string[]=[]
    const ctx=createToolContext({audit,scope:()=>null,requestApproval:async()=>true,
      getPolicy:()=>normalizePolicy({deniedWriteTools:denied})})
    const write=ctx.guardedWrite('ops_mysql_write',async(_,mark)=>{
      denied.push('ops_mysql_write')
      mark('allowed')
      submit()
    })
    await expect(write({})).rejects.toThrow('禁用')
    expect(submit).not.toHaveBeenCalled()
    expect(audit.mock.calls[0][0]).toMatchObject({approval:'denied'})
  })
  it('目录中每个模块操作只有一条读或审批路径',()=>{
    expect(new Set(capabilities.map(c=>c.action)).size).toBe(capabilities.length)
    for(const c of capabilities) expect(!!c.prepare).not.toBe(!!c.read)
    expect(new Set(capabilities.map(c=>c.page)).size).toBe(20)
    expect(capabilities).toHaveLength(98)
    expect(capabilities.filter(c=>c.prepare)).toHaveLength(62)
  })
})

describe('负载限制',()=>{
  it('滑动窗口到时恢复，拒绝不延长窗口',()=>{
    let now=0
    const gate=new AdmissionWindow(2,1000,()=>now)
    expect(gate.take()).toBe(true)
    now=500
    expect(gate.take()).toBe(true)
    expect(gate.take()).toBe(false)
    now=1000
    expect(gate.take()).toBe(true)
    expect(gate.take()).toBe(false)
  })
  it('写互斥、读取并发与次数上限独立生效',()=>{
    const gate=new AgentToolGate()
    const release=gate.enter(true)
    expect(gate.enter(true)).toMatch(/限流/)
    const reads=Array.from({length:6},()=>gate.enter(false))
    expect(gate.enter(false)).toMatch(/限流/)
    for(const end of [release,...reads]) {
      if(typeof end!=='function') throw Error(end)
      end()
    }
    for(let i=7;i<90;i++) {
      const close=gate.enter(true)
      if(typeof close!=='function') throw Error(close)
      close()
    }
    expect(gate.enter(false)).toMatch(/90/)
  })
  it('跨目标并发上限、锁内补偿及失败释放',async()=>{
    const locks=['a','b','c','d'].map(id=>claimDeployment(id))
    try {
      claimDeployment('a',locks[0].token).release()
      expect(()=>claimDeployment('a')).toThrow(/正在/)
      expect(()=>claimDeployment('e')).toThrow(/限流/)
    } finally {locks.forEach(v=>v.release())}
    await expect(withDeploymentLock('a',async()=>{throw Error('失败')})).rejects.toThrow()
    claimDeployment('a').release()
    for(let i=6;i<120;i++) claimDeployment('a').release()
    expect(()=>claimDeployment('a')).toThrow(/120/)
  })
})

describe('审计和告警',()=>{
  const now=Date.now()
  const row:AiAuditEntry={at:new Date(now).toISOString(),tool:'ops_lb_apply',source:'agent',
    status:'error',durationMs:42,taskId:'task-a',sessionId:'session-a'}
  it('审计落盘和历史导出均清除密码、私钥、令牌，并中和表格公式',()=>{
    const secret='canary-encrypted-value'
    const raw={...row,connectionId:' =1+1',error:'Authorization: Bearer '+secret,
      args:JSON.stringify({nested:{passphrase:secret+' spaces',privateKey:secret,token:secret},runId:'ref'})}
    const csv=buildAuditCsv([raw])
    const line=formatAuditLine(raw)
    expect(csv).not.toContain(secret)
    expect(line).not.toContain(secret)
    expect(csv).toContain("' =1+1")
    expect(csv).toContain('task-a')
    expect(JSON.parse(JSON.parse(line).args).runId).toBe('ref')
    expect(selectAuditEntries([row,{...row,taskId:'task-b'}],{taskId:'task-a'})).toEqual([row])
    expect(()=>selectAuditEntries([row],{sessionId:' '})).toThrow()
  })
  it('按窗口、样本量和来源计算阈值，不把无数据当作健康',()=>{
    const list:AiAuditEntry[]=Array.from({length:10},(_,i)=>({...row,status:i<3?'error':'ok',
      args:i===0?'{"status":"manual_takeover"}':'{}',durationMs:i===1?60000:1,error:i<3?'限流，超出上限':undefined}))
    const data=summarizeGovernance([...list,{...row,source:'user'},{...row,at:new Date(0).toISOString()}],
      [undefined,new Date(now-90*86400000).toISOString(),row.at],true,now)
    expect(data).toMatchObject({partial:true,calls:10,failures:3,throttled:3,manual:1,overdue:1,unknownAge:1,p95Ms:60000})
    expect(data.alerts).toHaveLength(5)
    expect(summarizeGovernance([],[],false,now)).toMatchObject({calls:0,p95Ms:null,alerts:[]})
  })
})
