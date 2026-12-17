import { referenceIssue } from '@shared/dependency-validity'
import { useState } from 'react'
import { ResourceRelations } from './ResourceRelations'
import type { DependencyInput, Resource } from '@shared/insights'
import { card, connectionLabel, envLabels, grid, time, type InsightProps } from './presentation'

const blank: Resource = { connectionId: '', kind: 'host', name: '' }
const empty: DependencyInput = { source: blank, target: blank, basis: '' }
const kinds: Record<Resource['kind'], string> = { host: '主机', container: '容器', database: '数据库', service: '服务' }

export function DependencyPanel({ connections, data, perform }: InsightProps) {
  const [draft, setDraft] = useState(empty)
  const [history, setHistory] = useState(false)
  const targets = new Map(connections.map(row => [row.id, row]))
  const find = (id: string) => targets.get(id)
  const links = data.links.filter((row) => history || !row.removedAt)

  function resourceForm(side: 'source' | 'target') {
    const node = draft[side]
    const current = find(node.connectionId)
    const env = side === 'target' ? find(draft.source.connectionId)?.env : undefined
    function update(part: Partial<Resource>) {
      setDraft({ ...draft, [side]: { ...node, ...part } })
    }
    return (
      <div className={grid}>
        <label>{side === 'source' ? '调用方连接' : '依赖方连接'}
          <select className="field" required value={node.connectionId} onChange={(event) => {
            const connectionId = event.target.value
            update({ connectionId, kind: find(connectionId)?.type === 'ssh' ? 'host' : 'database' })
          }}>
            <option value="">选择连接</option>
            {connections.filter((row) => !env || row.env === env).map((row) =>
              <option key={row.id} value={row.id}>{connectionLabel(row)}</option>)}
          </select>
        </label>
        <label>资源类型
          <select className="field" value={node.kind}
            onChange={(event) => update({ kind: event.target.value as Resource['kind'] })}>
            {Object.entries(kinds).map(([key, name]) => <option key={key} value={key}
              disabled={current && current.type !== 'ssh' && key !== 'database'}>{name}</option>)}
          </select>
        </label>
        <label>资源名称
          <input required maxLength={80} className="field" placeholder="例如 api.service"
            value={node.name} onChange={(event) => update({ name: event.target.value })} />
        </label>
      </div>
    )
  }

  function describe(node: Resource) {
    return (find(node.connectionId)?.name ?? '已移除') + ' · ' + node.connectionId.slice(-6) +
      ' / ' + kinds[node.kind] + ' / ' + node.name
  }

  return (
    <div className="space-y-3">
      <ResourceRelations refreshKey={data.links} />
      <form className={card + ' space-y-3'} onSubmit={(event) => {
        event.preventDefault()
        void perform(async () => { await window.api.insights.link(draft); setDraft(empty) })
      }}>
        <h2 className="font-semibold">登记同环境依赖</h2>
        {resourceForm('source')}
        {resourceForm('target')}
        <div className="flex flex-wrap items-end gap-2">
          <label className="min-w-36 flex-1">依据与修订说明
            <input required maxLength={180} className="field" value={draft.basis}
              placeholder="例如部署清单版本、复核记录" onChange={(e) => setDraft({ ...draft, basis: e.target.value })} />
          </label>
          {draft.previousId && <button type="button" className="btn btn-secondary"
            onClick={() => setDraft(empty)}>取消</button>}
          <button className="btn btn-primary">{draft.previousId ? '保存修订' : '登记关系'}</button>
        </div>
        <p className="text-muted">依赖仅供参考，不会自动访问关联连接。超过 30 天未复核的关系会从分析中排除。</p>
      </form>
      <section className={card}>
        <div className="flex flex-wrap justify-between gap-2">
          <h2 className="font-semibold">维护人工依赖 · {links.length}</h2>
          <label className="flex items-center gap-1"><input type="checkbox" checked={history}
            onChange={(e) => setHistory(e.target.checked)} />包含历史</label>
        </div>
        {!links.length && <p className="pt-3 text-muted">没有已登记的资源关系。</p>}
        {links.map((link) => (
          <div key={link.id} className="mt-2 flex flex-wrap items-center gap-2 border-t border-line pt-2">
            <div className="min-w-40 flex-1 break-words">
              <strong>{envLabels[link.env]} · {describe(link.source)} → {describe(link.target)}</strong>
              <p>人工登记 · {link.basis} · {time(link.at)}</p>
              {link.removedAt ? <p className="text-muted">已归档 · {time(link.removedAt)}</p>
                : <p className="text-warn">{referenceIssue(link, targets, Date.now())}</p>}
            </div>
            {!link.removedAt && <>
              <button className="btn btn-secondary" onClick={() => setDraft({
                source: link.source, target: link.target, previousId: link.id, basis: link.basis
              })}>修订</button>
              <button className="btn btn-danger" onClick={() => {
                if (window.confirm('归档这条依赖关系？可在历史中查看。')) {
                  void perform(async () => {
                    await window.api.insights.unlink(link.id)
                    if (draft.previousId === link.id) setDraft(empty)
                  })
                }
              }}>归档</button>
            </>}
          </div>
        ))}
      </section>
    </div>
  )
}
