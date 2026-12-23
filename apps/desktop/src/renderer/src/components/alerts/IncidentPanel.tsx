import { IncidentAnalysisView } from './IncidentAnalysisView'
import { IncidentCaseView } from './IncidentCaseView'
import { IncidentInvestigationView } from './IncidentInvestigationView'
import { ServiceImpactView } from './ServiceImpactView'
import { IncidentAgentHandoff } from './IncidentAgentHandoff'
import { ResourceRelations } from '../insights/ResourceRelations'
import { useUiStore } from '../../stores/ui.store'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Network, RefreshCw, Settings2 } from 'lucide-react'
import type {
  Incident, IncidentDetail, IncidentQuery, IncidentResult, IncidentUpdate, MonitorState
} from '@shared/incidents'
import { incidentBrief } from '@shared/incident-brief'
import { AutoDiagnosisPanel } from './AutoDiagnosisPanel'
import { ServiceTopologyPanel } from './ServiceTopologyPanel'
import { confirmAction, notify } from '../../lib/feedback'

const source = { local: '站内', external: 'Alertmanager' }
const status = { open: '待处理', claimed: '处理中', closed: '已关闭' }
const severity = { critical: '严重', warning: '警告', info: '提示' }
const observed = {
  active: '正在告警', suppressed: '已静默或抑制', unprocessed: '等待监控处理',
  missing: '最近未观察到，需核对', threshold: '站内阈值触发'
}
const secondary = 'btn btn-secondary h-8 px-3 text-[12px]'
const primary = 'btn btn-primary h-8 px-3 text-[12px]'
const danger = 'btn btn-danger h-8 px-3 text-[12px]'
const time = (at: number) => at ? new Date(at).toLocaleString() : '暂无'
const api = () => window.api.incidents

class IncidentError extends Error {}
async function read<T>(result: IncidentResult<T>) {
  const response = await result
  if (!response.ok) throw new IncidentError(response.error)
  return response.data
}

