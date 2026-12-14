import { join } from 'node:path'
import { app } from 'electron'
import type { KnowledgeDocument } from '../../shared/api'
import { KNOWLEDGE_MAX_DOCUMENTS } from '../services/knowledge.model'
import { readJsonFile, writeJsonFile } from './json-file'

function storePath(): string {
  return join(app.getPath('userData'), 'knowledge-documents.json')
}

function isKnowledgeDocument(value: unknown): value is KnowledgeDocument {
  if (!value || typeof value !== 'object') return false
  const item = value as Partial<KnowledgeDocument>
  return (
    typeof item.id === 'string' &&
    (item.kind === 'markdown' || item.kind === 'postmortem') &&
    typeof item.title === 'string' &&
    typeof item.version === 'string' &&
    (item.env === null || item.env === 'prod' || item.env === 'test' || item.env === 'local') &&
    Array.isArray(item.connectionIds) &&
    Array.isArray(item.connectionNames) &&
    Array.isArray(item.applicableConditions) &&
    (item.status === 'active' || item.status === 'superseded' || item.status === 'expired') &&
    Array.isArray(item.sections) &&
    typeof item.updatedAt === 'string'
  )
}

export async function readKnowledgeDocuments(): Promise<KnowledgeDocument[]> {
  const value = await readJsonFile<unknown>(storePath(), [])
  if (!Array.isArray(value)) return []
  return value.filter(isKnowledgeDocument)
}

export async function writeKnowledgeDocuments(items: KnowledgeDocument[]): Promise<void> {
  await writeJsonFile(storePath(), items.slice(0, KNOWLEDGE_MAX_DOCUMENTS))
}
