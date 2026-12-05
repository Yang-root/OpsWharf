import { join } from 'node:path'
import { app } from 'electron'
import type { DashboardState } from '../../shared/api'
import { sanitizeDashboardState } from '../services/dashboard.model'
import { readJsonFile, writeJsonFile } from './json-file'

interface DashboardFile {
  version: number
  widgets: unknown[]
  refreshIntervalSeconds: unknown
}

function dashboardPath(): string {
  return join(app.getPath('userData'), 'dashboard.json')
}

export async function readDashboard(): Promise<DashboardState> {
  const file = await readJsonFile<DashboardFile>(dashboardPath(), {
    version: 1,
    widgets: [],
    refreshIntervalSeconds: 0
  })
  return sanitizeDashboardState(file)
}

export async function writeDashboard(state: DashboardState): Promise<void> {
  await writeJsonFile(dashboardPath(), {
    version: 1,
    widgets: state.widgets,
    refreshIntervalSeconds: state.refreshIntervalSeconds
  })
}

let storeQueue: Promise<unknown> = Promise.resolve()

/** 仪表盘读写串行化，避免刷新、重排与删除互相覆盖。 */
export function withDashboardLock<T>(operation: () => Promise<T>): Promise<T> {
  const next = storeQueue.then(operation, operation)
  storeQueue = next.then(
    () => undefined,
    () => undefined
  )
  return next
}
