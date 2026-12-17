import { useEffect, useState } from 'react'
import { ArrowRight, Boxes, Database, Layers, Server, type LucideIcon } from 'lucide-react'
import type { TopologyEdit, TopologyFields, TopologyRoute, TopologyState } from '@shared/incidents'
import { confirmAction, notify } from '../../lib/feedback'

const secondary = 'btn btn-secondary h-8 px-3 text-[12px]'
const primary = 'btn btn-primary h-8 px-3 text-[12px]'
const initial: TopologyFields = { name: '', connectionId: '', project: '', allowAgent: false }

function resource(state: TopologyState, id?: string) {
  return state.connections.find(c => c.id === id)
}

function Node({ icon: Icon, label, value }: { icon: LucideIcon; label: string; value: string }) {
  return <div className="flex min-w-0 items-center gap-2 rounded-lg border border-line bg-canvas px-3 py-2">
    <Icon size={15} className="shrink-0 text-brand" />
    <div className="min-w-0">
      <p className="break-all text-muted">{label}</p>
      <p className="break-all font-medium">{value}</p>
    </div>
  </div>
}

export function TopologyPath({ route, state }: { route: TopologyFields; state: TopologyState }) {
  const host = resource(state,route.connectionId)
  const db = resource(state,route.databaseId)
  const redis = resource(state,route.redisId)
  const app = state.applications.find(a => a.id === route.applicationId)
  return <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-1.5">
    <Node icon={Server} label={'SSH · ' + (host?.env ?? '待核对')} value={host?.name ?? '主机不可用'} />
    <ArrowRight size={14} className="text-muted" />
    <Node icon={Boxes} label={route.applicationId ? app?.name ?? '应用不可用' : 'Compose 项目'}
      value={route.project + ' / ' + (route.service || '全部服务')} />
    {(route.databaseId || route.redisId) && <div className="col-span-3 ml-[22%] space-y-1.5 border-l border-line pl-3">
      <p className="text-muted">服务依赖</p>
      {route.databaseId && <Node icon={Database} label={'数据库 · ' + (db?.type ?? '待核对')} value={db?.name ?? '连接不可用'} />}
      {route.redisId && <Node icon={Layers} label="Redis" value={redis?.name ?? '连接不可用'} />}
    </div>}
  </div>
}

type Edit = { id?: string } & TopologyFields

