import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { app } from 'electron'
import type { PostmortemDraft, PostmortemKnowledgeEntry } from '../../shared/api'
import {
  POSTMORTEM_MAX_DRAFTS,
  POSTMORTEM_MAX_KNOWLEDGE
} from '../services/postmortem.model'
import { readJsonFile, writeJsonFile } from './json-file'

let writeQueue: Promise<void> = Promise.resolve()

async function dataDir(): Promise<string> {
  const dir = app.getPath('userData')
  await mkdir(dir, { recursive: true })
  return dir
}

async function draftsPath(): Promise<string> {
  return join(await dataDir(), 'postmortems.json')
}

async function knowledgePath(): Promise<string> {
  return join(await dataDir(), 'postmortem-knowledge.json')
}

function enqueue(task: () => Promise<void>): Promise<void> {
  const next = writeQueue.then(task)
  writeQueue = next.catch(() => {})
  return next
}

function isDraft(value: unknown): value is PostmortemDraft {
  if (!value || typeof value !== 'object') return false
  const item = value as Partial<PostmortemDraft>
  return (
    typeof item.id === 'string' &&
    typeof item.eventId === 'string' &&
    typeof item.connectionId === 'string' &&
    typeof item.status === 'string' &&
    Array.isArray(item.facts) &&
    Array.isArray(item.assumptions) &&
    Array.isArray(item.gaps) &&
    Array.isArray(item.followUps) &&
    Array.isArray(item.timeline) &&
    Array.isArray(item.sources)
  )
}

function isKnowledgeEntry(value: unknown): value is PostmortemKnowledgeEntry {
  if (!value || typeof value !== 'object') return false
  const item = value as Partial<PostmortemKnowledgeEntry>
  return (
    typeof item.id === 'string' &&
    typeof item.eventId === 'string' &&
    typeof item.version === 'number' &&
    typeof item.status === 'string' &&
    Array.isArray(item.applicableConditions) &&
    Array.isArray(item.facts) &&
    Array.isArray(item.followUps)
  )
}

async function readAllDrafts(): Promise<PostmortemDraft[]> {
  try {
    const value = await readJsonFile<unknown>(await draftsPath(), [])
    if (!Array.isArray(value)) return []
    return value.filter(isDraft)
  } catch {
    // 文件损坏不应拖垮主进程；保留空历史，后续写入重建
    return []
  }
}

async function readAllKnowledge(): Promise<PostmortemKnowledgeEntry[]> {
  try {
    const value = await readJsonFile<unknown>(await knowledgePath(), [])
    if (!Array.isArray(value)) return []
    return value.filter(isKnowledgeEntry)
  } catch {
    return []
  }
}

function sortDrafts(items: PostmortemDraft[]): PostmortemDraft[] {
  return [...items].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

function sortKnowledge(items: PostmortemKnowledgeEntry[]): PostmortemKnowledgeEntry[] {
  return [...items].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

/** 原子写 + 串行读改写；草稿按更新时间保留最新 N 条。 */
export function savePostmortemDraft(draft: PostmortemDraft): Promise<void> {
  return enqueue(async () => {
    const records = (await readAllDrafts()).filter((item) => item.id !== draft.id)
    records.push(draft)
    await writeJsonFile(await draftsPath(), sortDrafts(records).slice(0, POSTMORTEM_MAX_DRAFTS))
  })
}

// 自动复盘不替换人工内容，也不挤出已有记录。读写和审核共用同一队列。
export function insertAutomaticDraft(draft: PostmortemDraft, stillLinked: () => Promise<boolean>): Promise<void> {
  return enqueue(async () => {
    const path = await draftsPath()
    const rows = await readJsonFile<unknown>(path, [])
    if (!Array.isArray(rows) || !rows.every(isDraft)) throw new Error('复盘文件格式异常')
    if (rows.some(row => row.eventId === draft.eventId)) return
    if (rows.length >= POSTMORTEM_MAX_DRAFTS) throw new Error('复盘记录已满')
    if (await stillLinked()) await writeJsonFile(path, sortDrafts([...rows,draft]))
  })
}

export async function listPostmortemDrafts(): Promise<PostmortemDraft[]> {
  await writeQueue
  return sortDrafts(await readAllDrafts())
}

export async function getPostmortemDraft(id: string): Promise<PostmortemDraft | null> {
  await writeQueue
  const records = await readAllDrafts()
  return records.find((item) => item.id === id) ?? null
}

export async function readPostmortemKnowledge(): Promise<PostmortemKnowledgeEntry[]> {
  await writeQueue
  return sortKnowledge(await readAllKnowledge())
}

export interface PostmortemReviewCommit {
  draft: PostmortemDraft
  entry: PostmortemKnowledgeEntry | null
  supersededIds: string[]
  now: string
}

/** 一次串行提交审核结果：先写知识条目，再更新草稿状态，避免入库成功但草稿仍未记录。 */
export function commitPostmortemReview(commit: PostmortemReviewCommit): Promise<void> {
  return enqueue(async () => {
    if (commit.entry) {
      const superseded = new Set(commit.supersededIds)
      const entries = (await readAllKnowledge()).map((item) =>
        superseded.has(item.id)
          ? { ...item, status: 'superseded' as const, updatedAt: commit.now }
          : item
      )
      entries.push(commit.entry)
      await writeJsonFile(
        await knowledgePath(),
        sortKnowledge(entries).slice(0, POSTMORTEM_MAX_KNOWLEDGE)
      )
    }

    const drafts = (await readAllDrafts()).filter((item) => item.id !== commit.draft.id)
    drafts.push(commit.draft)
    await writeJsonFile(
      await draftsPath(),
      sortDrafts(drafts).slice(0, POSTMORTEM_MAX_DRAFTS)
    )
  })
}
