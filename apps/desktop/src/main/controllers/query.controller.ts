import type { IpcMain } from 'electron'
import type {
  BatchMysqlInput,
  ExportAllInput,
  ExportCsvInput,
  ExportResultInput,
  QueryImpactInput,
  QueryInput,
  QueryPageInput,
  QueryWriteInput
} from '../../shared/api'
import {
  exportAll,
  exportCsv,
  exportResult,
  planQuery,
  runBatchQuery,
  runQuery,
  runQueryPage,
  runWriteQuery
} from '../services/query.service'

export function registerQueryController(ipc: IpcMain): void {
  ipc.handle('query:run', (_event, input: QueryInput) => runQuery(input))
  ipc.handle('query:page', (_event, input: QueryPageInput) => runQueryPage(input))
  ipc.handle('query:impact', (_event, input: QueryImpactInput) => planQuery(input))
  ipc.handle('query:write', (_event, input: QueryWriteInput) => runWriteQuery(input))
  ipc.handle('query:batch', (_event, input: BatchMysqlInput) => runBatchQuery(input))
  ipc.handle('query:exportCsv', (_event, input: ExportCsvInput) => exportCsv(input))
  ipc.handle('query:exportResult', (_event, input: ExportResultInput) => exportResult(input))
  ipc.handle('query:exportAll', (_event, input: ExportAllInput) => exportAll(input))
}
