import { expect, it, vi, beforeEach } from 'vitest'
import { validateTaskScope } from './task-scope'
import { identity } from '../services/incident.model'

const data = vi.hoisted(() => ({
  hosts:['ssh','db','extra'].map(id=>({id,updatedAt:'v1',type:id==='ssh'?'ssh':'mysql',env:'test' as const,host:'hidden',port:22,name:'name'})),
  event:{binding:'',version:1,status:'open',title:'private'},
  route:{id:'r',revision:'one',connectionId:'ssh',databaseId:'db',allowAgent:true,valid:true}
}))
vi.mock('../models/connection.repository',()=>({readConnections:async()=>data.hosts}))
vi.mock('../models/incident.repository',()=>({
  transaction:(fn:Function)=>fn({},{}), findIncident:()=>data.event, IncidentError:Error
}))
vi.mock('../services/incident-topology.service',()=>({
  resolveTopology:async (_:unknown,host:string,id:string,revision:string)=>{
    if(!data.route.allowAgent || revision!==data.route.revision || host!=='ssh' || id!=='r') throw Error('denied')
    return data.route
  }
}))
const incident = {incidentId:'event',version:1,connectionId:'ssh',topologyId:'r',topologyRevision:'one'}
function request(ids=['ssh','db']) {
  return {scopeConnectionIds:ids,taskScope:{targets:ids.map(id=>({id,updatedAt:'v1'})),incident}}
}
beforeEach(()=>{
  data.event.binding=identity(data.hosts[0])
  data.event.version=1
  data.route.allowAgent=true
})
it('空目标默认不授权',async()=>{
  expect((await validateTaskScope({})).scope.size).toBe(0)
})
it('仅向提示注入目标和事件引用',async()=>{
  const result=await validateTaskScope(request())
  expect(result.notice).toContain('topologyRevision')
  expect(result.notice).not.toMatch(/hidden|private/)
})
it('不准混入其他连接，也不准缺少拓扑目标',async()=>{
  for(const ids of [['ssh'],['ssh','db','extra'],['db'],['unknown']])
    await expect(validateTaskScope(request(ids))).rejects.toThrow()
})
it('拒绝过期的连接、事件、拓扑版本和撤权',async()=>{
  const r=request()
  r.taskScope.targets[0].updatedAt='old'
  await expect(validateTaskScope(r)).rejects.toThrow()
  data.event.version++
  await expect(validateTaskScope(request())).rejects.toThrow()
  data.event.version--
  data.route.allowAgent=false
  await expect(validateTaskScope(request())).rejects.toThrow()
  data.route.allowAgent=true
  await expect(validateTaskScope({...r,taskScope:{...request().taskScope,incident:{...incident,topologyRevision:'old'}}})).rejects.toThrow()
})
