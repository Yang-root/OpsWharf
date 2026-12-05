import type { IpcMain } from 'electron'
import type {
  SqlObjectColumnsInput,
  SqlObjectConnectionInput,
  SqlObjectTablesInput
} from '../../shared/api'
import {
  listSqlObjectColumns,
  listSqlObjectNamespaces,
  listSqlObjectTables
} from '../services/sql-objects.service'

export function registerSqlObjectsController(ipc: IpcMain): void {
  ipc.handle('sqlObjects:namespaces', (_event, input: SqlObjectConnectionInput) =>
    listSqlObjectNamespaces(input)
  )
  ipc.handle('sqlObjects:tables', (_event, input: SqlObjectTablesInput) =>
    listSqlObjectTables(input)
  )
  ipc.handle('sqlObjects:columns', (_event, input: SqlObjectColumnsInput) =>
    listSqlObjectColumns(input)
  )
}
