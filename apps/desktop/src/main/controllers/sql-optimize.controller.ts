import type { IpcMain } from 'electron'
import type { SqlExplainCompareInput, SqlExplainInput } from '../../shared/api'
import { compareSqlPlans, explainSql } from '../services/sql-optimize.service'

export function registerSqlOptimizeController(ipc: IpcMain): void {
  ipc.handle('sqlOptimize:explain', (_event, input: SqlExplainInput) => explainSql(input))
  ipc.handle('sqlOptimize:compare', (_event, input: SqlExplainCompareInput) =>
    compareSqlPlans(input)
  )
}