export function IncidentPanel({ traceId }: { traceId?: string }) {
  const [state, setState] = useState<MonitorState>()
  const [panel, setPanel] = useState<'monitor' | 'auto' | 'topology'>()
  function switchPanel(next: NonNullable<typeof panel>) {
    if (destination?.section === 'topology') useUiStore.getState().setView('alerts')
    setPanel(panel === next ? undefined : next)
  }
  const destination = useUiStore(s => s.destination)
  useEffect(() => {
    if (destination?.section === 'topology') setPanel('topology')
  }, [destination])
  const [topologyToken, setTopologyToken] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [position] = useState(() => useUiStore.getState().incidentPosition)
  const [query, setQuery] = useState<IncidentQuery>(position?.query ?? { page: 1 })
  const [restored, setRestored] = useState(false)
  const [rows, setRows] = useState<{ items: Incident[]; total: number }>({ items: [], total: 0 })
  const [detail, setDetail] = useState<IncidentDetail>()
  const [expandedCase, setExpandedCase] = useState('')
  const [investigationId, setInvestigationId] = useState('')
  const [stats, setStats] = useState('')
  const page = query.page ?? 1
  const pending = useRef(false)

  async function run(operation: () => Promise<void>) {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setError('')
    try { await operation() }
    catch (err) { setError(err instanceof IncidentError ? err.message : '读取事件失败，请刷新后重试。') }
    finally { pending.current = false; setBusy(false) }
  }

  async function list(next = query): Promise<Incident[]> {
    const data = await read(api().list(next))
    if (!data.items.length && data.total && (next.page ?? 1) > 1) {
      return list({ ...next, page: 1 })
    }
    setRows(data)
    setQuery(next)
    return data.items
  }

  async function refresh() {
    setState(await read(api().state()))
    await list()
    if (detail) setDetail(await read(api().detail(detail.id)))
  }

  useEffect(() => {
    void run(async () => {
      setState(await read(api().state()))
      const items = await list()
      if (traceId) {
        setDetail(await read(api().detail(traceId)))
        return
      }
      if (!position?.id) return
      if (!items.some(item => item.id === position.id)) {
        throw new IncidentError('原事件已不在当前列表，请重新选择。')
      }
      setDetail(await read(api().detail(position.id)))
    }).finally(() => setRestored(true))
  }, [])
  useEffect(() => {
    if (restored && !traceId) useUiStore.setState({ incidentPosition: { query, id: detail?.id } })
  }, [restored, query, detail?.id])
  useEffect(() => {
    if (!traceId && restored && position?.id && destination?.section !== 'topology') {
      document.querySelector('[data-incident-id][aria-pressed="true"]')?.scrollIntoView({block:'nearest'})
    }
  }, [restored])
  useEffect(() => { setExpandedCase(''); setInvestigationId('') }, [detail?.id, detail?.connectionId])
  useEffect(() => {
    // 编辑期间保留当前版本，让主进程检测并发变更。
    if (panel || detail) return
    const id = setInterval(() => { void run(refresh) }, 30000)
    return () => clearInterval(id)
  }, [panel, detail, query])

  function filter(change: IncidentQuery) {
    void run(async () => {
      await list({ ...query, page: 1, ...change })
      setDetail(undefined)
    })
  }

  function sync() {
    if (!state) return
    void run(async () => {
      setStats('')
      try {
        const result = await read(api().sync(state.version))
        setStats('新增 ' + result.added + ' · 更新 ' + result.updated + ' · 待核对 ' + result.unmapped)
      } finally { await refresh() }
    })
  }

  function diagnose() {
    if (!detail) return
    void run(async () => {
      if (!await confirmAction({
        title: '发起一次只读诊断？',
        message: '将连接「' + detail.resource + '」采集 ' + detail.plan.label +
          '。结果保存到事件证据。不会修复或关闭事件，失败也会进入 60 秒冷却。',
        confirmLabel: '确认诊断'
      })) return
      try {
        await read(api().diagnose({ incidentId: detail.id, version: detail.version, connectionId: detail.connectionId }))
      } finally { await refresh() }
    })
  }

  function update(action: IncidentUpdate['action'], value: string) {
    if (!detail) return
    void run(async () => {
      if (action === 'close' && !await confirmAction({
        title: '关闭这条事件？', danger: true, confirmLabel: '确认关闭',
        message: (detail.observation === 'active' ? '监控仍在告警。' : '') +
          '关闭只改变本地处理状态，不代表资源恢复。相同外部告警轮次不会重复建单。'
      })) return
      const next = await read(api().update({ action, value: value.trim(), id: detail.id, version: detail.version }))
      setDetail(next)
      await list()
    })
  }

  return (
    <fieldset aria-label="事件中心" disabled={busy}
      className="mt-4 min-w-0 space-y-3 rounded-2xl border border-line bg-canvas/40 p-4 text-[12px] text-ink">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-[14px] font-semibold">事件中心</h2>
        <span className="chip">{state?.enabled ? '每 60 秒同步' : '自动同步已关闭'}</span>
        <span className="text-muted">上次成功 {time(state?.lastSuccess ?? 0)}</span>
        <button className={secondary + ' ml-auto'} onClick={() => void run(refresh)}><RefreshCw size={12} />刷新</button>
        <button className={secondary} aria-expanded={panel === 'topology'}
          onClick={() => switchPanel('topology')}><Network size={13} />服务拓扑</button>
        <button className={secondary} aria-expanded={panel === 'auto'}
          onClick={() => switchPanel('auto')}>自动诊断</button>
        <button className={secondary} aria-expanded={panel === 'monitor'} disabled={!state}
          onClick={() => switchPanel('monitor')}><Settings2 size={13} />监控设置</button>
        <button className={primary} disabled={!state?.address} onClick={sync}>手动同步</button>
      </div>
      {state && <div className="flex flex-wrap gap-x-4 gap-y-1 text-muted">
        <span>站内覆盖起点 {time(state.since)}</span>
        <span>{state.gap ? '历史记录存在缺口，请核对原始通知' : '仅纳入覆盖起点之后的通知'}</span>
        {state.address && <span className="break-all">已保存来源 {state.address}</span>}
        {stats && <span>{stats}</span>}
      </div>}
      {state?.localError && <p className="text-danger">站内记录 · {state.localError}</p>}
      {state?.error && <p className="text-danger">上次采集失败 · {state.error}。已保留历史记录。</p>}
      {error && <p role="alert" className="text-danger">{error}</p>}
      {panel === 'topology' && <ServiceTopologyPanel onChange={setTopologyToken} />}
      {panel === 'auto' && <AutoDiagnosisPanel />}
      {state && panel === 'monitor' && <MonitorSettings key={state.version} state={state}
        submit={operation => void run(async () => {
          const updated = await operation()
          if (!updated) return
          setState(updated)
          setStats('')
          setPanel(undefined)
          setDetail(undefined)
          await list()
          notify('监控设置已更新')
        })} />}
      <div className="flex flex-wrap items-center gap-3 border-t border-line pt-3">
        <select aria-label="事件来源" className="field max-w-40" value={query.source ?? ''}
          onChange={e => filter({ source: (e.target.value || undefined) as IncidentQuery['source'] })}>
          <option value="">全部来源</option>
          {Object.entries(source).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
        <select aria-label="处理状态" className="field max-w-32" value={query.status ?? ''}
          onChange={e => filter({ status: (e.target.value || undefined) as IncidentQuery['status'] })}>
          <option value="">全部状态</option>
          {Object.entries(status).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
        <label className="flex items-center gap-2"><input type="checkbox" checked={!!query.unmapped}
          onChange={e => filter({ unmapped: e.target.checked })} />仅待核对资源</label>
        <span className="ml-auto text-muted">共 {rows.total} 条</span>
        <button className={secondary} disabled={page <= 1} onClick={() => filter({ page: page - 1 })}>上一页</button>
        <span>{page} / {Math.max(1, Math.ceil(rows.total / 20))}</span>
        <button className={secondary} disabled={page * 20 >= rows.total} onClick={() => filter({ page: page + 1 })}>下一页</button>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="max-h-[500px] min-w-0 space-y-2 overflow-auto">
          {!rows.items.length && <p className="p-6 text-center text-muted">{busy ? '正在读取…' : '暂无符合条件的事件'}</p>}
          {rows.items.map(item => <button key={item.id} data-incident-id={item.id} aria-pressed={detail?.id === item.id}
            className={'block w-full space-y-1.5 rounded-lg border p-3 text-left hover:border-brand ' +
              (detail?.id === item.id ? 'border-brand bg-brand-soft/40' : 'border-line')}
            onClick={() => void run(async () => setDetail(await read(api().detail(item.id))))}>
            <span className="flex items-center gap-2">
              <span className={'chip ' + (item.severity === 'critical' ? 'chip-danger' : item.severity === 'warning' ? 'chip-warn' : '')}>{severity[item.severity]}</span>
              <strong className="truncate">{item.title}</strong>
              <span className="chip ml-auto shrink-0">{status[item.status]}</span>
            </span>
            <span className="block break-all">{source[item.source]} · {item.resource || '资源待核对'} · {item.owner || '未认领'}</span>
            <span className="block text-muted">首次 {time(item.startsAt)} · 最近 {time(item.lastAt)}</span>
          </button>)}
        </div>
        {detail && state ? <Detail diagnose={diagnose} health={state} key={detail.id + ':' + detail.version} item={detail} update={update}
          topologyToken={topologyToken}
          investigation={clock => <IncidentInvestigationView item={detail} clock={clock} topologyToken={topologyToken}
            expanded={investigationId === detail.id} toggle={() => setInvestigationId(investigationId ? '' : detail.id)}
            submit={input => run(async () => {
              try { await read(api().investigate(input)) }
              finally { await refresh() }
            })} />}
          caseView={<IncidentCaseView item={detail} expanded={expandedCase === detail.id}
            toggle={() => setExpandedCase(expandedCase === detail.id ? '' : detail.id)}
            changed={() => void run(refresh)} />}
          dismiss={() => setDetail(undefined)} /> :
          <p className="rounded-lg bg-brand-soft/25 p-6 text-center text-muted">选择事件查看证据、关联记录和操作时间线</p>}
      </div>
    </fieldset>
  )
}

function MonitorSettings({ state, submit }: {
  state: MonitorState
  submit: (operation: () => Promise<MonitorState | undefined>) => void
}) {
  const [address, setAddress] = useState(state.address)
  const [enabled, setEnabled] = useState(state.enabled)
  const [remove, setRemove] = useState(false)
  const secret = useRef<HTMLInputElement>(null)
  const switching = !!state.address && state.address !== address.trim()

  function save() {
    submit(async () => {
      if (!await confirmAction({
        title: switching ? '更换监控来源？' : '保存监控设置？', confirmLabel: '确认保存',
        message: (switching ? '原令牌和资源映射不会沿用。' : '') +
          (enabled ? '工作台将每 60 秒读取所填服务的告警。' : '仅在点击手动同步时读取告警。') +
          (remove ? '已保存的令牌将删除。' : '')
      })) return
      const token = remove ? '' : secret.current?.value.trim()
      if (secret.current) secret.current.value = ''
      return read(api().configure({
        version: state.version, address: address.trim(), enabled,
        tokenAction: token ? 'replace' : remove || switching || !state.hasToken ? 'delete' : 'keep',
        ...(token ? { token } : {})
      }))
    })
  }

  return <div className="space-y-3 rounded-lg bg-brand-soft/30 p-3">
    <p>工作台仅读取已保存的 Alertmanager 服务的 /api/v2/alerts。请使用 HTTPS，HTTP 仅允许本机回环地址。</p>
    <div className="grid gap-3 md:grid-cols-2">
      <label>服务地址<input className="field mt-1" aria-label="服务地址" value={address} autoComplete="off"
        placeholder="https://monitor.example.com" onChange={e => {
          setAddress(e.target.value)
          if (secret.current) secret.current.value = ''
        }} /></label>
      <label>访问令牌（可选）<input type="password" ref={secret} className="field mt-1" aria-label="访问令牌"
        disabled={remove} autoComplete="new-password" placeholder={!switching && state.hasToken ? '已加密，留空保留' : '输入新的 Bearer 令牌'} /></label>
    </div>
    {switching && <p className="text-danger">更换来源后原映射失效。如需鉴权，请重新填写令牌。</p>}
    <div className="flex flex-wrap items-center gap-3">
      <label className="flex items-center gap-2"><input type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)} />启用自动同步</label>
      {state.hasToken && <label className="flex items-center gap-2"><input type="checkbox" checked={remove}
        onChange={e => { setRemove(e.target.checked); if (secret.current) secret.current.value = '' }} />删除令牌</label>}
      <button className={primary + ' ml-auto'} disabled={!address.trim()} onClick={save}>保存监控设置</button>
      <button className={danger} disabled={!state.address} onClick={() => submit(async () => {
        if (!await confirmAction({ title: '清除监控配置？', message: '停止同步并删除地址和令牌，既有事件证据保留。', confirmLabel: '确认清除', danger: true })) return
        return read(api().configure({ version: state.version, clear: true }))
      })}>清除监控配置</button>
    </div>
  </div>
}

