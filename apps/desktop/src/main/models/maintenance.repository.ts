import { join } from 'node:path'
import { app } from 'electron'
import type { MaintenanceState } from '../../shared/maintenance'
import { readJsonFile, writeJsonFile } from './json-file'

export function maintenanceDirectory(): string {
  return join(app.getPath('userData'), 'maintenance')
}

function statePath(): string {
  return join(maintenanceDirectory(), 'maintenance.json')
}

export async function readMaintenance(): Promise<MaintenanceState> {
  const state = await readJsonFile<MaintenanceState & { version: number }>(
    statePath(), { version: 1, reports: [], leases: [] }
  )
  if (state?.version !== 1 || !Array.isArray(state.reports) || !Array.isArray(state.leases)) {
    throw new Error('专项运维记录文件版本不匹配或已损坏')
  }
  return { reports: state.reports, leases: state.leases }
}

export async function writeMaintenance(state: MaintenanceState): Promise<void> {
  await writeJsonFile(statePath(), { version: 1, reports: state.reports.slice(0, 60), leases: state.leases })
}
