import { join } from 'node:path'
import { app } from 'electron'
import type { RunbookDefinition, RunbookRunDetail, RunbookRunSummary } from '../../shared/api'
import { readJsonFile, writeJsonFile } from './json-file'

const MAX_VERSIONS = 5
const MAX_RUNS = 200

function runbooksPath(): string {
  return join(app.getPath('userData'), 'runbooks.json')
}

function runsPath(): string {
  return join(app.getPath('userData'), 'runbook-runs.json')
}

export async function readCustomRunbooks(): Promise<RunbookDefinition[]> {
  const value = await readJsonFile<unknown>(runbooksPath(), [])
  if (!Array.isArray(value)) return []
  return value.filter(isRunbookDefinition)
}

export async function writeCustomRunbooks(items: RunbookDefinition[]): Promise<void> {
  await writeJsonFile(runbooksPath(), items)
}

export async function appendRunbookVersion(
  definition: RunbookDefinition
): Promise<RunbookDefinition> {
  const items = await readCustomRunbooks()
  const next = [definition, ...items]
  const sameId = next.filter((item) => item.id === definition.id)
  const keep = new Set(
    sameId
      .sort((a, b) => b.version - a.version)
      .slice(0, MAX_VERSIONS)
      .map((item) => item.version)
  )
  await writeCustomRunbooks(next.filter((item) => item.id !== definition.id || keep.has(item.version)))
  return definition
}

export async function removeRunbookVersions(id: string): Promise<void> {
  const items = await readCustomRunbooks()
  await writeCustomRunbooks(items.filter((item) => item.id !== id))
}

export async function readRunbookRuns(): Promise<RunbookRunDetail[]> {
  const value = await readJsonFile<unknown>(runsPath(), [])
  if (!Array.isArray(value)) return []
  return value.filter(isRunbookRunDetail)
}

export async function appendRunbookRun(run: RunbookRunDetail): Promise<void> {
  const items = await readRunbookRuns()
  await writeJsonFile(runsPath(), [run, ...items].slice(0, MAX_RUNS))
}

export async function listRunbookRunSummaries(limit = 50): Promise<RunbookRunSummary[]> {
  const items = await readRunbookRuns()
  return items.slice(0, Math.max(1, Math.min(200, limit))).map(toSummary)
}

export async function getRunbookRunDetail(runId: string): Promise<RunbookRunDetail> {
  const items = await readRunbookRuns()
  const run = items.find((item) => item.id === runId)
  if (!run) throw new Error('执行记录不存在')
  return run
}

function toSummary(run: RunbookRunDetail): RunbookRunSummary {
  const { values: _values, ...summary } = run
  return summary
}

function isRunbookDefinition(value: unknown): value is RunbookDefinition {
  if (!value || typeof value !== 'object') return false
  const item = value as Partial<RunbookDefinition>
  return (
    typeof item.id === 'string' &&
    typeof item.name === 'string' &&
    typeof item.version === 'number' &&
    Array.isArray(item.parameters) &&
    Array.isArray(item.steps)
  )
}

function isRunbookRunDetail(value: unknown): value is RunbookRunDetail {
  if (!value || typeof value !== 'object') return false
  const item = value as Partial<RunbookRunDetail>
  return (
    typeof item.id === 'string' &&
    typeof item.runbookId === 'string' &&
    typeof item.connectionId === 'string' &&
    Array.isArray(item.steps) &&
    typeof item.startedAt === 'string'
  )
}
