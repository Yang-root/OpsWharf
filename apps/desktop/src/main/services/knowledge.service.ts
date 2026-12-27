import { withConfigLock } from '../models/config-lock'
import { randomUUID } from 'node:crypto'
import type {
  KnowledgeDocument,
  KnowledgeDocumentSummary,
  KnowledgeLibrary,
  KnowledgeLibraryQueryInput,
  KnowledgeMetadataInput,
  KnowledgeSearchInput,
  KnowledgeSearchResult,
  KnowledgeSourceState,
  PostmortemKnowledgeEntry
} from '../../shared/api'
import { assertInScope } from '../ai/scope'
import { readConnections } from '../models/connection.repository'
import { readKnowledgeDocuments, writeKnowledgeDocuments } from '../models/knowledge.repository'
import { readPostmortemKnowledge } from '../models/postmortem.repository'
import {
  KNOWLEDGE_MAX_DOCUMENTS,
  KNOWLEDGE_MAX_MARKDOWN_BYTES,
  buildKnowledgeLibrary,
  buildMarkdownKnowledgeDocument,
  buildPostmortemKnowledgeDocument,
  effectiveKnowledgeStatus,
  isKnowledgeDocumentInScope,
  knowledgeSourceState,
  normalizeKnowledgeLibraryQuery,
  normalizeKnowledgeMetadataInput,
  normalizeKnowledgeSearchInput,
  parseMarkdownKnowledge,
  resolveConnectionBindings,
  searchKnowledgeDocuments,
  toKnowledgeDocumentSummary,
  type KnowledgeConnectionRef
} from './knowledge.model'

export interface KnowledgeDeps {
  listPostmortems: () => Promise<PostmortemKnowledgeEntry[]>
  listDocuments: () => Promise<KnowledgeDocument[]>
  saveDocuments: (items: KnowledgeDocument[]) => Promise<void>
  listConnections: () => Promise<KnowledgeConnectionRef[]>
  now: () => number
  randomId: () => string
}

const defaultDeps: KnowledgeDeps = {
  listPostmortems: readPostmortemKnowledge,
  listDocuments: readKnowledgeDocuments,
  saveDocuments: writeKnowledgeDocuments,
  listConnections: async () =>
    (await readConnections()).map((item) => ({ id: item.id, name: item.name })),
  now: () => Date.now(),
  randomId: () => randomUUID()
}

export interface KnowledgeOptions {
  deps?: Partial<KnowledgeDeps>
  /** Agent 作用域；null 表示不限制。 */
  scope?: ReadonlySet<string> | null
}

