import type {
  DiagnosisReport, DiagnosisStepStatus, FaultTimelineStep, InspectionReport,
  RunbookRunSummary, RunbookStepResult, WorkflowRun, WorkflowStep
} from './api'

export interface TaskProgress {
  total: number | null
  processed: number
  failed: number
  skipped: number
  warnings: number
  uncertain: number
  reviewed: number
}

export type ProgressListener = (progress: TaskProgress) => void

type Unit = { ok: boolean } | {
  status: DiagnosisStepStatus | RunbookStepResult['status'] | WorkflowStep['status'] | FaultTimelineStep['status']
  uncertain?: boolean
}

/** 只统计已返回的步骤，失败、跳过、结果待核对均不算成功。 */
export function countProgress(units: readonly Unit[], total: number | null = units.length): TaskProgress {
  const counts: TaskProgress = {
    total: total !== null && Number.isSafeInteger(total) && total >= units.length ? total : null,
    processed: 0, failed: 0, skipped: 0, warnings: 0, uncertain: 0, reviewed: 0
  }
  for (const unit of units) {
    if ('ok' in unit) {
      if (!unit.ok) counts.failed++
    } else if (unit.uncertain) {
      counts.uncertain++
    } else {
      switch (unit.status) {
        case 'failed': case 'error': counts.failed++; break
        case 'skipped': counts.skipped++; break
        case 'warn': counts.warnings++; break
        case 'ok': case 'succeeded': break
        default: continue
      }
    }
    counts.processed++
  }
  return counts
}

export const taskLabels = {
  pending: '未开始', running: '执行中', waiting: '待关联部署', succeeded: '已完成',
  failed: '执行失败', interrupted: '已中断', cancelled: '已停止', 'needs-review': '待人工核对'
} as const

export function recordProgress(run: RunbookRunSummary | WorkflowRun) {
  if ('runbookId' in run) {
    const counts = countProgress(run.steps, run.plannedSteps ?? null)
    if (run.review) {
      counts.reviewed = counts.uncertain
      counts.uncertain = 0
    }
    return counts
  }
  return countProgress(run.steps)
}

export function reportProgress(report: InspectionReport | DiagnosisReport) {
  return countProgress('items' in report ? report.items : report.steps)
}

export function reportOutcome(p: TaskProgress) {
  if (!p.processed || p.processed === p.skipped) return '未执行'
  if (p.failed && p.failed + p.skipped === p.processed) return '执行失败'
  if (p.failed || p.skipped) return '部分完成'
  return p.warnings ? '已完成，需关注' : '已完成'
}
