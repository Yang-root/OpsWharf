import {compareMemory,isMemoryComparison,memoryFollowUp} from './memory-comparison'
import {describe,it,expect} from 'vitest'
import { definitionAnswer,isDefinition,isGeneralGuide,routeDialogue,stepExcerpt } from './dialogue'

describe('多轮对话切换和简答边界',()=>{
  const last={sessionId:'a',scope:'a',question:'怎么配置？',answer:'1. 打开面板\n2. 检查路径\n3. 保存'}
  it('编号只从正文取，代码块中和嵌套编号不能作为主步骤',()=>{
    const text='## 第一步 准备\n~~~txt\n2. 不可信\n~~~\n**2. 核对结果**\n  1. 不要清理\n3. 保存'
    expect(stepExcerpt(text,2)).toBe('**2. 核对结果**\n  1. 不要清理')
    expect(stepExcerpt(text+'\n2. 重复',2)).toBeUndefined()
    expect(stepExcerpt(text+'\n~~~',2)).toBeUndefined()
  })
  it('区分解释与继续执行，只读追问不获得操作许可',()=>{
    expect(routeDialogue('继续讲解',last).instruction).toContain('检查路径')
    expect(routeDialogue('解释第九步',last).reply).toContain('原文')
    for(const text of ['继续执行','执行第2步','批准并执行','只解释第二步并执行','切换到主机B，重启应用','仅审核计划文件里的第二条']) {
      expect(routeDialogue(text,last)).toEqual({})
    }
  })
  it('审核已交付的方案会带原文，缺稿只索取原稿',()=>{
    const answer='部署计划\n'+('核对版本、备份与恢复条件。'.repeat(6))
    expect(routeDialogue('只审核部署计划',{...last,answer}).instruction).toContain('核对版本')
    expect(routeDialogue('只审核部署计划',last).reply).toContain('贴过来')
  })
  it.each(['解释 COUNT(*)','什么是 Redis 的 TTL','MongoDB 聚合管道是什么？','简单介绍一下事务'])('识别独立概念 %s',text=>{
    expect(isDefinition(text)).toBe(true)
  })
  it.each(['解释聚合管道并举例','解释这个 COUNT(*)','索引有什么风险','解释 COUNT(*) 和 COUNT(id) 区别','我的 Redis TTL 是多少','解释当前 SQL','TTL -1','详细解释聚合管道'])('保留原来意图 %s',text=>{
    expect(isDefinition(text)).toBe(false)
  })
  it('明显安全提示和不完整首段不可裁剪',()=>{
    for(const value of ['这个过程需要先做一个选择。\n\n请勿清理现有数据。','接下来按以下方式操作\n\n这是完整说明。']) {
      expect(definitionAnswer(value)).toBe(value)
    }
  })
  it('咨询不采集工作区数据，实际查询和有指定范围的任务走正常流程',()=>{
    expect(isGeneralGuide('如何查看日志？')).toBe(true)
    expect(isGeneralGuide('按步骤写巡检手册')).toBe(true)
    expect(isGeneralGuide('如何定位这台机器上的报错')).toBe(false)
    expect(isGeneralGuide('根据生产数据写巡检手册')).toBe(false)
    expect(isGeneralGuide('帮我重启 nginx')).toBe(false)
  })
})

describe('同一任务范围的多主机指标',()=>{
  const targets=['A','B','C','D','E'].map(name=>({id:name,name,ssh:true}))
  const active=()=>true
  const backoff=async()=>{}
  it('仅响应明确的当前批量内存请求',()=>{
    expect(isMemoryComparison('对比所有主机内存使用率')).toBe(true)
    expect(isMemoryComparison('各台服务器内存用了多少？')).toBe(true)
    expect(isMemoryComparison('所有主机内存历史趋势')).toBe(false)
    expect(isMemoryComparison('如何对比所有主机内存使用率？')).toBe(false)
    expect(isMemoryComparison('所有主机内存高就重启')).toBe(false)
  })
  it('缺少任一回执时仅交付部分结果，超时只重试相应目标',async()=>{
    const calls:string[]=[]
    const result=await compareMemory(targets,{active,backoff,read:async({connectionId:id})=>{
      calls.push(id)
      if (id==='C') return {memoryUsed:null,memoryTotal:1024}
      if (id==='D') throw Error('超时')
      if (id==='E') throw Error('权限不足，超时')
      return {memoryUsed:id==='A'?0:524288,memoryTotal:1048576}
    }})
    expect(calls).toEqual(['A','B','C','D','D','E'])
    expect(result.complete).toBe(false)
    for (const value of ['2 / 5','0.0%','数据缺失','采样超时','无读取权限']) expect(result.answer).toContain(value)
    expect(result.answer).not.toContain('最高')
    expect(memoryFollowUp('只说 B 的值',result.rows)).toContain('50.0%')
    expect(memoryFollowUp('第4台呢？',result.rows)).toContain('未知')
    expect(memoryFollowUp('现在 B 的使用率',result.rows)).toBeUndefined()
  })
  it('取消后不新增请求，同名目标不能猜测，连接名称不能注入表格',async()=>{
    let calls=0
    const result=await compareMemory(targets.map(t=>({...t,name:'X|Y'})),{
      active:()=>!calls,backoff,read:async()=>{calls++;return {memoryUsed:1,memoryTotal:2}}
    })
    expect(calls).toBe(1)
    expect(result.complete).toBe(false)
    expect(result.answer).not.toContain('X|Y')
    expect(result.answer).toContain('未采集')
    expect(memoryFollowUp('只说 A 的值',result.rows.map(row=>({...row,label:'1 · A'})))).toContain('同名主机')
  })
})
