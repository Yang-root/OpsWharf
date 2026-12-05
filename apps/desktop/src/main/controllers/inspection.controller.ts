import type { IpcMain } from 'electron'
import type { InspectionExportInput, InspectionRunInput } from '../../shared/api'
import {
  exportInspectionReport,
  getInspectionTemplates,
  runInspection
} from '../services/inspection.service'

export function registerInspectionController(ipc: IpcMain): void {
  ipc.handle('inspection:templates', () => getInspectionTemplates())
  ipc.handle('inspection:run', (_event, input: InspectionRunInput) => runInspection(input))
  ipc.handle('inspection:exportReport', (_event, input: InspectionExportInput) =>
    exportInspectionReport(input)
  )
}
