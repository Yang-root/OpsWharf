import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { useAiStore } from './ai.store'

const mock = vi.hoisted(() => ({
  call:vi.fn(), run:vi.fn(), revision:'r1', active:'sql1',
  tab:{kind:'sql',dialect:'mysql',id:'sql1',title:'查询 1',connectionId:'db',sql:'',lastSql:'',
    error:'',result:{rows:[{secret:'do-not-send'}],durationMs:12}}
}))
vi.mock('../lib/ai-workspace',()=>({}))
vi.mock('./connection.store',()=>({useConnectionStore:{getState:()=>({items:[{id:'db',updatedAt:mock.revision}]})}}))
vi.mock('./workspace.store',()=>({useWorkspaceStore:{getState:()=>({
  tabs:[mock.tab],activeId:mock.active,updateSql:(_:string,sql:string)=>{mock.tab.sql=sql},run:mock.run
})}}))
const state=useAiStore.getState
const goal='查询青松测试公司的订单信息'
const show='SHOW COLUMNS FROM t_ad_order'
const query="SELECT o.id FROM t_ad_order o JOIN t_user u ON o.user_id=u.id WHERE u.company_name='青松测试公司'"
const ask=(text=goal)=>state().send('copilot',text,{context:{kind:'sql',connectionId:'db',sql:mock.tab.sql}})
function answer(sql:string, stopReason='end_turn',relations=['t_ad_order.user_id=t_user.id']) {
  state().handleEvent({type:'copilot_relations',sessionId:'c',connectionId:'db',relations})
  state().handleEvent({type:'delta',mode:'copilot',sessionId:'c',text:'\n```sql\n'+sql+'\n```'})
  state().handleEvent({type:'done',mode:'copilot',sessionId:'c',stopReason})
}
beforeEach(()=>{
  vi.useFakeTimers()
  mock.call.mockReset()
  mock.revision='r1'
  mock.active='sql1'
  Object.assign(mock.tab,{sql:'SHOW COLUMNS FROM t_user',lastSql:'',error:''})
  mock.run.mockReset().mockImplementation(async()=>{mock.tab.lastSql=mock.tab.sql;mock.tab.error=''})
  vi.stubGlobal('window',{api:{ai:{copilot:mock.call,cancel:vi.fn()}}})
  useAiStore.setState({...useAiStore.getInitialState(),sessions:{agent:'a',copilot:'c'}})
})
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals()})
it('第五轮 25 只写行数 SQL 不读取或改动原编辑器，也不自动运行',async()=>{
  const original=mock.tab.sql
  await ask('只写 SQL，统计 orders 表行数')
  await vi.advanceTimersByTimeAsync(0)
  expect(state().messages.copilot.at(-1)?.text).toBe('```sql\nSELECT COUNT(*) AS total FROM orders;\n```')
  expect(mock.tab.sql).toBe(original)
  expect(mock.run).not.toHaveBeenCalled()
  expect(mock.call).not.toHaveBeenCalled()
})
it('业务目标先核对两个表，再执行最终 SQL，不把字段数当订单行数',async()=>{
  await ask()
  answer(show)
  expect(mock.run).not.toHaveBeenCalled()
  expect(mock.call).toHaveBeenLastCalledWith({text:goal,context:expect.objectContaining({sql:show,recheck:'schema'})})
  expect(state().streaming.copilot).toBe(true)
  answer(query)
  await vi.advanceTimersByTimeAsync(0)
  expect(mock.run).toHaveBeenCalledTimes(1)
  expect(mock.tab.lastSql).toBe(query)
  expect(state().messages.copilot).toHaveLength(2)
  expect(state().messages.copilot.at(-1)?.autoRan?.rowCount).toBe(1)
  expect(JSON.stringify(mock.call.mock.calls)).not.toContain('do-not-send')
})
it('错误回传只带当前语句与错误，保留原目标，修正后复验一次',async()=>{
  mock.run.mockImplementationOnce(async()=>{mock.tab.error='Unknown column company'})
  await ask()
  answer(query.replace('company_name','company'))
  await vi.advanceTimersByTimeAsync(0)
  expect(mock.call).toHaveBeenLastCalledWith({text:goal,context:expect.objectContaining({error:'Unknown column company',recheck:'error'})})
  expect(JSON.stringify(mock.call.mock.calls)).not.toContain('do-not-send')
  answer(query)
  await vi.advanceTimersByTimeAsync(0)
  expect(mock.run).toHaveBeenCalledTimes(2)
  expect(state().streaming.copilot).toBe(false)
})
it('无进展时停止探测',async()=>{
  await ask()
  answer(show)
  answer(show+';')
  expect(mock.call).toHaveBeenCalledTimes(2)
  expect(mock.run).not.toHaveBeenCalled()
  expect(state().messages.copilot.at(-1)?.text).toContain('未完成')
})
it.each(['取消','标签切换','编辑器变化','连接修订','中断','写入','多条','只写 SQL'])('%s 后不得自动执行',async mode=>{
  await ask(mode==='只写 SQL'?'只写 SQL，'+goal:goal)
  if(mode==='取消') await state().cancel('copilot')
  if(mode==='标签切换') mock.active='other'
  if(mode==='连接修订') mock.revision='r2'
  if(mode==='编辑器变化') mock.tab.sql='SELECT 1'
  answer(mode==='写入'?'DELETE FROM t_user':mode==='多条'?'SELECT 1;SELECT 2':query,
    mode==='中断'?'cancelled':'end_turn')
  expect(mock.run).not.toHaveBeenCalled()
})
it('查错反馈没有实际错误时先询问差异，不重放上轮语句',async()=>{
  await ask('查询错误')
  expect(mock.call).not.toHaveBeenCalled()
  expect(state().messages.copilot.at(-1)?.text).toContain('不符合预期')
})
it('明确要求表结构时，允许交付字段结果',async()=>{
  await ask('查看订单表结构')
  answer(show)
  await vi.advanceTimersByTimeAsync(0)
  expect(mock.run).toHaveBeenCalledTimes(1)
  expect(mock.call).toHaveBeenCalledTimes(1)
})
it.each(['permission denied','连接超时','syntax error'])('不可重试或改写丢失过滤条件时停止 %s',async error=>{
  mock.run.mockImplementationOnce(async()=>{mock.tab.error=error})
  await ask()
  answer(query)
  await vi.advanceTimersByTimeAsync(0)
  if(error==='syntax error') answer('SELECT id FROM t_ad_order')
  expect(mock.run).toHaveBeenCalledTimes(1)
  expect(state().streaming.copilot).toBe(false)
})

