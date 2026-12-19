import type { FaultEvidenceItem } from '@shared/api'
import type { InvestigationHostCheck } from '@shared/incidents'
import { countProgress } from '@shared/task-progress'
import { ProgressLine } from '../common/TaskProgress'
import { EvidencePanel } from './EvidencePanel'

export type HostCheck = NonNullable<FaultEvidenceItem['hostCheck']>

const status = { ok: '正常', warn: '需关注', error: '采集失败', skipped: '跳过' }
const severity = { critical: '严重', warning: '警告', info: '提示' }

export function formatTime(value: string) {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString()
}

export function partialHostCheck(check: HostCheck | InvestigationHostCheck) {
  return check.steps.some(step => step.status === 'error' || step.status === 'skipped')
}

export function HostCheckDetail({ check }: { check: HostCheck | InvestigationHostCheck }) {
  return <>
    <ProgressLine value={countProgress(check.steps)} outcome />
    {check.findings.map((finding, index) => <p key={index}
      className={finding.severity === 'critical' ? 'text-danger'
        : finding.severity === 'warning' ? 'text-warn' : 'text-muted'}>
      {severity[finding.severity]} · {finding.title}
    </p>)}
    {check.steps.map((step, index) => <div key={index}
      className="mt-2 flex flex-wrap gap-x-2 border-t border-line pt-2">
      <span className="font-medium">{step.title}</span>
      <span className={step.status === 'error' ? 'text-danger' : step.status === 'ok' ? 'text-success' : 'text-warn'}>
        {status[step.status]}
      </span>
      <span className="min-w-0 break-words text-muted">{step.summary}</span>
      {step.error && <span className="w-full break-words text-danger">{step.error}</span>}
    </div>)}
  </>
}

export function LogAnalysisDetail({ logs }: { logs: NonNullable<FaultEvidenceItem['logAnalysis']> }) {
  return <>
    <div className="flex flex-wrap gap-x-4 gap-y-1 tabular-nums">
      <span>覆盖 {formatTime(logs.start)} ~ {formatTime(logs.end)}</span>
      <span>最近 5 分钟 · {logs.current} 条</span>
      <span>此前 5 分钟 · {logs.previous} 条</span>
      {logs.outside > 0 && <span className="text-muted">窗口外 {logs.outside} 条</span>}
      {logs.skippedLines > 0 && <span className="text-warn">无法解析 {logs.skippedLines} 行</span>}
      {logs.truncated && <span className="text-warn">样本已截断</span>}
    </div>
    <p className="text-muted">按采集时刻比较两段各 5 分钟窗口，仅统计带有效时区时间戳的记录；无错误样本不推定服务健康。</p>
    <EvidencePanel context={logs.context} />
  </>
}
