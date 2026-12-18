import { progressTo } from './task-progress'
import type { IpcMain } from 'electron'
import type { InspectionExportInput, InspectionRunInput } from '../../shared/api'
import {
  exportInspectionReport,
  getInspectionTemplates,
  runInspection
} from '../services/inspection.service'

export function registerInspectionController(ipc: IpcMain): void {
  ipc.handle('inspection:templates', () => getInspectionTemplates())
  ipc.handle('inspection:run', (event, input: InspectionRunInput, request?: unknown) =>
    runInspection(input, undefined, progressTo(event, request)))
  ipc.handle('inspection:exportReport', (_event, input: InspectionExportInput) =>
    exportInspectionReport(input)
  )
}