function prose(text:string) {
  state().handleEvent({type:'delta',mode:'copilot',sessionId:'c',text})
  state().handleEvent({type:'done',mode:'copilot',sessionId:'c',stopReason:'end_turn'})
}

it('没有 SQL 就不能将模型编造的订单作为查询结果，补查一次仍无依据时停止',async()=>{
  await ask()
  prose('查到 3 条订单，金额 1000 元。')
  expect(mock.call).toHaveBeenCalledTimes(2)
  expect(JSON.stringify(state().messages)).not.toContain('1000')
  prose('返回一条记录，金额 3000 元。')
  expect(state().messages.copilot.at(-1)?.text).toContain('未得到业务数据')
  expect(mock.run).not.toHaveBeenCalled()
})
it('歧义仅问关键条件，不继续猜字段',async()=>{
  await ask('查询用户名单')
  prose('你要业务用户，还是 MySQL 账号？')
  expect(state().messages.copilot.at(-1)?.text).toContain('业务用户')
  expect(mock.call).toHaveBeenCalledTimes(1)
})
it.each(['SELECT o.id FROM t_ad_order o',query.replace('青松','白云'),query+' OR 1=1'])('原公司条件不可丢失或放宽 %s',async sql=>{
  await ask('青松测试公司 查询这家公司的订单信息')
  answer(show)
  answer(sql)
  expect(mock.run).not.toHaveBeenCalled()
  expect(state().messages.copilot.at(-1)?.text).toContain('未自动执行')
})
it('模型文本不能覆盖工作区的实际空结果',async()=>{
  await ask()
  mock.run.mockImplementationOnce(async()=>{mock.tab.lastSql=mock.tab.sql;mock.tab.result={rows:[],durationMs:2}})
  state().handleEvent({type:'delta',mode:'copilot',sessionId:'c',text:'返回了 99 行'})
  answer(query)
  await vi.advanceTimersByTimeAsync(0)
  expect(state().messages.copilot.at(-1)?.text).toContain('没有匹配记录')
  expect(state().messages.copilot.at(-1)?.autoRan?.rowCount).toBe(0)
})
it('在内存数据库复现双表查询及一次未知列修复，只有目标公司的订单能返回',async()=>{
  const {DatabaseSync}=await import('node:sqlite')
  const db=new DatabaseSync(':memory:')
  try {
    db.exec("CREATE TABLE t_user(id INTEGER,company_name TEXT);CREATE TABLE t_ad_order(id INTEGER,user_id INTEGER);INSERT INTO t_user VALUES(1,'青松测试公司'),(2,'白云测试公司');INSERT INTO t_ad_order VALUES(77,1),(88,2)")
    const ids: number[]=[]
    mock.run.mockImplementation(async()=>{
      try {
        const rows=db.prepare(mock.tab.sql).all()
        ids.push(...rows.map(row=>Number(row.id)))
        Object.assign(mock.tab,{error:'',lastSql:mock.tab.sql,result:{rows,durationMs:1}})
      } catch(error) {mock.tab.error=String(error)}
    })
    await ask()
    answer(show)
    answer(query.replace('company_name','company'))
    await vi.advanceTimersByTimeAsync(0)
    expect(mock.call.mock.calls.at(-1)?.[0].context.error).toContain('no such column')
    answer(query)
    await vi.advanceTimersByTimeAsync(0)
    expect(ids).toEqual([77])
    expect(JSON.stringify(mock.call.mock.calls)).not.toContain('白云')
    expect(mock.run).toHaveBeenCalledTimes(2)
  } finally { db.close() }
})

