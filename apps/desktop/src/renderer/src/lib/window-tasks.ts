import type { DiagnosisReport, InspectionReport } from '../../../shared/api'
import { reportOutcome, reportProgress } from '../../../shared/task-progress'
import type { TaskRow } from '../../../shared/task-history'

const ids = new WeakMap<InspectionReport, string>()

export function windowTask(report: InspectionReport | DiagnosisReport): TaskRow {
  const inspection = 'items' in report
  const counts = reportProgress(report)
  const id = inspection ? ids.get(report) ?? crypto.randomUUID() : report.id
  if (inspection) ids.set(report, id)
  return {
    id, source: inspection ? 'inspection' : 'diagnosis',
    title: inspection ? report.templateName : report.playbookName,
    targets: (inspection ? report.items : report.targets).map(t => t.name),
    at: report.startedAt, state: reportOutcome(counts),
    category: counts.failed ? 'failed' : counts.skipped === counts.processed ? 'stopped' : 'finished',
    progress: { processed: counts.processed, total: counts.total }
  }
}
