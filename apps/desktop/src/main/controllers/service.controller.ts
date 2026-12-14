import type { IpcMain } from 'electron'
import type {
  ServiceActionExecuteInput,
  ServiceActionPrepareInput,
  ServiceLogsInput,
  ServiceStatusInput
} from '../../shared/api'
import {
  executeServiceAction,
  getServiceLogs,
  getServiceStatus,
  prepareServiceAction
} from '../services/service.service'

export function registerServiceController(ipc: IpcMain): void {
  ipc.handle('service:status', (_event, input: ServiceStatusInput) => getServiceStatus(input))
  ipc.handle('service:logs', (_event, input: ServiceLogsInput) => getServiceLogs(input))
  ipc.handle('service:prepareAction', (_event, input: ServiceActionPrepareInput) =>
    prepareServiceAction(input)
  )
  ipc.handle('service:executeAction', (_event, input: ServiceActionExecuteInput) =>
    executeServiceAction(input)
  )
}
