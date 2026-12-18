import { useState } from 'react'
import type { IncidentAnalysis, IncidentDetail } from '@shared/incidents'

export function IncidentAnalysisView({ item }: { item: IncidentDetail }) {
  const [report, setReport] = useState<IncidentAnalysis>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function analyze() {
    setBusy(true)
    setError('')
    setReport(undefined)
    try {
      const result = await window.api.incidents.analyze({
        incidentId: item.id, version: item.version, connectionId: item.connectionId
      })
      if (result.ok) setReport(result.data)
      else setError(result.error)
    } catch { setError('未能读取本地证据，请刷新事件。') }
    finally { setBusy(false) }
  }

  return <section aria-label="根因分析" className="space-y-2 rounded-lg border border-line p-3 leading-5">
    <div className="flex flex-wrap items-center gap-2">
      <strong>根因分析</strong>
      <span className="text-muted">{item.connectionId ? (item.lastInvestigation ? '只读本地记录与最近取证' : '只读本地记录') : '请先绑定资源'}</span>
      {report && <button className="btn btn-ghost ml-auto h-7" onClick={() => setReport(undefined)}>收起分析</button>}
      <button className={'btn btn-secondary h-7 px-2 ' + (report ? '' : 'ml-auto')}
        disabled={!item.connectionId || busy} onClick={() => void analyze()}>
        {busy ? '分析中…' : report ? '重新分析' : '分析原因'}
      </button>
    </div>
    {error && <p role="alert" className="text-danger">{error}</p>}
    {report && <div data-analysis className="max-h-96 select-text space-y-2 overflow-auto pr-1">
      <p className="text-muted">生成于 {new Date(report.generatedAt).toLocaleString()} · {report.incidentId}</p>
      <h4 className="font-medium">已观察到的事实</h4>
      {report.facts.map((text,i) => <p key={i}>{text}</p>)}
      <h4 className="font-medium">待验证的原因</h4>
      {!report.hypotheses.length && <p className="text-muted">证据不足，暂时无法判断根因。</p>}
      {report.hypotheses.map(h => <div key={h.cause} className="space-y-1 rounded-lg bg-brand-soft/40 p-2">
        <strong>{h.cause}</strong><p className="text-muted">{h.basis}</p><p>{h.verify}</p>
      </div>)}
      {report.gaps.length > 0 && <><h4 className="font-medium">证据缺口与下一步</h4>
        {report.gaps.map(text => <p key={text}>{text}</p>)}</>}
      {report.references.length > 0 && <><h4 className="font-medium">知识库参考</h4>
        {report.references.map(text => <p key={text}>{text}</p>)}</>}
    </div>}
  </section>
}