interface KnowledgeIndex {
  documents: KnowledgeDocument[]
  sourceStates: KnowledgeSourceState[]
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function buildIndex(deps: KnowledgeDeps,options:KnowledgeOptions,input?:KnowledgeSearchInput): Promise<KnowledgeIndex> {
  let postmortems: KnowledgeDocument[] = []
  let postmortemError: string | undefined
  try {
    postmortems = (await deps.listPostmortems()).map(buildPostmortemKnowledgeDocument)
  } catch (error) {
    postmortemError = errorMessage(error)
  }

  let markdown: KnowledgeDocument[] = []
  let markdownError: string | undefined
  try {
    markdown = (await deps.listDocuments()).filter((item) => item.kind === 'markdown')
  } catch (error) {
    markdownError = errorMessage(error)
  }

  if (!options.deps && !markdownError) {
    try {
      const { learnedDocuments } = await import('./learning.service')
      markdown.push(...await learnedDocuments(options.scope ?? null,input?.env,input?.connectionId))
    } catch {
      markdownError = '任务经验暂不可用'
    }
  }
  return {
    documents: [...postmortems, ...markdown],
    sourceStates: [
      knowledgeSourceState('postmortem', '已审核复盘', postmortems.length, postmortemError),
      knowledgeSourceState('markdown', 'Markdown 手册', markdown.length, markdownError)
    ]
  }
}

export async function listKnowledgeLibrary(
  input: KnowledgeLibraryQueryInput = {},
  options: KnowledgeOptions = {}
): Promise<KnowledgeLibrary> {
  const deps: KnowledgeDeps = { ...defaultDeps, ...options.deps }
  const query = normalizeKnowledgeLibraryQuery(input)
  const index = await buildIndex(deps,options)
  return buildKnowledgeLibrary({
    documents: index.documents,
    includeHistory: query.includeHistory,
    scope: options.scope ?? null,
    now: deps.now(),
    sourceStates: index.sourceStates
  })
}

/** 检索前先校验显式连接的作用域；文档级 scope 裁剪在纯函数内完成。 */
export async function searchKnowledge(
  input: KnowledgeSearchInput,
  options: KnowledgeOptions = {}
): Promise<KnowledgeSearchResult> {
  const deps: KnowledgeDeps = { ...defaultDeps, ...options.deps }
  const scope = options.scope ?? null
  const normalized = normalizeKnowledgeSearchInput(input)
  if (normalized.connectionId) assertInScope(scope, normalized.connectionId)

  const index = await buildIndex(deps,options,input)
  const searchable = index.documents.filter(d => !d.agentDisabled)
  return searchKnowledgeDocuments(searchable, normalized, {
    now: deps.now(),
    scope,
    sourceStates: index.sourceStates,
    scopeLimited: scope !== null
  })
}

export async function getKnowledgeDocument(
  documentId: string,
  options: KnowledgeOptions = {}
): Promise<KnowledgeDocument> {
  const deps: KnowledgeDeps = { ...defaultDeps, ...options.deps }
  const id = typeof documentId === 'string' ? documentId.trim() : ''
  if (!id) throw new Error('文档 ID 不能为空')

  const index = await buildIndex(deps,options)
  const document = index.documents.find((item) => item.id === id)
  if (!document) {
    const failed = index.sourceStates.some((item) => item.status === 'failed')
    throw new Error(failed ? '知识文档不存在；部分来源读取失败，可能暂时无法查看' : '知识文档不存在')
  }
  if (!isKnowledgeDocumentInScope(document, options.scope ?? null)) {
    throw new Error('该文档不在当前任务授权范围内，已拒绝')
  }
  return { ...document, status: effectiveKnowledgeStatus(document, deps.now()) }
}

/**
 * 导入 Markdown 文档。同一 sourcePath 再次导入时原地更新，
 * 保证索引与文件内容同步且不产生重复条目。
 */
async function importMarkdownKnowledgeUnlocked(
  input: { fileName: string; sourcePath: string; content: string },
  options: KnowledgeOptions = {}
): Promise<{ document: KnowledgeDocumentSummary; warnings: string[] }> {
  const deps: KnowledgeDeps = { ...defaultDeps, ...options.deps }
  const fileName = typeof input?.fileName === 'string' ? input.fileName.trim() : ''
  const sourcePath = typeof input?.sourcePath === 'string' ? input.sourcePath.trim() : ''
  const content = typeof input?.content === 'string' ? input.content : ''
  if (!fileName || !/\.(md|markdown)$/i.test(fileName)) {
    throw new Error('仅支持导入 .md 或 .markdown 文件')
  }
  if (!sourcePath) throw new Error('文件路径不能为空')
  if (Buffer.byteLength(content, 'utf8') > KNOWLEDGE_MAX_MARKDOWN_BYTES) {
    throw new Error(`Markdown 文件不能超过 ${Math.floor(KNOWLEDGE_MAX_MARKDOWN_BYTES / 1024)} KB`)
  }

  const now = deps.now()
  const parsed = parseMarkdownKnowledge({ content, fileName, now })
  const documents = await deps.listDocuments()
  const connections = await deps.listConnections()
  const bindings = resolveConnectionBindings(parsed.metadata.connectionNames, connections)
  const nowIso = new Date(now).toISOString()
  const existing = documents.find(
    (item) => item.kind === 'markdown' && item.sourcePath === sourcePath
  )
  if (!existing && documents.filter((item) => item.kind === 'markdown').length >= KNOWLEDGE_MAX_DOCUMENTS) {
    throw new Error(`最多收录 ${KNOWLEDGE_MAX_DOCUMENTS} 份 Markdown 手册，请先删除不再使用的文档`)
  }

  const document = buildMarkdownKnowledgeDocument({
    id: existing?.id ?? deps.randomId(),
    metadata: parsed.metadata,
    sections: parsed.sections,
    sourcePath,
    connections,
    createdAt: existing?.createdAt ?? nowIso,
    updatedAt: nowIso
  })
  const next = existing
    ? documents.map((item) => (item.id === existing.id ? document : item))
    : [document, ...documents]
  await deps.saveDocuments(next)

  const warnings = [...parsed.warnings]
  if (bindings.unresolved.length > 0) {
    warnings.push(
      `未找到连接：${bindings.unresolved.join('、')}。已保留名称，可在元数据中修正或创建连接后重新导入。`
    )
  }

  return { document: toKnowledgeDocumentSummary(document, now), warnings }
}

async function updateKnowledgeMetadataUnlocked(
  input: KnowledgeMetadataInput,
  options: KnowledgeOptions = {}
): Promise<KnowledgeDocumentSummary> {
  const deps: KnowledgeDeps = { ...defaultDeps, ...options.deps }
  const normalized = normalizeKnowledgeMetadataInput(input)
  if (normalized.id.startsWith('pm:')) throw new Error('复盘知识条目不可编辑')
  const documents = await deps.listDocuments()
  const existing = documents.find((item) => item.id === normalized.id)
  if (!existing) throw new Error('Markdown 文档不存在')
  if (existing.kind !== 'markdown') throw new Error('复盘知识条目不可编辑')

  const connections = await deps.listConnections()
  const updated = buildMarkdownKnowledgeDocument({
    id: existing.id,
    metadata: {
      title: normalized.title,
      version: normalized.version,
      env: normalized.env,
      project: normalized.project,
      connectionNames: normalized.connectionNames,
      applicableConditions: normalized.applicableConditions,
      maintainer: normalized.maintainer,
      status: normalized.status,
      expiresAt: normalized.expiresAt
    },
    sections: existing.sections,
    sourcePath: existing.sourcePath ?? existing.sourceRef,
    connections,
    createdAt: existing.createdAt,
    updatedAt: new Date(deps.now()).toISOString()
  })
  if (existing.agentDisabled && normalized.status !== 'active') updated.agentDisabled = true
  await deps.saveDocuments(documents.map((item) => (item.id === existing.id ? updated : item)))
  return toKnowledgeDocumentSummary(updated, deps.now())
}

async function removeKnowledgeDocumentUnlocked(
  documentId: string,
  options: KnowledgeOptions = {}
): Promise<void> {
  const deps: KnowledgeDeps = { ...defaultDeps, ...options.deps }
  const id = typeof documentId === 'string' ? documentId.trim() : ''
  if (!id) throw new Error('文档 ID 不能为空')
  if (id.startsWith('pm:')) {
    throw new Error('复盘知识条目由故障复盘管理，不能在知识库删除')
  }
  const documents = await deps.listDocuments()
  const existing = documents.find((item) => item.id === id)
  if (!existing) throw new Error('Markdown 文档不存在')
  if (existing.kind !== 'markdown') throw new Error('复盘知识条目由故障复盘管理，不能在知识库删除')
  await deps.saveDocuments(documents.filter((item) => item.id !== id))
}

export { KNOWLEDGE_MAX_DOCUMENTS, KNOWLEDGE_MAX_MARKDOWN_BYTES }

function serialized<T extends unknown[], R>(operation:(...args:T)=>Promise<R>) {
  return (...args:T):Promise<R> => {
    // 测试注入的存储有独立生命周期。
    if ((args[1] as KnowledgeOptions | undefined)?.deps) return operation(...args)
    return withConfigLock('knowledge',() => operation(...args))
  }
}
export const importMarkdownKnowledge = serialized(importMarkdownKnowledgeUnlocked)
export const updateKnowledgeMetadata = serialized(updateKnowledgeMetadataUnlocked)
export const removeKnowledgeDocument = serialized(removeKnowledgeDocumentUnlocked)
