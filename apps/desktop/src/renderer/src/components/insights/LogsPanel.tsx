import { useState } from 'react'
import { Search } from 'lucide-react'
import type { LogInput, LogReport } from '@shared/insights'
import { EvidencePanel } from './EvidencePanel'
import { card, connectionLabel, grid, type InsightProps } from './presentation'

const placeholder = [
  '2026-01-01T08:00:00+08:00 instance=api-1 ERROR requestId=42 timeout',
  '2026-01-01T08:17:00+08:00 instance=api-2 ERROR requestId=57 timeout'
].join('\n')

export function LogsPanel({ connections, perform }: InsightProps) {
  const [source, setSource] = useState<LogInput['source']>('paste')
  const [unit, setUnit] = useState('')
  const [connectionId, setConnection] = useState('')
  const [minutes, setMinutes] = useState(15)
  const [text, setText] = useState('')
  const [end, setEnd] = useState('')
  const [report, setReport] = useState<LogReport>()
  const [filter, setFilter] = useState('')
  const [onlyErrors, setOnlyErrors] = useState(false)
  const patterns = report?.patterns.filter((item) => (!onlyErrors || item.error) &&
    item.pattern.toLowerCase().includes(filter.trim().toLowerCase())) ?? []

  function analyze() {
    setReport(undefined)
    setFilter('')
    setOnlyErrors(false)
    void perform(async () => {
      const input = source === 'paste'
        ? { source, minutes, unit, text, end: end.trim() || undefined }
        : { source, minutes, unit, connectionId }
      setReport(await window.api.insights.logs(input))
    }, false)
  }

  return (
    <div className="space-y-3">
      <form className={card + ' space-y-3'} onChange={() => setReport(undefined)}
        onSubmit={(event) => { event.preventDefault(); analyze() }}>
        <div className={grid}>
          <label>来源
            <select className="field" value={source} onChange={(e) => setSource(e.target.value as LogInput['source'])}>
              <option value="paste">粘贴日志 · 离线</option>
              <option value="journal">SSH · systemd journal</option>
            </select>
          </label>
          {source === 'journal' && <label>SSH 连接
            <select required className="field" value={connectionId} onChange={(e) => setConnection(e.target.value)}>
              <option value="">选择连接</option>
              {connections.filter((c) => c.type === 'ssh').map((c) =>
                <option key={c.id} value={c.id}>{connectionLabel(c)}</option>)}
            </select>
          </label>}
          <label>{source === 'paste' ? '服务或样本名称' : '服务单元'}
            <input required maxLength={120} className="field" placeholder="api.service"
              value={unit} onChange={(e) => setUnit(e.target.value)} />
          </label>
          <label>对比窗口
            <select className="field" value={minutes} onChange={(e) => setMinutes(Number(e.target.value))}>
              {[5, 15, 30, 60, 360, 720].map((n) => <option key={n} value={n}>{n} 分钟 × 2</option>)}
            </select>
          </label>
          {source === 'paste' && <label>截止时间（可选）
            <input className="field" placeholder="默认最新一条的时间" value={end} onChange={(e) => setEnd(e.target.value)} />
          </label>}
        </div>
        {source === 'paste' && (
          <label className="block">
            带时区的 ISO 时间戳或逐行 JSON · 最多 262,144 字符
            <textarea required className="field mt-1 h-32 resize-y py-2 font-mono" spellCheck={false}
              value={text} placeholder={placeholder} onChange={(e) => setText(e.target.value)} />
          </label>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <span className="flex-1 text-muted">
            {source === 'paste' ? '仅本次查看，不保存样本或调用模型。' : '仅读取指定服务的最近 2,000 条记录，输出上限 256 Ki 字符。'}
          </span>
          {source === 'paste' && <button type="button" className="btn btn-secondary"
            onClick={() => { setReport(undefined); setText(''); setEnd(''); setUnit('') }}>清空样本</button>}
          <button className="btn btn-primary"><Search size={14} />{source === 'paste' ? '分析样本' : '读取并分析'}</button>
        </div>
      </form>
      {report && <>
        <section className={card + ' space-y-2'}>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-semibold">{report.unit} · {report.source}</h2>
            <span className="ml-auto text-muted">采集于 {report.at}</span>
          </div>
          <p className="font-mono text-muted">UTC · {report.start} → {report.middle} → {report.end}</p>
          <div className="flex flex-wrap gap-x-4">
            <span>上一窗口 <b>{report.previous}</b></span>
            <span>当前窗口 <b>{report.current}</b></span>
            <span className="text-muted">窗口外 {report.outside} 条 · 跳过 {report.skippedLines} 行</span>
            {report.truncated && <span className="text-warn">部分截断</span>}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <input value={filter} className="field max-w-xs" onChange={(e) => setFilter(e.target.value)}
              aria-label="筛选日志模式" placeholder="筛选日志模式" />
            <label className="flex items-center gap-1"><input type="checkbox" checked={onlyErrors}
              onChange={(e) => setOnlyErrors(e.target.checked)} />只看错误关键词</label>
          </div>
          {!patterns.length && <p className="py-3 text-muted">无匹配模式，请检查时间格式和筛选条件。</p>}
          {patterns.map((item) => (
            <details key={item.pattern} className="border-t border-line pt-2">
              <summary className="cursor-pointer break-all">
                <span className="mr-2 inline-block font-mono text-muted">
                  {item.previous} → {item.current}
                  {report.previous && !report.truncated
                    ? ' (' + (item.current > item.previous ? '+' : '') + (item.current - item.previous) + ')' : ''}
                </span>
                <span className={item.error ? 'text-warn' : 'text-ink'}>{item.pattern}</span>
              </summary>
              <p className="my-1 text-muted">首次 {item.first} · 最近 {item.last} · 实例或来源 {item.instances.join('、')}</p>
              <p className="text-muted">第 {item.line} 行起 · 脱敏样本</p>
              <pre className="rounded-md bg-panel-soft p-2 break-all whitespace-pre-wrap">{item.sample}</pre>
            </details>
          ))}
        </section>
        <EvidencePanel context={report.context} />
      </>}
    </div>
  )
}
