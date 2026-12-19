import { useState } from 'react'
import type { AgentTaskScope, ConnectionSummary } from '@shared/api'
import { resolveTargets, selectTarget, targetSelected } from './task-targets'

type Targets = AgentTaskScope['targets']
const button = 'btn btn-secondary h-7 px-2 text-[12px]'
export function TaskScopePicker({ scope, items, disabled, open, changeOpen, apply }: {
  scope: AgentTaskScope
  items: ConnectionSummary[]
  disabled: boolean
  open: boolean
  changeOpen: (value: boolean) => void
  apply: (targets: Targets) => void
}) {
  const [targets, setTargets] = useState<Targets>([])
  const [query, setQuery] = useState('')
  const selected = resolveTargets(scope.targets, items)
  const choices = items.filter(c => [c.name,c.env,c.type,c.group].join(' ').toLowerCase().includes(query.trim().toLowerCase()))
  return <fieldset data-task-scope disabled={disabled}
    className="min-w-0 shrink-0 space-y-1.5 border-b border-line bg-panel-soft/40 px-3 py-2 text-[12px]">
    <div className="flex flex-wrap items-center gap-1.5">
      <strong>任务范围</strong>
      <span className="text-muted">{selected.length ? selected.length + ' 个连接' : '未授权连接'}</span>
      {!open && <button className={button + ' ml-auto'} onClick={() => {
        setTargets(scope.targets.filter(t => items.some(c => c.id === t.id && c.updatedAt === t.updatedAt)))
        setQuery('')
        changeOpen(true)
      }}>选择范围</button>}
      {!!selected.length && !open && <button className={button} onClick={() => apply([])}>清空范围</button>}
    </div>
    {scope.incident && <p title={scope.incident.incidentId} className="text-brand">
      事件 {scope.incident.incidentId.slice(0,8)} · 版本 {scope.incident.version}
      {scope.incident.topologyId ? ' · 服务拓扑' : ''} · 手动改选将解除关联
    </p>}
    {open ? <>
      <input aria-label="筛选任务连接" className="field w-full" placeholder="搜索连接、环境、类型或分组"
        value={query} onChange={e => setQuery(e.target.value)} />
      <div className="max-h-[22vh] overflow-auto">
        {!choices.length && <p className="text-muted">暂无匹配连接</p>}
        {choices.map(c => <label key={c.id} className="flex cursor-pointer items-center gap-2 rounded px-1 py-1.5 hover:bg-brand-soft">
          <input type="checkbox" data-target-id={c.id} checked={targetSelected(targets,c)}
            onChange={e => setTargets(selectTarget(targets,c,e.target.checked))} />
          <span className="min-w-0 flex-1 break-all">{c.name}</span>
          <span className={c.env === 'prod' ? 'text-danger' : 'text-muted'}>{c.env} · {c.type}</span>
        </label>)}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span>已选 {targets.length} 个</span>
        <button className={button + ' ml-auto'} onClick={() => changeOpen(false)}>取消</button>
        <button className="btn btn-primary h-7 px-2 text-[12px]"
          disabled={resolveTargets(targets,items).some(t => !t.valid)} onClick={() => apply(targets)}>应用范围</button>
      </div>
    </> : selected.length ? <div className="max-h-24 overflow-auto">
      {selected.map(t => <p className={t.valid ? 'break-all' : 'break-all text-danger'} key={t.id}>
        {t.label}{!t.valid && ' · 请重新选择'}
      </p>)}
    </div> : <p className="text-muted">可直接提问。需要访问资源时，请先选择连接。</p>}
  </fieldset>
}
