import { describe, expect, it } from 'vitest'
import { attachmentKey, resolveTargets, selectTarget, targetSelected } from './task-targets'

const host = { id:'ssh', updatedAt:'v1', name:'订单主机', env:'test', type:'ssh' } as const
const db = { id:'db', updatedAt:'v2', name:'数据库', env:'prod', type:'mysql' } as const

describe('任务范围选择', () => {
  it('只保存选中的连接编号和修订，支持多选、去重与逐个取消', () => {
    let selected = selectTarget([],host,true)
    selected = selectTarget(selectTarget(selected,host,true),db,true)
    expect(selected).toEqual([{id:'ssh',updatedAt:'v1'},{id:'db',updatedAt:'v2'}])
    expect(resolveTargets(selected,[db,host]).map(r => r.label)).toEqual(['订单主机 · test · ssh','数据库 · prod · mysql'])
    expect(selectTarget(selectTarget(selected,host,false),db,false)).toEqual([])
  })
  it('修订改变和移除均提示失效，重新选择才能使用新目标', () => {
    const old = selectTarget([],host,true)
    const updated = {...host,updatedAt:'v3'}
    expect(targetSelected(old,updated)).toBe(false)
    expect(resolveTargets(old,[updated])[0].valid).toBe(false)
    expect(resolveTargets(old,[])[0].valid).toBe(false)
    expect(resolveTargets(selectTarget(old,updated,true),[updated])[0].valid).toBe(true)
  })
  it('跟随任务保留附件，切换标签不变，交接使用新草稿，Copilot 仍按连接分开', () => {
    const key = attachmentKey('agent',1,'db')
    expect(attachmentKey('agent',1,'ssh')).toBe(key)
    expect(attachmentKey('agent',1)).toBe(key)
    expect(attachmentKey('agent',2,'db')).not.toBe(key)
    expect(attachmentKey('copilot',1,'db')).not.toBe(attachmentKey('copilot',1,'ssh'))
    expect(attachmentKey('copilot',2,'db')).toBe(attachmentKey('copilot',1,'db'))
  })
})
