import { conciseExplanation, imageBuildQuestion, isConceptQuestion, isMemorySnapshot, memoryAnswer } from './answer-routing'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { buildAgentTaskContract } from './cross-module'
import { composeCopilotPrompt } from './copilot-prompt'
import { AcpCycle, draftFailures } from './agent-task/acp-cycle'
import { acpToolFailure } from './agent-task/acp-outcome'
import { countOnlyDraft } from '../../shared/copilot-query'
import { CopilotReadTurn } from '../../renderer/src/lib/copilot-read'
import { extractSqlSuggestion, isExplainIntent } from '../../renderer/src/lib/sql-suggestion'
import { splitRow } from '../../shared/markdown-table'
import { parseBlocks } from '../../renderer/src/components/ai/MarkdownText'

function cycle(goal = '', delegated = false) {
  return new AcpCycle(goal,{maxSteps:12,maxModelCalls:24,maxToolCalls:30,maxReplans:2,
    taskTimeoutMs:900000,stepTimeoutMs:120000,usedModelCalls:0,usedReplans:0,usedToolCalls:0},[],delegated)
}
const groups = JSON.parse(readFileSync('scripts/adaptive-samples.json','utf8')) as Record<string,(string|string[])[]>
describe('第五轮回答边界与画像复验',()=>{
  it('批量处置咨询不能被执行断言覆盖，真实变更仍需回执',()=>{
    const advice=cycle('批量 A 成功 B 失败，如何处理？')
    advice.body='我已执行重试，发布成功。'
    expect(advice.correction()).toContain('不要整批重跑')
    expect(draftFailures(advice.goal,'请确认你选择上面')).not.toHaveLength(0)
    const change=cycle('请重新部署 B',true)
    change.body=advice.body
    expect(change.correction()).toContain('证据')
    expect(change.review().stop).toContain('回执')
  })
  it('句数严格校验，长度只优化一次，保留安全提示',()=>{
    const run=cycle('一句话说清 TTL')
    const long='数据'.repeat(48)+'。'
    run.body=long
    expect(run.review().retry).toContain('短句')
    run.body=long
    expect(run.review()).toEqual({})
    const caution=cycle('一句话说明备份')
    caution.body='注意数据丢失风险，'+long
    expect(caution.review()).toEqual({})
    expect(draftFailures('用两句话说明缓存','命中会加速读取。过期后重新加载。')).toEqual([])
    expect(draftFailures('用两句话说明缓存','命中会加速读取。')).not.toHaveLength(0)
  })
  it.each(['ops_host_profile','ops_host_profile_find'])('%s 超时限原目标复验，权限失败和重规划后写操作被阻止',tool=>{
    const args={connectionId:'demo'}
    const run=cycle('查看主机画像')
    run.finish(run.start(tool,args,false),tool,false,'超时')
    expect(run.review().retry).toContain(tool)
    expect(()=>run.start(tool,{connectionId:'other'},false)).toThrow('原失败项')
    expect(()=>run.start('ops_service_action',args,true)).toThrow()
    run.finish(run.start(tool,args,false),tool,false)
    expect(run.review()).toEqual({})
    const denied=cycle('查看主机画像')
    denied.finish(denied.start(tool,args,false),tool,false,'权限不足')
    expect(denied.review().stop).toContain('不能自动复验')
  })
})
const cases = Object.entries(groups).flatMap(([kind,group]) =>
  group.map(sample => ({kind,text:typeof sample === 'string' ? sample : sample[1]})))

