import {afterEach,expect,it,vi} from 'vitest'
import {useAgentTaskStore} from './agent-task.store'
import type {AgentTaskEvent} from '@shared/api'

const taskId='long-task'
const event=(seq:number):AgentTaskEvent=>({
  id:String(seq),taskId,seq,createdAt:seq,type:'background',payload:{at:seq}
})
afterEach(()=>{
  vi.unstubAllGlobals()
  useAgentTaskStore.setState({views:{}})
})
it('137 分页恢复超过 500 条事件，丢失终态推送时重新挂载补齐',async()=>{
  let count=740
  const events=vi.fn(async({afterSeq,limit}:{afterSeq:number;limit:number})=>
    Array.from({length:Math.min(limit,count-afterSeq)},(_,i)=>event(i+afterSeq+1)))
  vi.stubGlobal('window',{api:{agentTask:{onEvent:vi.fn(),events,
    get:async()=>({task:{status:count===1000?'succeeded':'running'},plan:null})}}})
  const store=useAgentTaskStore.getState
  await store().ensure(taskId)
  expect(store().views[taskId].events).toHaveLength(740)
  count=1000
  await store().ensure(taskId,{catchUp:true})
  expect(events.mock.calls.map(([input])=>input.afterSeq)).toEqual([0,500,740])
  expect(store().views[taskId].detail?.task.status).toBe('succeeded')
  expect(store().views[taskId].events.at(-1)?.seq).toBe(1000)
})
it('137 加载过程中收到高序号事件，按序补齐、去重并刷新状态',async()=>{
  const store=useAgentTaskStore.getState
  const get=vi.fn().mockResolvedValueOnce({task:{status:'running'}}).mockResolvedValue({task:{status:'failed'}})
  vi.stubGlobal('window',{api:{agentTask:{onEvent:vi.fn(),get,
    events:vi.fn().mockResolvedValueOnce([event(1)]).mockResolvedValue([event(1),event(2),event(3)])}}})
  const loading=store().ensure(taskId)
  store().handleEvent({taskId,event:event(3)})
  await loading
  expect(store().views[taskId].events.map(e=>e.seq)).toEqual([1,2,3])
  expect(store().views[taskId].detail?.task.status).toBe('failed')
})
