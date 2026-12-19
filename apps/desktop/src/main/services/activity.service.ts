import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app } from 'electron'
import type { ActivitySummary } from '../../shared/api'
import { buildActivitySummary } from './activity.model'

function userDataPath(name: string): string {
  return join(app.getPath('userData'), name)
}

async function readText(name: string): Promise<string | null> {
  try {
    return await readFile(userDataPath(name), 'utf8')
  } catch {
    // 记录文件不存在或不可读时按无记录处理
    return null
  }
}

function parseJson(text: string | null): unknown {
  if (!text) return null
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

function parseJsonLines(text: string | null): unknown[] {
  if (!text) return []
  const items: unknown[] = []
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      items.push(JSON.parse(trimmed))
    } catch {
      // 跳过损坏行，不影响其余记录
    }
  }
  return items
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

/** 从现有持久化记录实时聚合；写入新记录后下次调用即生效。 */
export async function getActivitySummary(): Promise<ActivitySummary> {
  const [auditText, scheduledText, deploymentsText, runbooksText, scriptsText] =
    await Promise.all([
      readText('ai-audit.jsonl'),
      readText('scheduled-task-runs.json'),
      readText('deployments.json'),
      readText('runbook-runs.json'),
      readText('script-runs.jsonl')
    ])

  const scheduledStore = parseJson(scheduledText)
  const scheduledRuns =
    scheduledStore && typeof scheduledStore === 'object'
      ? (scheduledStore as { runs?: unknown }).runs
      : null

  return buildActivitySummary({
    audit: parseJsonLines(auditText),
    scheduledRuns: asArray(scheduledRuns),
    deployments: asArray(parseJson(deploymentsText)),
    runbookRuns: asArray(parseJson(runbooksText)),
    scriptRuns: parseJsonLines(scriptsText)
  })
}