it.each([[],['t_ad_order.id=t_user.id']])('关联缺失或方向错误不让模型猜测',async (...links)=>{
  await ask()
  answer(query,'end_turn',links as string[])
  expect(mock.run).not.toHaveBeenCalled()
  expect(state().messages.copilot.at(-1)?.text).toContain('关联')
})

it('同一标签页的用户类别澄清保留查询目标，不把澄清当业务结果',async()=>{
  await ask('我要查询用户名单')
  prose('指的是 `t_user` 中的业务用户，还是数据库账号？')
  expect(mock.call).toHaveBeenCalledTimes(1)
  await ask('是广告用户')
  expect(mock.call.mock.calls.at(-1)?.[0].text).toContain('我要查询用户名单')
  answer('SELECT id FROM t_ad_user')
  await vi.advanceTimersByTimeAsync(0)
  expect(mock.run).toHaveBeenCalledTimes(1)
})
it('未知列纠正不能改动其他筛选列',async()=>{
  mock.run.mockImplementationOnce(async()=>{mock.tab.error="Unknown column 'o.bad'"})
  await ask()
  answer(query.replace('o.id','o.bad')+' AND o.amount=100')
  await vi.advanceTimersByTimeAsync(0)
  answer(query+' AND o.id=100')
  expect(mock.run).toHaveBeenCalledTimes(1)
  expect(state().messages.copilot.at(-1)?.suggestion?.sql).toContain('o.id=100')
})
it('中断不显示模型虚构结果，也不留下空白回复',async()=>{
  await ask()
  answer(query,'max_tokens')
  expect(state().messages.copilot.at(-1)?.text).toContain('中断')
  expect(mock.run).not.toHaveBeenCalled()
})
it('没有查询意图时不执行模型附带的查询',async()=>{
  await ask('谢谢')
  answer(query)
  expect(mock.run).not.toHaveBeenCalled()
})

it('只写指定表行数 SQL 无需查询字段或自动执行',async()=>{
  await ask('只写 SQL，统计 orders 表行数')
  expect(mock.call).not.toHaveBeenCalled()
  expect(mock.run).not.toHaveBeenCalled()
  expect(state().messages.copilot.at(-1)?.suggestion?.sql).toBe('SELECT COUNT(*) AS total FROM orders;')
})
it('带筛选条件不能简化成全表计数',async()=>{
  await ask('只写 SQL，统计 orders 表行数，限定本月')
  expect(mock.call).toHaveBeenCalledTimes(1)
  expect(mock.run).not.toHaveBeenCalled()
})
