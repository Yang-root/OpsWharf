import { progressTo } from './task-progress'
import { reviewRunbook } from '../models/runbook.repository'
import type { IpcMain } from 'electron'
import type { RunbookInput, RunbookRunInput } from '../../shared/api'
import {
  getRunbook,
  getRunbookRun,
  listRunbookRuns,
  listRunbooks,
  removeRunbook,
  runRunbook,
  saveRunbook
} from '../services/runbook.service'

function assertId(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error('手册 ID 不能为空')
  return value.trim()
}

export function registerRunbookController(ipc: IpcMain): void {
  ipc.handle('runbooks:list', () => listRunbooks())
  ipc.handle('runbooks:detail', (_event, id: unknown, version?: number) =>
    getRunbook(assertId(id), version)
  )
  ipc.handle('runbooks:save', (_event, input: RunbookInput) => saveRunbook(input))
  ipc.handle('runbooks:remove', (_event, id: unknown) => removeRunbook(assertId(id)))
  ipc.handle('runbooks:run', (event, input: RunbookRunInput, request?: unknown) =>
    runRunbook(input, {}, progressTo(event, request)))
  ipc.handle('runbooks:runs', (_event, limit?: number) => listRunbookRuns(limit))
  ipc.handle('runbooks:review', (_event, id: string, outcome: 'confirmed' | 'not-applied') =>
    reviewRunbook(assertId(id), outcome))
  ipc.handle('runbooks:runDetail', (_event, runId: unknown) => getRunbookRun(assertId(runId)))
}
