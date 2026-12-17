import { expect, it } from 'vitest'
import { incidentAgentOptions } from './incident-agent-options'

const item = {id:'event',version:2,connectionId:'host',env:'test',sourceCurrent:true,status:'open' as const,
  title:'private-title',evidence:['private-evidence']}
const host = {id:'host',name:'SSH',env:'test' as const,type:'ssh' as const,updatedAt:'a',username:'private-user'}
const db = {...host,id:'db',type:'postgres' as const,updatedAt:'b'}
const cache = {...host,id:'cache',type:'redis' as const,updatedAt:'c'}
const route = {id:'route',revision:'rev',name:'订单',connectionId:'host',project:'private-project',
  databaseId:'db',redisId:'cache',valid:true,issue:'',allowAgent:true}

it('默认仅当前连接，显式选择拓扑才带入完整目标和版本，不复制告警或连接配置', () => {
  const choices = incidentAgentOptions(item,[host,db,cache],[route])
  expect(choices[0].scope).toEqual({targets:[{id:'host',updatedAt:'a'}],
    incident:{incidentId:'event',version:2,connectionId:'host'}})
  expect(choices[1].scope).toEqual({targets:[{id:'host',updatedAt:'a'},{id:'db',updatedAt:'b'},{id:'cache',updatedAt:'c'}],
    incident:{incidentId:'event',version:2,connectionId:'host',topologyId:'route',topologyRevision:'rev'}})
  expect(JSON.stringify(choices)).not.toContain('private')
})

it('不使用其他主机、失效、未授权、缺失、类型不符或跨环境关系', () => {
  for (const patch of [{connectionId:'other'},{allowAgent:false},{valid:false},{redisId:'db'},{databaseId:'missing'}])
    expect(incidentAgentOptions(item,[host,db,cache],[{...route,...patch}])).toHaveLength(1)
  expect(incidentAgentOptions(item,[host,db,{...cache,env:'prod'}],[route])).toHaveLength(1)
  expect(incidentAgentOptions({...item,connectionId:'db'},[db],[{...route,connectionId:'db'}])).toHaveLength(1)
})

it('无绑定、环境不匹配、事件已关闭或来源失效时不提供交接', () => {
  for (const patch of [{connectionId:''},{env:'prod'},{sourceCurrent:false},{status:'closed' as const}])
    expect(incidentAgentOptions({...item,...patch},[host],[route])).toEqual([])
})
