import { dialog } from 'electron'
import { stat,readFile } from 'node:fs/promises'
import type { KnowledgeDocument } from '../../../../shared/api'
import { readKnowledgeDocuments } from '../../../models/knowledge.repository'
import { normalizeKnowledgeMetadataInput, effectiveKnowledgeStatus, KNOWLEDGE_MAX_MARKDOWN_BYTES,
  searchKnowledgeDocuments, normalizeKnowledgeSearchInput, parseMarkdownKnowledge } from '../../../services/knowledge.model'
import { checkKnowledgeChange, checkedSections, commitKnowledgeChange } from '../../../services/knowledge-change.service'
import { sensitiveText, sshEvidence } from '../../../services/ssh-evidence'
import { hash, requireValid, verified, visible, type Bound, type Capability } from './contract'

function allowed(d:KnowledgeDocument,ctx:Bound) {
  return d.kind === 'markdown' && d.connectionIds.length > 0 && d.connectionNames.length === d.connectionIds.length &&
    d.connectionIds.every(id => ctx.targets.some(c => c.id === id && (!d.env || d.env === c.env)))
}
function info(d:KnowledgeDocument) {
  return {id:d.id,title:visible(d.title),version:visible(d.version),env:d.env,connectionIds:d.connectionIds,
    project:visible(d.project ?? ''),maintainer:visible(d.maintainer),conditions:d.applicableConditions.map(visible),
    status:effectiveKnowledgeStatus(d,Date.now()),expiresAt:d.expiresAt,updatedAt:d.updatedAt,sections:d.sections.length,revision:hash(d)}
}
async function localSections() {
  const result = await dialog.showOpenDialog({title:'导入为停用手册，仅采用正文，使用审批中的标题及范围',properties:['openFile'],
    filters:[{name:'Markdown',extensions:['md','markdown']}]})
  const file = result.filePaths[0]
  requireValid(!result.canceled && file && /\.(md|markdown)$/i.test(file))
  const meta = await stat(file)
  requireValid(meta.isFile() && meta.size <= KNOWLEDGE_MAX_MARKDOWN_BYTES)
  const content = await readFile(file,'utf8')
  requireValid(Buffer.byteLength(content) <= KNOWLEDGE_MAX_MARKDOWN_BYTES && !sensitiveText(content) &&
    !sshEvidence(content).suspicious && !/https?:\/\/\S*hook/i.test(content))
  const {sections,warnings} = parseMarkdownKnowledge({fileName:'manual.md',content,now:Date.now()})
  requireValid(!warnings.length && sections.some(s => s.content.trim()))
  return sections
}

const mutations = [
  ['create','connectionId title version maintainer content project? condition?','为所选连接新建停用手册，正文最多 4000 字符'],
  ['import','connectionId title version maintainer project? condition?','审批后本机选 Markdown 文件，仅导入正文，保存为停用手册'],
  ['edit','id title? version? maintainer? content? project? condition?','编辑正文或元数据，保存后停用，需另行发布'],
  ['publish','id','审核后发布手册，拒绝有效期和版本冲突'],
  ['disable','id','停用手册，保留历史'],
  ['remove','id','删除已停用手册的索引及本地库正文，不删除原文件']
] as const

export const knowledge:Capability[] = [
  {page:'knowledge',action:'knowledge.list',params:'id?',description:'所选连接完整覆盖的 Markdown 手册元数据与版本，不回传本机路径',
    read:async (p,ctx) => (await readKnowledgeDocuments()).filter(d => allowed(d,ctx) && (!p.id || d.id === p.id)).map(info)},
  {page:'knowledge',action:'knowledge.evaluate',params:'id query',description:'离线评测关键词在范围内手册中的排名、得分与冲突，含停用候选，无正文回显',
    read:async (p,ctx) => {
      const docs = (await readKnowledgeDocuments()).filter(d => allowed(d,ctx))
      requireValid(docs.some(d => d.id === p.id))
      const result = searchKnowledgeDocuments(docs,normalizeKnowledgeSearchInput({query:p.query,includeHistory:true,limit:20}),
        {scope:new Set(ctx.targets.map(t => t.id)),scopeLimited:true,sourceStates:[],now:Date.now()})
      const index = result.hits.findIndex(h => h.document.id === p.id)
      return {id:p.id,rank:index >= 0 ? index+1 : null,score:result.hits[index]?.score ?? 0,
        conflict:result.conflicts.some(c => c.documentIds.includes(p.id)),status:result.status}
    }},
  ...mutations.map(([key,params,description]):Capability => ({
    page:'knowledge',action:'knowledge.'+key,params,description,
    prepare:async (p,ctx) => {
      const docs = await readKnowledgeDocuments()
      const old = p.id ? docs.find(d => d.id === p.id && allowed(d,ctx)) : undefined
      requireValid(!p.id || old,'范围内未找到完整绑定的 Markdown 手册')
      const c = ctx.target(old?.connectionIds[0] ?? p.connectionId)
      const active = old && effectiveKnowledgeStatus(old,Date.now()) === 'active'
      if (key === 'remove' || key === 'publish') requireValid(!active,'请先停用当前版本')
      if (key === 'disable') requireValid(active)
      if (key === 'edit') requireValid(Object.keys(p).length > 1)
      const next:KnowledgeDocument = old ? structuredClone(old) : {
        id:'new',kind:'markdown',env:c.env,connectionIds:[c.id],connectionNames:[c.name],
        title:p.title,version:p.version,maintainer:p.maintainer,project:null,applicableConditions:[],
        status:'expired',expiresAt:null,sections:[],sourceRef:'',sourcePath:null,createdAt:'',updatedAt:''}
      next.status = key === 'publish' ? 'active' : 'expired'
      next.agentDisabled = key !== 'publish'
      if (key === 'edit' || !old) {
        const meta = normalizeKnowledgeMetadataInput({...next,status:'expired',title:p.title ?? next.title,
          version:p.version ?? next.version,maintainer:p.maintainer ?? next.maintainer,project:p.project ?? next.project ?? '',
          applicableConditions:p.condition ? [p.condition] : next.applicableConditions})
        Object.assign(next,{title:meta.title,version:meta.version,maintainer:meta.maintainer,
          project:meta.project || null,applicableConditions:meta.applicableConditions})
        if (p.content) next.sections = checkedSections(p.content)
      }
      if (key === 'publish') {
        const body = next.sections.map(s => s.heading + '\n' + s.content).join('\n')
        requireValid(body.trim() && !sensitiveText(body) && !sshEvidence(body).suspicious && !/https?:\/\/\S*hook/i.test(body))
      }
      if (key !== 'remove') {
        try { checkKnowledgeChange(docs,next) } catch {requireValid(false,'手册已过期、超限或与其他版本冲突，请核对知识库')}
      }
      return {ids:next.connectionIds,before:old ? info(old) : null,
        after:key === 'remove' ? null : {...info(next),content:p.content,
          review:key === 'publish' ? '请在知识库核对完整正文与适用范围后批准' : undefined},
        commit:async () => {
          if (key === 'import') next.sections = await localSections()
          const actual = await commitKnowledgeChange(old,key === 'remove' ? undefined : next,ctx.check)
          return actual ? verified(info(actual),actual.id) : verified({removed:true})
        }}
    }
  }))
]
