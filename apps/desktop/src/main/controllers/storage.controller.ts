import type { IpcMain } from 'electron'
import type {
  StorageCleanupExecuteInput,
  StorageCleanupPrepareInput,
  StorageScanInput
} from '../../shared/api'
import {
  executeStorageCleanup,
  prepareStorageCleanup,
  scanStorage
} from '../services/storage-governance.service'

export function registerStorageController(ipc: IpcMain): void {
  ipc.handle('storage:scan', (_event, input: StorageScanInput) => scanStorage(input))
  ipc.handle('storage:prepareCleanup', (_event, input: StorageCleanupPrepareInput) =>
    prepareStorageCleanup(input, { origin: 'ui' })
  )
  ipc.handle('storage:executeCleanup', (_event, input: StorageCleanupExecuteInput) =>
    executeStorageCleanup(input)
  )
}