function Editor({ state, current, save, cancel }: {
  state: TopologyState
  current?: TopologyRoute
  save: (input: TopologyEdit) => Promise<void>
  cancel: () => void
}) {
  const [draft, setDraft] = useState<Edit>(current ? {
    id: current.id, name: current.name, connectionId: current.connectionId, project: current.project,
    applicationId: current.applicationId, service: current.service, databaseId: current.databaseId,
    redisId: current.redisId, allowAgent: current.valid && current.allowAgent
  } : initial)
  const hosts = state.connections.filter(c => c.type === 'ssh')
  const host = hosts.find(c => c.id === draft.connectionId)
  const peers = state.connections.filter(c => host && c.env === host.env)
  const apps = state.applications.filter(a => a.connectionId === host?.id && a.env === host.env)
  const app = apps.find(a => a.id === draft.applicationId)
  const databases = peers.filter(c => c.type === 'mysql' || c.type === 'postgres')
  const caches = peers.filter(c => c.type === 'redis')
  const db = databases.find(c => c.id === draft.databaseId)
  const redis = caches.find(c => c.id === draft.redisId)
  const name = draft.name.trim()
  const project = app?.project ?? draft.project.trim()
  const service = draft.service?.trim()
  const issue = !hosts.length ? '请先在连接管理中保存 SSH 主机。'
    : !host ? '请选择 SSH 主机。'
    : draft.applicationId && !app ? '请重新选择应用或改为手动填写。'
    : (draft.databaseId && !db) || (draft.redisId && !redis) ? '请重新核对同环境依赖。'
    : !/^[\p{Script=Han}a-zA-Z0-9._ -]{1,48}$/u.test(name) ? '别名可用中英文、数字、空格、点、横线和下划线。'
    : !/^[a-z0-9][a-z0-9_-]{0,62}$/.test(project) ? '项目名以小写字母或数字开头，可含下划线和横线。'
    : service && !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,62}$/.test(service) ? '服务名以字母或数字开头，可含点、下划线和横线。'
    : ''

  function selector(label: string, empty: string, value: string | undefined,
    choices: { id: string; name: string; type?: string; env: string }[], change: (id: string) => void) {
    return <label className="min-w-0">{label}
      <select aria-label={label} className="field mt-1" value={value ?? ''} onChange={e => change(e.target.value)}>
        <option value="">{empty}</option>
        {value && !choices.some(c => c.id === value) && <option disabled value={value}>已失效，请重新选择</option>}
        {choices.map(c => <option key={c.id} value={c.id}>{[c.name,c.type,c.env].filter(Boolean).join(' · ')}</option>)}
      </select>
    </label>
  }

  async function submit() {
    if (issue || !host) return
    if (!await confirmAction({
      title: '保存服务关系？', confirmLabel: '确认保存',
      message: '「' + name + '」 · ' + host.env + ' · ' + host.name + ' → ' +
        (app ? app.name + ' · ' : '') + project + ' / ' + (service || '全部服务') +
        '。数据库「' + (db?.name ?? '无') + '」，缓存「' + (redis?.name ?? '无') + '」。' +
        (draft.allowAgent ? '允许 Agent 在用户请求时按授权范围使用此关系进行只读取证。' : '仅在工作台使用。') +
        '保存时不会连接目标。'
    })) return
    await save({ action:'upsert', token:state.token, name, connectionId:host.id, project, allowAgent:draft.allowAgent,
      ...(draft.id && { id:draft.id }), ...(service && { service }), ...(app && { applicationId:app.id }),
      ...(db && { databaseId:db.id }), ...(redis && { redisId:redis.id }) })
  }

  return <div className="space-y-3 rounded-lg border border-line bg-canvas p-3">
    <strong>{current ? '编辑服务关系' : '新增服务关系'}</strong>
    {current && !current.valid && <p className="text-danger">{current.issue} 请核对全部目标后重新保存。</p>}
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      <label>服务别名
        <input aria-label="服务别名" className="field mt-1" value={draft.name} maxLength={48}
          placeholder="例如 订单服务" onChange={e => setDraft({ ...draft, name:e.target.value })} />
      </label>
      {selector('拓扑主机','选择 SSH 主机',draft.connectionId,hosts,
        connectionId => setDraft(draft.connectionId
          ? { ...initial, id:draft.id, name:draft.name, connectionId }
          : { ...draft, connectionId }))}
      {selector('发布应用','手动填写 Compose 项目',draft.applicationId,apps,applicationId =>
        setDraft({ ...draft, applicationId, project:apps.find(a => a.id === applicationId)?.project ?? '', service:'' }))}
      <label>Compose 项目
        <input aria-label="Compose 项目" className="field mt-1" value={app?.project ?? draft.project}
          placeholder="例如 orders" disabled={!!draft.applicationId} maxLength={63}
          onChange={e => setDraft({ ...draft, project:e.target.value })} />
      </label>
      <label>Compose 服务（可选）
        <input aria-label="Compose 服务" className="field mt-1" value={draft.service ?? ''} maxLength={63}
          placeholder="留空检查项目内全部服务" onChange={e => setDraft({ ...draft, service:e.target.value })} />
      </label>
      {selector('拓扑数据库','不检查数据库',draft.databaseId,databases,databaseId => setDraft({ ...draft, databaseId }))}
      {selector('拓扑缓存','不检查缓存',draft.redisId,caches,redisId => setDraft({ ...draft, redisId }))}
    </div>
    <p className="text-muted">仅显示此主机上的发布应用和同环境依赖。项目与服务按 Docker Compose 标签精确匹配。</p>
    <div className="flex flex-wrap items-center gap-2">
      <label className="flex items-center gap-2">
        <input type="checkbox" aria-label="允许 Agent 使用" checked={draft.allowAgent}
          onChange={e => setDraft({ ...draft, allowAgent:e.target.checked })} />允许 Agent 使用
      </label>
      <span className="text-muted">{draft.allowAgent ? '仅限授权范围内的按需只读诊断' : '仅工作台可用'}</span>
      <button className={secondary + ' ml-auto'} onClick={cancel}>取消</button>
      <button className={primary} disabled={!!issue} onClick={() => void submit()}>保存关系</button>
    </div>
    {issue && <p className="text-muted">{issue}</p>}
  </div>
}

