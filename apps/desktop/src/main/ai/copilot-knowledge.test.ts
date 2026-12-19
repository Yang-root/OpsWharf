import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { KnowledgeDocument } from '../../shared/api'
import { writeConnections, type StoredConnection } from '../models/connection.repository'
import { writeKnowledgeDocuments } from '../models/knowledge.repository'
import { copilotKnowledge } from './copilot-knowledge'

const fixture = vi.hoisted(() => ({ dir: '' }))
vi.mock('electron', () => ({ app: { getPath: () => fixture.dir } }))

const createdAt = '2025-01-01T00:00:00Z'
const db: StoredConnection = { id:'db', name:'订单库', type:'mysql', env:'test', host:'example.invalid',
  username:'demo', database:'orders', port:3306, readonly:true, createdAt, updatedAt:createdAt }

function doc(id: string, patch: Partial<KnowledgeDocument> = {}): KnowledgeDocument {
  return {
    id, title:'订单手册', version:'1', kind:'markdown', status:'active', project:null,
    env:null, connectionIds:[], connectionNames:[], applicableConditions:[], maintainer:'值班人',
    sourcePath:null, sourceRef:'private-path', expiresAt:null, createdAt, updatedAt:createdAt,
    sections:[{id:'intro', level:1, heading:'排查', content:'订单 ' + id}], ...patch
  }
}

beforeEach(async () => {
  fixture.dir = mkdtempSync(join(tmpdir(),'ops078-knowledge-'))
  await writeConnections([db, {...db,id:'prod',env:'prod'}, {...db,id:'other'}])
  await writeKnowledgeDocuments([
    doc('global-note'), doc('testing-note',{env:'test'}), doc('prod-note',{env:'prod'}),
    doc('current-note',{connectionIds:['db'],connectionNames:['订单库']}),
    doc('other-note',{connectionIds:['other'],connectionNames:['订单库']})
  ])
})
afterEach(() => rmSync(fixture.dir,{recursive:true,force:true}))

it('没有连接只引用全局资料，连接失效不回退',async () => {
  const block = await copilotKnowledge('订单')
  expect(block).toContain('global-note')
  expect(block).not.toMatch(/testing-note|prod-note|current-note|other-note|private-path/)
  expect(await copilotKnowledge('订单','deleted')).toBeUndefined()
})

it('同名同标题按真实连接和环境隔离',async () => {
  const block = await copilotKnowledge('订单','db')
  expect(block).toContain('testing-note')
  expect(block).toContain('current-note')
  expect(block).toContain('global-note')
  expect(block).not.toMatch(/other-note|prod-note|private-path/)
  const prod = await copilotKnowledge('订单','prod')
  expect(prod).toContain('prod-note')
  expect(prod).not.toMatch(/testing-note|current-note|other-note/)
})

it('冲突、过期、跨连接或无法核实适用条件的手册不注入',async () => {
  await writeKnowledgeDocuments([
    doc('v1'),doc('v2',{version:'2'}),doc('expired',{expiresAt:createdAt,title:'订单旧版'}),
    doc('multi',{connectionIds:['db','prod'],connectionNames:['测试','生产']}),
    doc('project',{project:'shop'}),doc('limited',{applicableConditions:['仅迁移后']}),
    doc('unresolved',{connectionNames:['已删除连接']})
  ])
  expect(await copilotKnowledge('订单','db')).toBeUndefined()
})

it('候选超出冲突检测窗口时不采用部分结果',async () => {
  await writeKnowledgeDocuments(Array.from({length:21},(_,i)=>doc('item'+i,{title:'订单'+i})))
  expect(await copilotKnowledge('订单','db')).toBeUndefined()
})
