import { useEffect, useState } from 'react'
import type { RelationGroup } from '@shared/insights'

export function ResourceRelations({ connectionId, refreshKey }: {
  connectionId?: string
  refreshKey?: unknown
}) {
  const [open, setOpen] = useState(!connectionId)
  const [groups, setGroups] = useState<RelationGroup[] | null>(null)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [reload, setReload] = useState(0)
  const [limit, setLimit] = useState(12)
  useEffect(() => {
    if (!open) return
    let current = true
    setError('')
    setGroups(null)
    window.api.insights.relations(connectionId).then(rows => {
      if (current) setGroups(rows)
    }).catch(() => {
      if (current) setError('关系读取失败，请检查本地资源和拓扑记录。')
    })
    return () => { current = false }
  }, [connectionId, open, refreshKey, reload])

  const term = query.trim().toLowerCase()
  const visible = (groups ?? []).filter(g =>
    [g.env, g.from, g.to, ...g.entries.map(e => e.description)].join(' ').toLowerCase().includes(term))
  return <section className="rounded-2xl border border-line bg-panel shadow-[var(--app-shadow-card)] p-3 text-[12px]" data-relations>
    <div className="flex flex-wrap items-center gap-2">
      <strong>资源关系</strong>
      {open && <span className="text-muted">{visible.length} 组</span>}
      {connectionId && <button className="btn btn-secondary ml-auto" aria-expanded={open}
        onClick={() => setOpen(!open)}>{open ? '收起关系' : '查看关系'}</button>}
      {open && <button className="btn btn-ghost" onClick={() => setReload(n => n + 1)}>刷新关系</button>}
    </div>
    {open && <>
      <input className="field my-2 w-full" aria-label="搜索资源关系" value={query}
        placeholder="搜索环境、连接、服务或 Compose 项目"
        onChange={e => { setQuery(e.target.value); setLimit(12) }} />
      <p className="text-muted">人工依赖只供参考。服务拓扑可直接用于事件核查，无需重复登记。交给 Agent 时会重新检查授权。</p>
      {error ? <p role="alert" className="text-danger">{error}</p>
        : !groups ? <p>读取中…</p> : !visible.length && <p className="py-2">未找到匹配的关系。</p>}
      {visible.slice(0, limit).map(group => <div key={group.key} data-relation-group
        className="mt-2 space-y-1 break-words border-t border-line pt-2">
        <strong>{group.env} · {group.from} → {group.to}</strong>
        {group.entries.map(entry => <div key={entry.source + entry.id}>
          <span className={entry.issue ? 'text-warn' : 'text-muted'}>
            {entry.source === 'reference' ? '人工参考' : entry.agentEligible ? '服务拓扑 · 允许交接' : '服务拓扑 · 不可交接'}
          </span> · {entry.description}
          {entry.issue && <span className="text-warn"> · {entry.issue}</span>}
          <div className="select-text break-all text-muted">
            {entry.reviewedAt ? '复核于 ' + new Date(entry.reviewedAt).toLocaleString() : '未记录复核时间'}
            {' · '}{entry.revision ? '修订 ' + entry.revision : '未记录修订'}
          </div>
        </div>)}
      </div>)}
      {visible.length > limit && <button className="btn btn-secondary mt-2"
        onClick={() => setLimit(n => n + 12)}>显示更多关系</button>}
    </>}
  </section>
}
