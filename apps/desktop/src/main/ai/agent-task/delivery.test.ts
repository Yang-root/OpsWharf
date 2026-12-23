import { describe, expect, it } from 'vitest'
import { AcpCycle, draftFailures } from './acp-cycle'
import { acpToolFailure, unchangedTarget } from './acp-outcome'
import { configFailure,fileReceipt } from './delivery'

function make(goal='核查两台主机') {
  return new AcpCycle(goal,{maxSteps:10,maxModelCalls:12,maxToolCalls:12,maxReplans:2,
    taskTimeoutMs:10000,stepTimeoutMs:1000,usedModelCalls:0,usedReplans:0,usedToolCalls:0},
    {targets:[{id:'one'},{id:'two'}]})
}

describe('116 交付与复验',()=>{
  it('A11 验证标题、占位地址和引用可达性的表述',()=>{
    expect(draftFailures('写报告','[风险](#风险)')).not.toHaveLength(0)
    expect(draftFailures('写报告','# 风险\n[风险](#风险)')).toEqual([])
    expect(draftFailures('写报告','[资料](https://example.com)')).not.toHaveLength(0)
    expect(draftFailures('写报告','链接已验证 [资料](https://docs.docker.com/)')).not.toHaveLength(0)
  })
  it('A12 配置静态检查与修正',()=>{
    const cycle=make('生成 JSON 配置')
    cycle.body='\x60\x60\x60json\n{"broken":}\n\x60\x60\x60'
    expect(cycle.review().retry).toContain('JSON')
    cycle.body='\x60\x60\x60json\n{"valid":true}\n\x60\x60\x60'
    expect(cycle.review()).toEqual({})
    expect(configFailure('yaml','key: [missing')).toContain('YAML')
    expect(configFailure('yaml','x: true\nx: false')).toBeTruthy()
    expect(configFailure('yaml','key: [ok]')).toBeUndefined()
  })
  it('A12 只能修改失败预检的原文件内容，版本独立留痕',()=>{
    const cycle=make(),tool='ops_file_diff'
    const input={connectionId:'one',path:'/home/demo/test.json',content:'{'}
    const first=cycle.start(tool,input,false,'s')
    cycle.finish(first,tool,false,'配置预检失败，JSON 配置语法未通过预检')
    expect(cycle.writeBlock).toBeTruthy()
    expect(cycle.review().retry).toContain('修订原路径')
    expect(()=>cycle.start(tool,{...input,path:'/other.json'},false,'s')).toThrow()
    const next=cycle.start(tool,{...input,content:'{}'},false,'s')
    expect(next.draftHash).not.toBe(first.draftHash)
    expect(next.attempt).toBe(2)
    cycle.finish(next,tool,false)
    expect(cycle.review()).toEqual({})
    expect(cycle.writeBlock).toBeTruthy()
  })
  it('A13 核验部署健康结果，不凭命令状态推断服务恢复',()=>{
    for(const healthStatus of [undefined,'unknown','skipped','failed']){
      expect(acpToolFailure('ops_deploy_execute',{status:'succeeded',healthStatus})).toBeTruthy()
    }
    expect(acpToolFailure('ops_deploy_verify',{})).toBeTruthy()
  })
  it('文件交付物必须有回读摘要，不能把模型文本当作凭证',()=>{
    const tool='ops_file_apply', receipt={status:'succeeded',verified:true}
    expect(acpToolFailure(tool,receipt)).toBeTruthy()
    const after='a'.repeat(64)
    const complete={...receipt,result:{verified:true,after}}
    expect(fileReceipt(tool,complete)).toBe('sha256:'+after)
    expect(acpToolFailure(tool,complete)).toBeUndefined()
  })
  it('A18 保留目标一，仅安排目标二复验，重复超时后提示接管',()=>{
    const cycle=make(),tool='ops_ssh_metrics'
    const a=cycle.start(tool,{connectionId:'one'},false)
    const b=cycle.start(tool,{connectionId:'two'},false)
    cycle.finish(a,tool,false)
    expect(cycle.writeBlock).toBeTruthy()
    expect(cycle.review().stop).toContain('未返回')
    cycle.finish(b,tool,false,'超时')
    expect(cycle.review().retry).toContain('第 2 个目标')
    expect(()=>cycle.start(tool,{connectionId:'one'},false)).toThrow()
    cycle.finish(cycle.start(tool,{connectionId:'two'},false),tool,false,'超时')
    expect(cycle.review().stop).toContain('已通过 1 项')
  })
})

it('A16 无变更回执仅适用于已满足的启停目标，不能假称执行',()=>{
  const receipt={status:'unchanged',verified:true,ok:true,evidenceRef:'service:test',action:'start',state:'active'}
  expect(unchangedTarget('ops_service_action',receipt)).toBe(true)
  expect(unchangedTarget('ops_service_action',{...receipt,action:'restart'})).toBe(false)
  expect(unchangedTarget('ops_deploy_execute',receipt)).toBe(false)
  const cycle=make()
  cycle.finishUnchanged(cycle.start('ops_service_action',{},true),'ops_service_action')
  cycle.body='已启动服务'
  expect(cycle.correction()).toContain('没有执行')
})
it('A18 批次按实际条目区分成功、失败与尚未执行',()=>{
  const issue=acpToolFailure('ops_release_batch',{status:'running',items:[
    {status:'succeeded'},{status:'failed'},{status:'pending',message:'remote text'}
  ]})
  expect(issue).toContain('已成功第 1 项')
  expect(issue).toContain('未通过第 2 项')
  expect(issue).toContain('待核对第 3 项')
  expect(issue).not.toContain('remote text')
})
it('A11 不得用文件名代替已交付的文件证据',()=>{
  const cycle=make('生成文件到目标主机')
  cycle.body='已写入 demo.json。'
  expect(cycle.correction()).toContain('无法确认')
  expect(cycle.review().stop).toContain('回读')
})
