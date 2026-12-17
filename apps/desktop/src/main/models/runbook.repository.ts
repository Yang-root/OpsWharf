import { join } from 'node:path'
import { app } from 'electron'
import type { RunbookDefinition, RunbookRunDetail, RunbookRunSummary } from '../../shared/api'
import { readJsonFile, writeJsonFile } from './json-file'
import { withConfigLock } from './config-lock'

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
  if (!Array.isArray(value) || !value.every(isRunbookRunDetail)) {
    throw new Error('手册历史损坏，请检查 runbook-runs.json')
  }
  return value
}

const protectedRun = (run: RunbookRunDetail) =>
  run.status === 'running' || run.status === 'needs-review'

export async function appendRunbookRun(run: RunbookRunDetail): Promise<void> {
  await withConfigLock('runbook-runs', async () => {
    const items = (await readRunbookRuns()).filter(r => r.id !== run.id)
    if (run.status === 'running' && run.approvalSource !== 'none' && items.some(r =>
      protectedRun(r) && r.runbookId === run.runbookId && r.connectionId === run.connectionId &&
      r.approvalSource !== 'none')) throw new Error('该手册正在执行或有待核对记录，请先查看执行历史')
    let history = 0
    const next = [run, ...items].filter(r => protectedRun(r) || ++history <= MAX_RUNS)
    await writeJsonFile(runsPath(), next)
  })
}

// 启动时核对全部遗留记录，运行中只处理已停止的指定任务。此处不调用远程工具。
export async function recoverRunbooks(id?: string): Promise<void> {
  await withConfigLock('runbook-runs', async () => {
    const rows = await readRunbookRuns()
    const pending = rows.filter(r => r.status === 'running' && (id === undefined || r.id === id))
    for (const run of pending) {
      const step = run.steps.find(s => s.status === 'running')
      const unknown = step?.tool === 'service.action' || run.steps.some(s => s.uncertain)
      run.status = unknown ? 'needs-review' : 'interrupted'
      run.finishedAt = new Date().toISOString()
      if (step) {
        step.status = 'failed'
        step.uncertain = unknown
        step.error = unknown ? '未收到写操作回执，需核对实际状态' : '检查中断，未继续执行'
      }
    }
    if (pending.length) await writeJsonFile(runsPath(), rows)
  })
}

export function reviewRunbook(id: string, outcome: 'confirmed' | 'not-applied') {
  return withConfigLock('runbook-runs', async () => {
    const rows = await readRunbookRuns()
    const run = rows.find(r => r.id === id)
    if (!run || run.status !== 'needs-review' || !['confirmed', 'not-applied'].includes(outcome)) {
      throw new Error('请选择仍待核对的记录及核对结果')
    }
    run.review = { outcome, at: new Date().toISOString() }
    run.status = 'interrupted'
    await writeJsonFile(runsPath(), rows)
    return toSummary(run)
  })
}

export async function listRunbookRunSummaries(limit = 50): Promise<RunbookRunSummary[]> {
  const items = await readRunbookRuns()
  return [...items.filter(protectedRun), ...items.filter(r => !protectedRun(r))
    .slice(0, Math.max(1, Math.min(200, limit)))].map(toSummary)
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
