import { listNotes } from '../services/handover-notes.service'
import type { IpcMain } from 'electron'
import type { HandoverExportInput, HandoverGenerateInput } from '../../shared/api'
import { exportHandoverReport, generateHandoverReport } from '../services/handover.service'

export function registerHandoverController(ipc: IpcMain): void {
  ipc.handle('handover:notes', () => listNotes())
  ipc.handle('handover:generate', (_event, input?: HandoverGenerateInput) =>
    generateHandoverReport(input)
  )
  ipc.handle('handover:exportReport', (_event, input: HandoverExportInput) =>
    exportHandoverReport(input)
  )
}
