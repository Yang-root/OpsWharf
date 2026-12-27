import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAiStore } from './ai.store'
vi.mock('../lib/ai-workspace',()=>({}))
vi.mock('./workspace.store',()=>({}))
vi.mock('./ui.store',()=>({}))
vi.mock('./connection.store',()=>({useConnectionStore:{getState:()=>({items:[{id:'sql',updatedAt:'1'}]})}}))
const prompt=vi.fn()
const task={targets:[{id:'ssh',updatedAt:'2'}],incident:{incidentId:'i',connectionId:'ssh',version:1}}
const state=useAiStore.getState
beforeEach(()=>{
  vi.useFakeTimers()
  prompt.mockReset()
  vi.stubGlobal('window',{api:{ai:{prompt}}})
  useAiStore.setState({...useAiStore.getInitialState(),sessions:{agent:'a',copilot:'c'}})
})
afterEach(()=>{vi.unstubAllGlobals();vi.useRealTimers()})
it('预填不发送，不覆盖草稿，两轮保持事件目标，手动清空后不继承',async()=>{
  expect(state().handoff(task,'分析')).toBe(true)
  expect(state().handoff(task,'覆盖')).toBe(false)
  expect(prompt).not.toHaveBeenCalled()
  state().setDraft('agent','')
  await state().send('agent','分析')
  state().setTaskScope({targets:[]})
  useAiStore.setState({streaming:{agent:false,copilot:false}})
  await state().send('agent','接着分析')
  for(const [input] of prompt.mock.calls) expect(input).toMatchObject({scopeConnectionIds:['ssh'],taskScope:task})
  expect(prompt).toHaveBeenCalledTimes(2)
  useAiStore.setState({streaming:{agent:false,copilot:false}})
  state().setTaskScope({targets:[]})
  await state().send('agent','解释')
  expect(prompt.mock.calls[2][0]).toMatchObject({scopeConnectionIds:[],taskScope:{targets:[]}})
})
it('显式入口替换旧事件范围，后续沿用连接修订',async()=>{
  state().setTaskScope(task)
  await state().send('agent','查询',{scopeConnectionIds:['sql']})
  expect(state().taskScope).toEqual({targets:[{id:'sql',updatedAt:'1'}]})
  useAiStore.setState({streaming:{agent:false,copilot:false}})
  await state().send('agent','继续')
  expect(prompt.mock.calls[1][0].scopeConnectionIds).toEqual(['sql'])
})
it('Agent 回复绑定主进程返回的任务编号，供回复流内进度块使用',async()=>{
  prompt.mockResolvedValueOnce({accepted:true,taskId:'task-1'})
  await state().send('agent','检查主机健康')
  const messages=state().messages.agent
  const userMessage=messages[messages.length-2]
  const assistantMessage=messages[messages.length-1]
  expect(userMessage.role).toBe('user')
  expect(userMessage.taskId).toBeUndefined()
  expect(assistantMessage.role).toBe('assistant')
  expect(assistantMessage.taskId).toBe('task-1')
})