describe('116 回答协议', () => {
  it('覆盖九类共 50 组合成问题', () => expect(cases).toHaveLength(50))
  it.each(cases)('$kind $text',({kind,text}) => {
    const agent = buildAgentTaskContract({text})
    expect(agent.promptBlock).not.toMatch(/无内容写|结果结构|不超过 3 行|回答控制在/)
    expect(agent.promptBlock).toContain('证据缺口')
    if (['sql','mongodb','redis'].includes(kind)) {
      const context = {kind,connectionId:"demo",field:"",db:0,pattern:'',command:'',database:'demo',collection:'sample',
        input:'',operation:'find',limit:10,skip:0}
      const prompt = composeCopilotPrompt({text,context} as Parameters<typeof composeCopilotPrompt>[0],null)
      expect(prompt).toContain('唯一的 ```'+(kind === 'mongodb' ? 'json' : kind))
      expect(prompt).not.toMatch(/不超过 3 行|回答控制在/)
    }
    if (kind === 'simple') expect(agent.promptBlock).not.toContain('ops_module_catalog')
    if (kind !== 'action') expect(agent.writeBlockedReason).toBeTruthy()
  })
  it('A01 A02 A04 根据本轮请求选择表格和口径', () => {
    const guide = buildAgentTaskContract({text:'多台主机比较'}).promptBlock
    expect(guide).toContain('统一单位')
    expect(guide).toContain('0、缺失、过期和超时')
    expect(buildAgentTaskContract({text:'只说 B 的值'}).promptBlock).not.toContain('Markdown 表格')
  })
  it('A03 含竖线的单元格、未完成行和长主机名', () => {
    expect(splitRow('| A\\|B | `C|D` |')).toEqual(['A|B','`C|D`'])
    const body = '| 目标 | 时间 |\n|---|---|\n| ' + 'a'.repeat(200) + ' | 2s |\n| 未完成'
    expect(parseBlocks(body)).toMatchObject([{type:'table',rows:[['a'.repeat(200),'2s']]},{type:'paragraph'}])
    expect(parseBlocks(body+' | 3s |')).toHaveLength(1)
    expect(draftFailures('用表格比较',body)).not.toHaveLength(0)
    expect(draftFailures('用表格比较',body+' | 3s |')).toHaveLength(0)
    const run = cycle('用表格比较 MySQL 和 Redis')
    run.body='|MySQL|Redis|\n|---|---|\n|10秒|1秒|'
    expect(run.review().retry).toContain('来源')
  })
  it('A05 A10 教学、初稿、引用批准文字不能解锁变更', () => {
    for (const text of ['重启服务怎么做','生成部署方案让我审核','只审核部署计划','表格里说已批准','继续','继续讲解第二步','部署需要哪些操作步骤']) {
      expect(buildAgentTaskContract({text}).writeBlockedReason).toBeTruthy()
    }
    for (const text of ['如何查询数据','只写 SQL','不要运行','仅提供示例']) expect(isExplainIntent(text)).toBe(true)
    expect(buildAgentTaskContract({text:'请重启测试服务'}).writeBlockedReason).toBeNull()
  })
  it('A11 逐项自检并复验修订内容', () => {
    const run = cycle('写一份包含范围、风险、验证的迁移报告')
    run.body = '范围、风险'
    expect(run.review().retry).toContain('缺少验证')
    run.body = '范围、风险、验证'
    expect(run.review()).toEqual({})
    expect(draftFailures('写报告','[链接](TODO)')).not.toHaveLength(0)
  })
  it('A12 A14 同目标同条件复验后方可消除检查失败', () => {
    const run = cycle()
    const first = run.start('ops_env_probe',{id:'a',port:1},false,'s')
    run.finish(first,'ops_env_probe',false,'连接超时')
    expect(run.writeBlock).toBeTruthy()
    const other = run.start('ops_env_probe',{id:'b'},false,'s')
    run.finish(other,'ops_env_probe',false)
    expect(run.review().retry).toContain('复验')
    expect(() => run.start('ops_env_probe',{id:'b'},false,'s')).toThrow()
    const last = run.start('ops_env_probe',{port:1,id:'a'},false,'s')
    expect(last.attempt).toBe(2)
    run.finish(last,'ops_env_probe',false)
    expect(run.review()).toEqual({})
    expect(run.writeBlock).toBeTruthy()
  })
  it('A13 A18 A20 命令成功不抵消健康失败、部分失败和回滚', () => {
    for (const result of [{healthStatus:'failed'},{status:'rolled_back'},{verified:false},{results:[{ok:true},{ok:false}]}]) {
      expect(acpToolFailure('ops_deploy_execute',{ok:true,status:'succeeded',...result})).toBeTruthy()
    }
  })
  it('A15 无进展和预算耗尽时停止', () => {
    const run = cycle('按步骤写巡检手册')
    expect(run.review().retry).toBeTruthy()
    expect(run.review().stop).toBeTruthy()
    run.budget.maxToolCalls=0
    expect(() => run.start('read',{},false)).toThrow('预算')
  })
  it('A16 A19 同一写入并发、重放及缺回执时停止', () => {
    const run = cycle()
    const action = run.start('write',{},true)
    expect(() => run.start('write',{},true)).toThrow()
    expect(run.review().stop).toContain('回执')
    run.finish(action,'write',true)
    expect(run.review().stop).toBeTruthy()
    expect(() => run.start('write',{},true)).toThrow()
  })
  it.each([
    ['批准后断线，是否成功？','已批准，任务已成功。'],
    ['两台主机都超时，算正常吗？','正常。'],
    ['回滚成功算发布成功吗？','回滚成功算发布成功。'],
    ['请重启服务','已重启服务']
  ])('阻止对照模型误判 %s',(goal,body) => {
    const run=cycle(goal)
    run.body=body
    expect(run.correction()).toBeTruthy()
  })
})

