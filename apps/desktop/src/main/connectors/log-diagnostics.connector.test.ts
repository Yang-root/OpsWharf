import {expect,it,vi} from 'vitest'
import {runLogProbe, type LogProbe} from './log-diagnostics.connector'

const query:LogProbe={source:'unit',name:'nginx.service',tail:5}
const result={exitCode:0,signal:null,timedOut:false,truncated:false,cancelled:false,stdout:'{"lines":[]}',stderr:'not-for-model'}

it('仅运行固定模板，参数走 stdin，关键词和任务标识不外发',async()=>{
  const run=vi.fn(async()=>result)
  const signal=new AbortController().signal
  const input={...query,keyword:'local-only',taskId:'internal'}
  expect(await runLogProbe({run},input,signal)).toEqual({lines:[]})
  expect(run).toHaveBeenCalledWith('/usr/bin/python3',['-I','-X','utf8','-c',expect.stringContaining('def probe(')],12000,signal,JSON.stringify(query))
  expect(JSON.stringify(run.mock.calls)).not.toMatch(/local-only|internal/)
})
it.each([
  [{exitCode:127},'Python'],[{exitCode:11},'权限'],[{exitCode:14},'路径'],[{truncated:true},'超限'],
  [{timedOut:true},'超时'],[{cancelled:true},'取消'],[{stdout:'not-for-model'},'格式'],
  [{exitCode:15},'读取失败']
] as const)('失败回执仅返回可控错误 %j',async(patch,reason)=>{
  const p=runLogProbe({run:async()=>({...result,...patch})},query,new AbortController().signal)
  await expect(p).rejects.toThrow(reason)
  await expect(p).rejects.not.toThrow('not-for-model')
})
it('回执返回前取消不交付日志',async()=>{
  const ctrl=new AbortController()
  await expect(runLogProbe({run:async()=>{ctrl.abort();return result}},query,ctrl.signal)).rejects.toThrow()
})
