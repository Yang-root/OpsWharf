import type { Environment } from './connections'

/* ------------------------------ 运维知识库检索 ------------------------------ */

export type KnowledgeDocumentKind = 'postmortem' | 'markdown'

export type KnowledgeDocumentStatus = 'active' | 'superseded' | 'expired'

export type KnowledgeSourceId = 'postmortem' | 'markdown'

/** 知识文档摘要：列表与检索结果使用，不包含章节正文。 */
export interface KnowledgeDocumentSummary {
  id: string
  kind: KnowledgeDocumentKind
  title: string
  version: string
  /** null 表示不限定环境 */
  env: Environment | null
  project: string | null
  connectionIds: string[]
  connectionNames: string[]
  applicableConditions: string[]
  maintainer: string
  status: KnowledgeDocumentStatus
  expiresAt: string | null
  /** 复盘为事件 ID，Markdown 为来源文件路径 */
  sourceRef: string
  sectionCount: number
  updatedAt: string
}

/** 章节正文为纯文本，界面不解析 HTML。 */
export interface KnowledgeSection {
  id: string
  level: number
  /** 含父级路径的章节标题，例如「MySQL 排查 / 连接数」 */
  heading: string
  content: string
}

export interface KnowledgeDocument extends Omit<KnowledgeDocumentSummary, 'sectionCount'> {
  sourcePath: string | null
  createdAt: string
  /** Agent 保存但尚未发布的文档只参与显式评测。 */
  agentDisabled?: boolean
  learningConfidence?: number
  sections: KnowledgeSection[]
}

export interface KnowledgeSourceState {
  id: KnowledgeSourceId
  status: 'ok' | 'empty' | 'failed'
  count: number
  detail: string
  error?: string
}

export interface KnowledgeLibraryTotals {
  documents: number
  active: number
  expired: number
  superseded: number
  sections: number
}

export interface KnowledgeLibrary {
  documents: KnowledgeDocumentSummary[]
  totals: KnowledgeLibraryTotals
  sourceStates: KnowledgeSourceState[]
  generatedAt: string
  scopeLimited: boolean
}

export interface KnowledgeLibraryQueryInput {
  includeHistory?: boolean
}

export interface KnowledgeSearchInput {
  /** 1–200 字符 */
  query: string
  env?: Environment
  connectionId?: string
  project?: string
  version?: string
  /** 适用条件子串匹配 */
  condition?: string
  /** 是否包含被替代的历史版本，默认 false */
  includeHistory?: boolean
  limit?: number
}

export interface KnowledgeApplicability {
  status: 'match' | 'mismatch' | 'unknown'
  reasons: string[]
}

export interface KnowledgeCitation {
  documentId: string
  documentTitle: string
  kind: KnowledgeDocumentKind
  version: string
  status: KnowledgeDocumentStatus
  sectionId: string
  sectionTitle: string
  snippet: string
  score: number
}

export interface KnowledgeSearchHit {
  document: KnowledgeDocumentSummary
  score: number
  citations: KnowledgeCitation[]
  applicability: KnowledgeApplicability
  warnings: string[]
}

export interface KnowledgeConflict {
  key: string
  title: string
  documentIds: string[]
  versions: string[]
  detail: string
}

export type KnowledgeSearchStatus = 'ok' | 'no-match' | 'stale-only'

export interface KnowledgeSearchStats {
  indexedDocuments: number
  indexedSections: number
  matchedDocuments: number
  excludedByScope: number
  excludedByApplicability: number
  excludedByHistory: number
}

export interface KnowledgeSearchResult {
  query: string
  status: KnowledgeSearchStatus
  hits: KnowledgeSearchHit[]
  conflicts: KnowledgeConflict[]
  warnings: string[]
  sourceStates: KnowledgeSourceState[]
  stats: KnowledgeSearchStats
  scopeLimited: boolean
  generatedAt: string
}

/** 仅允许修改 Markdown 文档元数据；正文以重新导入的文件为准。 */
export interface KnowledgeMetadataInput {
  id: string
  title: string
  version: string
  env: Environment | null
  project: string
  connectionNames: string[]
  applicableConditions: string[]
  maintainer: string
  status: 'active' | 'expired'
  expiresAt: string | null
}

export interface KnowledgeImportResult {
  cancelled: boolean
  document?: KnowledgeDocumentSummary
  warnings: string[]
}