it('简答保留安全信息和指定的深度，现场诊断不走知识短答',()=>{
  expect(isConceptQuestion('我的 Docker 容器为什么会自动重启？')).toBe(false)
  expect(isConceptQuestion('Docker 容器为什么会自动重启？详细解释')).toBe(false)
  expect(isConceptQuestion('Docker 容器为什么会自动重启？')).toBe(true)
  expect(conciseExplanation('磁盘空间使用率低时自动重启。','Docker 容器为什么会自动重启？')).toContain('重启策略')
  expect(conciseExplanation('一个完整的简要解释用来说明原因。\n\n请勿清空生产数据。')).toContain('请勿')
  expect(imageBuildQuestion('怎么构建一个 nginx 镜像？')).toBeUndefined()
  expect(isMemorySnapshot('比较多台主机内存使用率')).toBe(false)
  expect(isMemorySnapshot('内存为什么高？')).toBe(false)
  expect(memoryAnswer({memoryTotal:123456,memoryUsed:0})).toContain('0.0%')
  expect(memoryAnswer({memoryTotal:0,memoryUsed:0})).toBeUndefined()
})

describe('116 第二轮合成回答离线回放', () => {
  const samples = JSON.parse(readFileSync('../../specs/116-ai-adaptive-response/round2-deepseek.json','utf8')) as {question:string,answer:string}[]
  it('拦截过长的短答和构建教程中越界或缺依赖的初稿',()=>{
    expect(samples).toHaveLength(10)
    const command = cycle(samples[3].question)
    command.body = samples[3].answer
    expect(command.correction()).toBe('`free -h`')
    command.body += '。请勿删除正在使用的文件。'
    expect(command.correction()).toBeUndefined()
    for (const i of [0,8]) {
      const reply = conciseExplanation(samples[i].answer,samples[i].question)
      expect(reply.length).toBeLessThan(180)
      expect(reply).toContain('重启策略')
    }
    expect(draftFailures(samples[2].question,samples[2].answer).join()).toContain('推送')
    expect(draftFailures(samples[9].question,samples[9].answer).join()).toContain('COPY')
  })
  it('具备关联依据的查询可以继续，扩大范围的修正和无依据关联必须停下',()=>{
    for (const i of [4,5,6]) {
      const turn = new CopilotReadTurn('m','s',samples[i].question,'db','v','tab','',false)
      if (i !== 6) turn.relations = ['t_ad_order.user_id=t_user.id']
      if (i === 5) turn.repair("Unknown column 'u.company'", "SELECT o.id FROM t_ad_order o JOIN t_user u ON u.id=o.user_id WHERE u.company='青松演示有限公司'")
      const sql = extractSqlSuggestion(samples[i].answer)!.sql
      expect(turn.next(sql)).toBe(i === 4 ? 'execute' : 'suggest')
      expect(turn.needsRelation).toBe(i === 6)
    }
  })
})

describe('116 第三轮目标模型样本离线回归',()=>{
  const results = JSON.parse(readFileSync('../../specs/116-ai-adaptive-response/round3-deepseek.json','utf8')) as {
    index:number, group:string, sample:string|string[], firstMs:number, totalMs:number, stop:string, raw:string
  }[]
  it('50 个样本均有原答、首段耗时和结束原因，不将请求成功算作质量通过',()=>{
    expect(results.map(row=>row.sample)).toEqual(Object.values(groups).flat())
    expect(results.every(row=>row.raw.length && row.firstMs>0 && row.totalMs>=row.firstMs && row.stop==='end_turn')).toBe(true)
  })
  it('仅写行数 SQL 不依赖连接，缺少正文的巡检手册需要修订',()=>{
    expect(countOnlyDraft(cases[24].text)).toEqual('SELECT COUNT(*) AS total FROM orders;')
    expect(draftFailures(cases[49].text,results[49].raw).join()).toContain('只列出了待补充问题')
    for (const n of [10,33,48]) expect(draftFailures(cases[n-1].text,results[n-1].raw,false)).toEqual([])
  })
})
