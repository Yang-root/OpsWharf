import { randomUUID } from 'node:crypto'
import type { KnowledgeDocument } from '../../shared/api'
import { withConfigLock } from '../models/config-lock'
import { readKnowledgeDocuments, writeKnowledgeDocuments } from '../models/knowledge.repository'
import { conflictKey, effectiveKnowledgeStatus, KNOWLEDGE_MAX_DOCUMENTS, parseMarkdownSections } from './knowledge.model'
import { sensitiveText, sshEvidence } from './ssh-evidence'

export function checkKnowledgeChange(docs:KnowledgeDocument[], next:KnowledgeDocument) {
  if (!docs.some(d => d.id === next.id) && docs.length >= KNOWLEDGE_MAX_DOCUMENTS) throw Error('手册数量已达上限')
  if (docs.some(d => d.id !== next.id && conflictKey(d) === conflictKey(next) &&
    (d.version === next.version || (next.status === 'active' && effectiveKnowledgeStatus(d,Date.now()) === 'active')))) {
    throw Error('手册版本冲突')
  }
  if (next.status === 'active' && effectiveKnowledgeStatus(next,Date.now()) !== 'active') throw Error('手册已过期')
}

export function checkedSections(content:string) {
  if (sensitiveText(content) || sshEvidence(content).suspicious || /https?:\/\/\S*hook/i.test(content)) throw Error('文档包含敏感信息或指令')
  const {sections,warnings} = parseMarkdownSections(content)
  if (warnings.length || !sections.some(s => s.content.trim())) throw Error('正文无效或被截断')
  return sections
}

export function commitKnowledgeChange(previous:KnowledgeDocument | undefined, proposal:KnowledgeDocument | undefined,
  check:()=>void) {
  return withConfigLock('knowledge',async () => {
    const docs = await readKnowledgeDocuments()
    const current = docs.find(d => d.id === previous?.id)
    if (JSON.stringify(current) !== JSON.stringify(previous)) throw Error('文档已变更')
    const rest = docs.filter(d => d.id !== current?.id)
    const id = current?.id ?? randomUUID()
    const now = new Date().toISOString()
    if (proposal) {
      const next = {...proposal,id,createdAt:current?.createdAt ?? now,updatedAt:now,
        sourceRef:current?.sourceRef ?? 'agent:' + id,sourcePath:current?.sourcePath ?? 'agent:' + id}
      checkKnowledgeChange(docs,next)
      rest.unshift(next)
    }
    check()
    await writeKnowledgeDocuments(rest)
    const actual = (await readKnowledgeDocuments()).find(d => d.id === id)
    if (JSON.stringify(actual) !== JSON.stringify(rest.find(d => d.id === id))) throw Error('写入后未确认')
    return actual
  })
}
