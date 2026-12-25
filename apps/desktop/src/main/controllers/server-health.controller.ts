import type { IpcMain } from 'electron'
import type {
  ServerHealthCancelInput,
  ServerHealthHistoryInput,
  ServerHealthSnapshotInput
} from '../../shared/api'
import { maskSensitive } from '../ai/mask'
import {
  cancelServerHealthByOwner,
  collectServerHealth,
  getServerHealthHistory
} from '../services/server-health.service'

function toSafeMessage(error: unknown): Error {
  if (error instanceof Error && error.name === 'AbortError') {
    const err = new Error('服务器状态采集已取消')
    err.name = 'AbortError'
    return err
  }
  const raw = error instanceof Error ? error.message : String(error)
  return new Error(maskSensitive(raw).slice(0, 240) || '服务器状态采集失败')
}

export function registerServerHealthController(ipc: IpcMain): void {
  ipc.handle('serverHealth:snapshot', async (event, input: ServerHealthSnapshotInput) => {
    try {
      return await collectServerHealth(input, { ownerId: `win:${event.sender.id}` })
    } catch (error) {
      throw toSafeMessage(error)
    }
  })

  ipc.handle('serverHealth:history', async (_event, input: ServerHealthHistoryInput) => {
    try {
      return await getServerHealthHistory(input)
    } catch (error) {
      throw toSafeMessage(error)
    }
  })

  ipc.handle('serverHealth:cancel', async (event, input: ServerHealthCancelInput) => {
    try {
      cancelServerHealthByOwner(`win:${event.sender.id}`, input)
    } catch (error) {
      throw toSafeMessage(error)
    }
  })
}
