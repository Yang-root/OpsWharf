import { progressTo } from './task-progress'
import type { IpcMain } from 'electron'
import type { DiagnosisRunInput } from '../../shared/api'
import { listDiagnosisPlaybooks, runDiagnosis } from '../services/diagnosis.service'

export function registerDiagnosisController(ipc: IpcMain): void {
  ipc.handle('diagnosis:playbooks', () => listDiagnosisPlaybooks())
  ipc.handle('diagnosis:run', (event, input: DiagnosisRunInput, request?: unknown) =>
    runDiagnosis(input, progressTo(event, request)))
}
