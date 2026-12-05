import type { IpcMain } from 'electron'
import type { ConnectionInput } from '../../shared/api'
import {
  exportConnections,
  importConnections,
  listConnections,
  pickSqliteFile,
  removeConnection,
  saveConnection,
  testConnection
} from '../services/connection.service'

export function registerConnectionController(ipc: IpcMain): void {
  ipc.handle('connections:list', () => listConnections())
  ipc.handle('connections:save', (_event, input: ConnectionInput) => saveConnection(input))
  ipc.handle('connections:remove', (_event, id: string) => removeConnection(id))
  ipc.handle('connections:test', (_event, input: ConnectionInput) => testConnection(input))
  ipc.handle('connections:pickSqliteFile', () => pickSqliteFile())
  ipc.handle('connections:exportConfig', () => exportConnections())
  ipc.handle('connections:importConfig', () => importConnections())
}