function displayLine(line: string) {
  return line.replace(/^(容器故障 · |发布 · )?(\d{4}-\d\d-\d\dT[\d:.]+Z) · /,
    (_, prefix: string | undefined, iso: string) => (prefix ?? '') + time(Date.parse(iso)) + ' · ')
    .replace(/ · (active|unprocessed|suppressed) · (critical|warning|info) · /,
      (_, o: keyof typeof observed, s: keyof typeof severity) => ' · ' + observed[o] + ' · ' + severity[s] + ' · ')
}

function Detail({ item, update, dismiss, health, diagnose, investigation, caseView, topologyToken }: {
  topologyToken: string
  investigation: (clock: number) => ReactNode
  caseView: ReactNode
  diagnose: () => void
  health: MonitorState
  item: IncidentDetail
  update: (action: IncidentUpdate['action'], value: string) => void
  dismiss: () => void
}) {
  const [clock, setClock] = useState(Date.now)
  useEffect(() => {
    const interval = setInterval(() => setClock(Date.now()), 1000)
    return () => clearInterval(interval)
  }, [])
  const summary = incidentBrief({ ...item, mapped: !!item.connectionId, assigned: !!item.owner,
    evidenceCount: item.evidence.length }, health, clock)
  async function copyBrief() {
    try {
      await navigator.clipboard.writeText(summary.text)
      notify('已复制交接摘要')
    } catch { notify('复制失败，请手动选择摘要正文', 'error') }
  }
  const [owner, setOwner] = useState(item.owner)
  const [note, setNote] = useState('')
  const [resource, setResource] = useState(item.connectionId)
  return <div className="min-w-0 space-y-3 break-all rounded-lg border border-line p-3">
    <div className="flex items-center gap-2"><strong>{item.title}</strong><span className="chip shrink-0">{status[item.status]}</span>
      <button className="btn btn-ghost ml-auto shrink-0" onClick={dismiss}>收起详情</button>
    </div>
    <p>{observed[item.observation]} · {(item.source === 'local' ? item.resource : item.instance) || '待核对'} · {item.env || '环境未知'}</p>
    <p className="text-muted">首次 {time(item.startsAt)} · 最近 {time(item.lastAt)} · {item.owner || '未认领'}</p>
    {item.connectionId && item.sourceCurrent && <button className="btn btn-secondary" onClick={() =>
      useUiStore.getState().navigate({view:'dashboard',section:'sshCluster',connectionId:item.connectionId!})}>定位关联集群</button>}
    {item.connectionId && item.status !== 'closed' && item.sourceCurrent &&
      <IncidentAgentHandoff key={item.connectionId + ':' + topologyToken} item={item} />}
    {item.connectionId && item.sourceCurrent && !item.plan.blocked &&
      <ResourceRelations key={item.connectionId} connectionId={item.connectionId} refreshKey={topologyToken} />}
    <div className="space-y-1 rounded-lg border border-line p-3">
      <div className="flex items-center gap-2">
        <span className="font-medium">只读诊断</span>
        <button className={secondary + ' ml-auto'} disabled={!!item.plan.blocked || clock < item.plan.retryAt}
          onClick={diagnose}>{clock < item.plan.retryAt ? '冷却 ' + Math.ceil((item.plan.retryAt-clock)/1000) + ' 秒' : '开始诊断'}</button>
      </div>
      <p className="text-muted">{item.plan.blocked || item.resource + ' · ' + item.plan.label}</p>
      {item.lastCheck && <>
        <p>{time(item.lastCheck.at)} · {{ ok: '未达诊断阈值', warning: '警告', critical: '严重', partial: '数据不完整', failed: '采集失败' }[item.lastCheck.status]}</p>
        <p>{item.lastCheck.summary}</p>
        <p>{item.lastCheck.advice}</p>
      </>}
    </div>
    {investigation(clock)}
    <ServiceImpactView key={item.connectionId + ':' + item.sourceCurrent + ':' + topologyToken} item={item} clock={clock} />
    <IncidentAnalysisView key={item.version + ':' + item.lastAt + ':' + item.connectionId + ':' + item.sourceCurrent} item={item} />
    {caseView}
    {item.status !== 'closed' && <>
      <div className="flex items-center gap-2">
        <select className="field min-w-0 flex-1" aria-label="关联资源" value={resource} onChange={e => setResource(e.target.value)}>
          <option value="">选择已保存的连接</option>
          {item.connections.map(c => <option value={c.id} key={c.id}>{c.name} · {c.env}</option>)}
        </select>
        <button className={secondary} disabled={!resource || resource === item.connectionId} onClick={() => update('bind', resource)}>绑定资源</button>
        {item.connectionId && <button className={secondary} onClick={() => update('unbind', '')}>解除绑定</button>}
      </div>
      <div className="flex items-center gap-2">
        <input className="field min-w-0 flex-1" aria-label="负责人" placeholder="负责人（本地标记，未认证）"
          value={owner} onChange={e => setOwner(e.target.value)} />
        <button className={secondary} disabled={!owner.trim() || owner.trim() === item.owner} onClick={() => update('claim', owner)}>认领</button>
      </div>
      <textarea className="field min-h-16" aria-label="处理说明" placeholder="填写处理备注或关闭原因，不要包含凭据"
        value={note} onChange={e => setNote(e.target.value)} />
      <div className="flex justify-end gap-2">
        <button className={secondary} disabled={!note.trim()} onClick={() => update('note', note)}>添加备注</button>
        <button className={danger} disabled={!note.trim()} onClick={() => update('close', note)}>关闭事件</button>
      </div>
    </>}
    <div className="rounded-lg bg-brand-soft/40 p-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-medium">值班交接摘要</h3>
        <button className={secondary} onClick={() => void copyBrief()}>复制摘要</button>
      </div>
      <p data-brief className="mt-2 select-text whitespace-pre-line leading-5 text-muted">{summary.text}</p>
    </div>
    {([['事件证据', item.evidence], ['可能相关的记录', item.related], ['操作时间线', item.timeline]] as const).map(([label, lines]) =>
      <div key={label} className="space-y-1 border-t border-line pt-2">
        <h3 className="font-medium">{label}</h3>
        <ul className="max-h-36 space-y-1 overflow-auto text-muted">
          {lines.length ? lines.map((line, index) => <li key={index}>{displayLine(line)}</li>) : <li>暂无记录</li>}
        </ul>
      </div>)}
  </div>
}
