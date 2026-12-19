import { expect, it } from 'vitest'
import type { TopologyRoute, TopologyState } from '@shared/incidents'
import { topologySelection } from './investigation-topology'

const current: TopologyRoute = { id:'orders', name:'订单服务', revision:'123', project:'orders',
  valid:true, issue:'', connectionId:'a', allowAgent:false }
const other = { ...current, connectionId:'b', id:'other' }
const retired = { ...current, valid:false, id:'stale' }
const state = (...routes: TopologyRoute[]): TopologyState => ({token:'v',connections:[],applications:[],routes})

it('只预选绑定主机的唯一有效服务，保留手动模式', () => {
  const data = state(other,current,retired)
  expect(topologySelection(data,'a')).toMatchObject({ routes:[current], route:current, invalidCount:1, needsChoice:false })
  expect(topologySelection(data,'a','')).toMatchObject({ selected:'', route:undefined, needsChoice:false })
  expect(topologySelection(state(other),'a')).toMatchObject({ selected:'', needsChoice:false })
})

it('多个同机服务需要主动选择，无法指定其他主机或失效服务', () => {
  const data = state(current,retired,other,{ ...current, id:'payments' })
  for (const choice of [undefined,'other','stale','unknown'])
    expect(topologySelection(data,'a',choice)).toMatchObject({ needsChoice:true, route:undefined })
  expect(topologySelection(data,'a','orders').route).toEqual(current)
})

it('读取失败或仅有失效服务时不自动扩大至整台主机', () => {
  for (const data of [null,state(retired)]) {
    expect(topologySelection(data,'a')).toMatchObject({ unavailable:true, needsChoice:true })
    expect(topologySelection(data,'a','').needsChoice).toBe(false)
  }
})
