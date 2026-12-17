import { app } from 'electron'
import { join } from 'node:path'
import type { WorkflowRun } from '../../shared/api'
import { readJsonFile, writeJsonFile } from './json-file'

function path() { return join(app.getPath('userData'), 'workflow-runs.json') }

function validRun(r: WorkflowRun): boolean {
  if (!r?.id || !['check', 'release'].includes(r.mode) || !r.sshId || (r.mode === 'release' && !r.project) ||
      !Array.isArray(r.targets) || r.targets.length !== (r.dbId ? 2 : 1) ||
      r.targets[0]?.id !== r.sshId || (r.dbId && r.targets[1]?.id !== r.dbId) ||
      !Array.isArray(r.steps)) return false
  const expected = ['host', r.dbId && 'database', r.mode === 'release' && 'deployment',
    r.project && 'containers', 'report'].filter(Boolean)
  if (r.steps.length !== expected.length || r.steps.some((s, index) => s?.kind !== expected[index] ||
      !Number.isInteger(s.attempts) || s.attempts < 0 || s.attempts > 3 || typeof s.summary !== 'string')) return false
  const index = r.steps.findIndex(s => s.status !== 'succeeded')
  if (index < 0) return r.status === 'succeeded'
  const active = r.steps[index]
  if (!['running', 'failed', 'interrupted', 'waiting', 'cancelled'].includes(r.status) || active.status !== r.status ||
      (r.status === 'waiting' && active.kind !== 'deployment')) return false
  return r.steps.slice(index + 1).every(s => s.status === 'pending')
}

export async function readWorkflows(): Promise<WorkflowRun[]> {
  const file = await readJsonFile<{ version: number; runs: WorkflowRun[] }>(path(), { version: 1, runs: [] })
  if (file?.version !== 1 || !Array.isArray(file.runs) || file.runs.some(r => !validRun(r))) {
    throw new Error('任务记录损坏，请核对 workflow-runs.json')
  }
  return file.runs
}

export function writeWorkflows(runs: WorkflowRun[]) {
  return writeJsonFile(path(), { version: 1, runs })
}
