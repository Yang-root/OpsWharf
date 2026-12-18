import type { DiagnosisReport, InspectionReport } from '@shared/api'
import { reportOutcome, reportProgress, type TaskProgress } from '@shared/task-progress'
import { confirmAction } from '../../lib/feedback'
import type { ReportSession } from '../../stores/report-session'

export function ProgressLine({ value, live = false, outcome = false, unit = '步' }: {
  value: TaskProgress
  live?: boolean
  outcome?: boolean
  unit?: string
}) {
  const { total, processed, failed, warnings, skipped, uncertain } = value
  const tone = !processed ? 'text-muted' : uncertain ? 'text-warn' : failed ? 'text-danger' : warnings || skipped ? 'text-warn' : 'text-success'
  return <div className="my-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-muted tabular-nums"
    role="status" aria-label="执行进度">
    {live && <span className="text-brand">执行中</span>}
    {outcome && <span className={tone}>{reportOutcome(value)}</span>}
    <span>已处理 {processed}{total !== null && `/${total}`} {unit}</span>
    {total !== null && total > 0 && live &&
      <progress className="h-1.5 w-24 accent-brand" aria-label="已处理" max={total} value={processed} />}
    {failed > 0 && <span className="text-danger">失败 {failed}</span>}
    {uncertain > 0 && <span className="text-warn">待核对 {uncertain}</span>}
    {value.reviewed > 0 && <span>已核对 {value.reviewed}</span>}
    {warnings > 0 && <span className="text-warn">提示 {warnings}</span>}
    {skipped > 0 && <span>跳过 {skipped}</span>}
  </div>
}

type Report = InspectionReport | DiagnosisReport

function caption(item: Report) {
  const inspection = 'items' in item
  const title = inspection ? item.templateName : item.playbookName
  const targets = inspection ? item.items : item.targets
  return [new Date(item.startedAt).toLocaleString(), title, targets.map(t => t.name).join('、'),
    reportOutcome(reportProgress(item))].join(' · ')
}

export function ReportControls<R extends Report>({ session, unit }: {
  session: ReportSession<R>
  unit: string
}) {
  const { running, progress, history, report, openReport, clearHistory } = session
  if (running) return progress ? <ProgressLine value={progress} live unit={unit} /> :
    <p role="status" className="my-2 text-[12px] text-muted">正在核对执行目标…</p>
  if (!history.length) return null
  const clear = async () => {
    if (await confirmAction({ title: '清空本页报告？', message: '清除当前窗口中本页的所有报告。已导出的文件会保留。',
      confirmLabel: '清空报告', danger: true })) clearHistory()
  }
  return <div className="my-2 min-w-0 text-[12px]">
    <div className="flex items-center gap-2">
      <span className="shrink-0 text-muted">本次会话 · {history.length}/5</span>
      <select className="min-w-0 flex-1 truncate rounded-lg border border-line bg-panel px-2 py-1.5"
        aria-label="报告历史" value={report ? history.indexOf(report) : -1}
        onChange={e => openReport(Number(e.target.value))}>
        <option value={-1} disabled>查看之前的报告</option>
        {history.map((item, i) => <option key={i} value={i}>{caption(item)}</option>)}
      </select>
      <button className="btn btn-ghost shrink-0" onClick={() => void clear()}>清空报告</button>
    </div>
    {report && <ProgressLine value={reportProgress(report)} outcome unit={unit} />}
  </div>
}
