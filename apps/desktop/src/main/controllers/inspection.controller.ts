import { progressTo } from './task-progress'
import type { IpcMain } from 'electron'
import type { InspectionExportInput, InspectionRunInput } from '../../shared/api'
import { appendAiAudit, summarizeAuditArgs } from '../ai/audit'
import {
  exportInspectionReport,
  getInspectionTemplates,
  runInspection
} from '../services/inspection.service'

export function registerInspectionController(ipc: IpcMain): void {
  ipc.handle('inspection:templates', () => getInspectionTemplates())
  ipc.handle('inspection:run', async (event, input: InspectionRunInput, request?: unknown) => {
    const report = await runInspection(input, undefined, progressTo(event, request))
    // 手动巡检不经过 AI 审计，补记一条执行记录供活跃度统计使用
    await appendAiAudit({
      at: report.startedAt || new Date().toISOString(),
      source: 'user',
      tool: 'ops_inspection_run',
      connectionId: input.connectionIds[0],
      status: report.failureCount > 0 && report.successCount === 0 ? 'error' : 'ok',
      durationMs: report.durationMs,
      args: summarizeAuditArgs({
        templateId: input.templateId,
        connectionIds: input.connectionIds
      })
    })
    return report
  })
  ipc.handle('inspection:exportReport', (_event, input: InspectionExportInput) =>
    exportInspectionReport(input)
  )
}
