import { useState } from 'react'
import { Plus } from 'lucide-react'
import type { Environment } from '@shared/api'
import { METRICS, type ChecklistInput, type CheckStatus, type InsightRule } from '@shared/insights'
import { card, connectionLabel, envLabels, grid, time, type InsightProps } from './presentation'
import { RuleEditor, defaultRule, metrics } from './RuleEditor'
import { EvidencePanel } from './EvidencePanel'

const blank: ChecklistInput = { name: '', env: 'test', rules: [defaultRule('disk')] }
const statuses: Record<CheckStatus, [string, string]> = {
  normal: ['正常', 'text-success'], abnormal: ['异常', 'text-danger'], failed: ['采集失败', 'text-warn'],
  unknown: ['未知', 'text-warn'], skipped: ['不适用', 'text-muted']
}
const expression = (rule: InsightRule) => METRICS[rule.metric].label +
  (rule.operator === 'gte' ? ' ≥ ' : ' < ') + rule.threshold

export function ChecklistPanel({ connections, data, perform }: InsightProps) {
  const [draft, setDraft] = useState(blank)
  const [selected, setSelected] = useState('')
  const [reviewer, setReviewer] = useState('')
  const [comment, setComment] = useState('')
  const [ids, setIds] = useState<string[]>([])
  const [history, setHistory] = useState(0)
  const list = data.checklists.find((row) => row.id === selected)
  const reviewed = list?.review
  const newer = data.checklists.filter((row) => row.series === list?.series && row.version > list.version)
  const published = reviewed?.approve && !newer.some((row) => row.review?.approve)
  const reports = data.reports.filter((row) => row.checklistId === selected)
  const report = reports[history]
  function choose(id: string) {
    setSelected(id)
    setIds([])
    setHistory(0)
    setComment('')
  }
  function review(approve: boolean) {
    void perform(async () => {
      await window.api.insights.review({ id: selected, reviewer, approve, comment })
      setComment('')
    })
  }
  return (
    <div className="space-y-3">
      <section className={card + ' flex flex-wrap items-center gap-2'}>
        <select className="field min-w-36 flex-1" aria-label="清单版本" value={selected}
          onChange={(e) => choose(e.target.value)}>
          <option value="">{draft.previousId ? '修订清单' : '新建清单'}</option>
          {data.checklists.map((row) => <option key={row.id} value={row.id}>
            {envLabels[row.env]} · {row.name} v{row.version} · {row.review
              ? (row.review.approve ? '已批准' : '已驳回') : '待审核'} · {time(row.createdAt)}
          </option>)}
        </select>
        <button className="btn btn-secondary" onClick={() => { setDraft(blank); choose('') }}><Plus size={14} />新建</button>
        {list && reviewed && !newer.length && <button className="btn btn-secondary" onClick={() => {
          setDraft({ previousId: list.id, name: list.name, env: list.env, rules: list.rules })
          choose('')
        }}>修订版本</button>}
      </section>
      {!list ? (
        <form className={card + ' space-y-3'} onSubmit={(event) => {
          event.preventDefault()
          void perform(async () => {
            const created = await window.api.insights.draft(draft)
            choose(created.id)
            setDraft(blank)
          })
        }}>
          <div className={grid}>
            <label>清单名称
              <input required className="field" value={draft.name} maxLength={64} placeholder="例如核心服务日检"
                onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
            </label>
            <label>适用环境
              <select className="field" value={draft.env} onChange={(e) => setDraft({
                ...draft, env: e.target.value as Environment, rules: draft.rules.map((row) => ({ ...row, exceptions: [] }))
              })}>
                {Object.entries(envLabels).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
              </select>
            </label>
          </div>
          {draft.rules.map((rule, i) =>
            <RuleEditor key={i} value={rule} connections={connections} env={draft.env}
              onChange={(value) => setDraft({ ...draft, rules: draft.rules.map((r, j) => i === j ? value : r) })}
              remove={draft.rules.length < 2 ? undefined : () =>
                setDraft({ ...draft, rules: draft.rules.filter((_, j) => i !== j) })} />)}
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn btn-secondary" disabled={draft.rules.length >= 8} onClick={() => {
              const metric = metrics.find((key) => !draft.rules.some((row) => row.metric === key))
              if (metric) setDraft({ ...draft, rules: [...draft.rules, defaultRule(metric)] })
            }}>添加检查项</button>
            <button className="btn btn-primary ml-auto">提交审核</button>
          </div>
          <p className="text-muted">最多 8 项，默认阈值仅供参考。切换环境会重置例外连接。</p>
        </form>
      ) : (
        <section className={card + ' space-y-2'}>
          <h2 className="font-semibold">{envLabels[list.env]} · {list.name} v{list.version}
            {published ? ' · 当前发布版' : reviewed?.approve ? ' · 历史版本' : ''}</h2>
          {list.rules.map((row) => <div key={row.metric} className="border-b border-line pb-2 break-words">
            {expression(row)} · {row.basis}
            <p className="text-muted">{METRICS[row.metric].template} · 例外 {row.exceptions.map((id) =>
              (connections.find((c) => c.id === id)?.name ?? '已移除') + ' ' + id.slice(-6)).join('、') || '无'}</p>
          </div>)}
          {reviewed ? <p className="text-muted">{reviewed.approve ? '批准' : '驳回'} · {reviewed.reviewer}
            {' · '}{reviewed.comment} · {time(reviewed.at)}</p> : <>
            <p>本地复核，审核人由用户填写。批准后可手动运行此版本。</p>
            <div className={grid}>
              <input aria-label="审核人" placeholder="审核人" className="field" value={reviewer} maxLength={48}
                onChange={(e) => setReviewer(e.target.value)} />
              <input aria-label="审核说明" placeholder="审核说明" className="field" value={comment} maxLength={180}
                onChange={(e) => setComment(e.target.value)} />
              <div className="flex gap-2">
                <button disabled={!reviewer.trim() || !comment.trim()} className="btn btn-secondary"
                  onClick={() => review(false)}>驳回</button>
                <button disabled={!reviewer.trim() || !comment.trim()} className="btn btn-primary"
                  onClick={() => review(true)}>批准发布</button>
              </div>
            </div>
          </>}
          {published && <>
            <h3 className="font-semibold">运行目标 · {ids.length} / 10</h3>
            <div className="max-h-48 space-y-1 overflow-y-auto">
              {connections.filter((row) => row.env === list.env).map((row) => (
                <label className="flex items-center gap-1" key={row.id}>
                  <input type="checkbox" checked={ids.includes(row.id)} disabled={!ids.includes(row.id) && ids.length >= 10}
                    onChange={(e) => setIds(e.target.checked ? [...ids, row.id] : ids.filter((id) => id !== row.id))} />
                  {connectionLabel(row)}
                </label>
              ))}
              {!connections.some((row) => row.env === list.env) && <p className="text-muted">此环境尚无连接。</p>}
            </div>
            <button className="btn btn-primary" disabled={!ids.length} onClick={() => void perform(async () => {
              await window.api.insights.run({ id: selected, connectionIds: ids })
              setHistory(0)
            })}>运行只读巡检</button>
          </>}
        </section>
      )}
      {report && list && <>
        <section className={card}>
          <label>本版本报告 · 所有清单合计保留最近 30 份
            <select className="field" value={history} onChange={(e) => setHistory(Number(e.target.value))}>
              {reports.map((row, i) => <option value={i} key={row.at}>{time(row.at)} · {row.targets.length} 个连接</option>)}
            </select>
          </label>
        </section>
        {report.targets.map((target) => (
          <section className={card + ' space-y-2'} key={target.connectionId}>
            <h3 className="font-semibold">{envLabels[target.env]} · {target.name} · {target.connectionId.slice(-6)}</h3>
            {target.results.map((row) => (
              <div className="flex flex-wrap items-center gap-2 border-t border-line pt-2" key={row.metric}>
                <div className="min-w-36 flex-1">
                  <b className={statuses[row.status][1]}>{statuses[row.status][0]}</b> · {expression(list.rules.find((r) => r.metric === row.metric)!)}
                  <p className="text-muted">{row.detail} · {time(row.at)}</p>
                </div>
                <span>实测 {row.value ?? '—'}</span>
                <span className="text-muted" title={row.previous && time(row.previous.at)}>
                  上次 {row.previous ? statuses[row.previous.status][0] + ' · ' + (row.previous.value ?? '—') : '无记录'}
                </span>
              </div>
            ))}
            <EvidencePanel context={target.context} />
          </section>
        ))}
      </>}
    </div>
  )
}
