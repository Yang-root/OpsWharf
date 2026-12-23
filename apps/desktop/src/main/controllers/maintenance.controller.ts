import type { IpcMain } from 'electron'
import type { MaintenanceResult } from '../../shared/maintenance'
import { readMaintenance } from '../models/maintenance.repository'
import { MaintenanceError, validateLease, validateRequest } from '../services/maintenance.model'
import { withMaintenance, exportMaintenance, runMaintenance, updateLease } from '../services/maintenance.service'

export function registerMaintenanceController(ipc: IpcMain): void {

  async function dispatch<T>(task: () => Promise<T>, exclusive = true): Promise<MaintenanceResult<T>> {
    try {
      return { ok: true, data: exclusive ? await withMaintenance(task) : await task() }
    } catch (error) {
      return { ok: false, error: error instanceof MaintenanceError ? error.message : '操作失败，请检查本地记录、文件及访问权限' }
    }
  }

  ipc.handle('maintenance:state', () => dispatch(readMaintenance, false))
  ipc.handle('maintenance:run', (_event, input: unknown) => dispatch(() => runMaintenance(validateRequest(input))))
  ipc.handle('maintenance:lease', (_event, input: unknown) => dispatch(() => updateLease(validateLease(input))))
  ipc.handle('maintenance:export', (_event, id: unknown) => dispatch(() => exportMaintenance(id)))
}
