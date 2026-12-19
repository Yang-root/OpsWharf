import { ProgressLine } from '../common/TaskProgress'
import { recordProgress } from '@shared/task-progress'
import type { RunbookRunSummary, WorkflowRun } from '@shared/api'

export function executionRecord(run: RunbookRunSummary | WorkflowRun) {
  if ('runbookId' in run) {
    return {
      id: run.id, target: run.connectionName, startedAt: run.startedAt,
      approval: run.approvalSource === 'agent' ? 'Agent 请求，用户批准'
        : run.approvalSource === 'ui' ? '工作台确认'
        : run.approvalSource === 'none' ? '只读' : '未记录审批来源'
    }
  }
  const receipt = run.steps.find(step => step.kind === 'deployment')?.receipt
  return {
    id: run.id, target: run.targets.map(t => t.name).join(' / '), startedAt: run.createdAt,
    approval: receipt?.approvalId ? '部署审批 ' + receipt.approvalId
      : run.mode === 'release' ? '暂无部署审批编号' : '只读'
  }
}

export function ExecutionRecord({ run }: { run: RunbookRunSummary | WorkflowRun }) {
  const record = executionRecord(run)
  return <div className="my-2 break-all text-[12px] leading-5 text-muted">
    <ProgressLine value={recordProgress(run)} live={run.status === 'running'} />
    <div>{record.target} · {new Date(record.startedAt).toLocaleString()}</div>
    <div className="select-text">运行编号 {record.id} · {record.approval}</div>
  </div>
}