export function ServiceTopologyPanel({ onChange }: { onChange: (token:string) => void }) {
  const [state, setState] = useState<TopologyState>()
  const [editing, setEditing] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [filter, setFilter] = useState('')
  async function load(input?: TopologyEdit) {
    setBusy(true)
    setError('')
    try {
      const api = window.api.incidents
      const result = await (input ? api.saveTopology(input) : api.topology())
      if (!result.ok) { setError(result.error); return }
      setState(result.data)
      onChange(result.data.token)
      setEditing(undefined)
      setFilter('')
      if (input) notify(input.action === 'remove' ? '已删除服务关系' : '已保存服务关系')
    } catch {
      setError('服务拓扑暂不可用，请刷新拓扑后重试。')
    } finally { setBusy(false) }
  }
  useEffect(() => { void load() }, [])
  async function remove(route: TopologyRoute) {
    if (!state || !await confirmAction({
      title:'删除服务关系？', danger:true, confirmLabel:'确认删除',
      message:'将停止使用「' + route.name + '」进行关联诊断。保留实际资源和历史取证报告。'
    })) return
    await load({ action:'remove', token:state.token, id:route.id })
  }
  const routes = state?.routes.filter(route =>
    [route.name, route.project, route.service, resource(state,route.connectionId)?.name].join(' ')
      .toLowerCase().includes(filter.trim().toLowerCase()))
  return <fieldset disabled={busy} aria-label="服务拓扑管理" className="min-w-0 space-y-3 rounded-lg bg-brand-soft/30 p-3">
    <div className="flex flex-wrap items-center gap-2">
      <h3 className="text-[13px] font-semibold">服务拓扑</h3>
      <span className="text-muted">按服务保存容器范围和依赖，供动态取证使用</span>
      <button className={secondary + ' ml-auto'} onClick={() => void load()}>刷新拓扑</button>
      {state && editing === undefined &&
        <button className={primary} onClick={() => setEditing('')}>新增关系</button>}
    </div>
    {error && <p role="alert" className="text-danger">{error}</p>}
    {state && editing !== undefined && <Editor state={state} current={state.routes.find(r => r.id === editing)}
      save={load} cancel={() => { setEditing(undefined); setError('') }} />}
    {state && editing === undefined && <>
      {!state.routes.length && <p className="text-muted">暂无服务关系。选择 SSH 主机后，可引用发布应用或手动指定项目。</p>}
      {state.routes.length > 3 && <input className="field" aria-label="查找服务关系" placeholder="按别名、主机、项目或服务搜索"
        value={filter} onChange={e => setFilter(e.target.value)} />}
      {state.routes.length > 0 && !routes?.length && <p className="text-muted">未找到匹配的服务。</p>}
      <ul className="grid max-h-[28rem] gap-2 overflow-auto xl:grid-cols-2">
        {routes?.map(route => <li data-topology-id={route.id} key={route.id}
          className="flex min-w-0 flex-col gap-2 rounded-lg border border-line bg-canvas/60 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <strong className="break-all">{route.name}</strong>
            <span className={'chip ' + (!route.valid ? 'chip-danger' : route.allowAgent ? 'chip-brand' : '')}>
              {!route.valid ? '已失效' : route.allowAgent ? 'Agent 可用' : '仅工作台'}
            </span>
          </div>
          <TopologyPath state={state} route={route} />
          {!route.valid && <p className="text-danger">{route.issue}</p>}
          <div className="mt-auto flex flex-wrap justify-end gap-2">
            <button className={secondary} onClick={() => setEditing(route.id)}>编辑关系</button>
            <button className="btn btn-danger h-8 px-3 text-[12px]" onClick={() => void remove(route)}>删除关系</button>
          </div>
        </li>)}
      </ul>
    </>}
  </fieldset>
}
