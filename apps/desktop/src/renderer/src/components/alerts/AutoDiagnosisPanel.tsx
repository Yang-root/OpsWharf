import { useEffect, useState } from 'react'
import type { PolicyInput, PolicyState } from '@shared/incidents'
import { confirmAction, notify } from '../../lib/feedback'

const secondary = 'btn btn-secondary h-8 px-3 text-[12px]'
const minimumLabel = { warning: '警告及严重', critical: '仅严重' }
type Scope = Pick<Exclude<PolicyInput, { remove: true }>, 'local' | 'external' | 'minimum' | 'hourly' | 'notify'>
function describe(scope: Scope) {
  const sources = [scope.local && '站内', scope.external && '外部'].filter(Boolean).join('、')
  return sources + ' · ' + minimumLabel[scope.minimum] + ' · 每小时最多 ' + scope.hourly + ' 次'
}

export function AutoDiagnosisPanel() {
  const [state, setState] = useState<PolicyState>()
  const [selected, setSelected] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const target = state?.targets.find(t => t.id === selected)

  async function load(input?: PolicyInput) {
    setBusy(true)
    setError('')
    try {
      const result = await (input ? window.api.incidents.policy(input) : window.api.incidents.policies())
      if (!result.ok) { setError(result.error); return }
      setState(result.data)
      setSelected('')
      if (input) notify('remove' in input ? '已撤销自动诊断授权' : '已保存自动诊断策略')
    } catch {
      setError('未能核对策略，请刷新策略后重试。')
    } finally { setBusy(false) }
  }
  useEffect(() => { void load() }, [])

  async function authorize(scope: Scope) {
    if (!state || !target) return
    if (!await confirmAction({
      title: '授权工作台自动诊断？',
      message: '符合条件的新告警将主动连接「' + target.name + ' · ' + target.type + ' · ' + target.env +
        '」采集只读指标。范围为' + describe(scope) + '，失败也计次。' +
        (scope.notify ? '飞书渠道同时授权时，将发送结果状态、时间和短编号。' : '结果仅保存在本机。'),
      confirmLabel: '确认授权'
    })) return
    await load({ version: state.version, connectionId: target.id, binding: target.binding, ...scope })
  }

  async function revoke(connectionId: string, label: string) {
    if (!state || !await confirmAction({
      title: '撤销自动诊断授权？', danger: true, confirmLabel: '确认撤销',
      message: '「' + label + '」将停止发起新的自动诊断。已提交的请求无法撤回，已用次数保留。'
    })) return
    await load({ version: state.version, connectionId, remove: true })
  }

  return <fieldset disabled={busy} aria-label="自动诊断策略"
    className="min-w-0 space-y-3 rounded-lg bg-brand-soft/30 p-3">
    <div className="flex flex-wrap items-center gap-3">
      <h3 className="text-[13px] font-semibold">自动诊断策略</h3>
      <span className="text-muted">仅工作台 · 只读采集 · 不自动修复</span>
      <button className={secondary + ' ml-auto'} onClick={() => void load()}>刷新策略</button>
    </div>
    <p className="text-muted">告警须在授权后发生，且建单时仍在告警、距开始不超过 2 分钟。每个连接至少间隔 60 秒，失败也计次，修改或撤销不会清零。</p>
    {error && <p role="alert" className="text-danger">{error}</p>}
    {state && <>
      <label className="flex items-center gap-3">诊断目标
        <select className="field min-w-0 flex-1" aria-label="诊断目标" value={selected}
          onChange={e => setSelected(e.target.value)}>
          <option value="">请选择 SSH、MySQL 或 PostgreSQL 连接</option>
          {state.targets.map(t => <option key={t.id} value={t.id}>{t.name} · {t.type} · {t.env}</option>)}
        </select>
      </label>
      {target && <Editor key={target.id} state={state} selected={selected} save={authorize} />}
      {!state.policies.length && <p className="text-muted">暂无策略，自动诊断默认关闭。</p>}
      <ul className="max-h-60 space-y-2 overflow-auto">
        {state.policies.map(policy => {
          const t = state.targets.find(option => option.id === policy.connectionId)
          const label = t ? [t.name, t.type, t.env].join(' · ') : '连接不可用 · ' + policy.connectionId
          return <li key={policy.connectionId} className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-canvas p-3">
            <div className="min-w-0 flex-1 space-y-1 break-all">
              <div><strong>{label}</strong> <span className={policy.valid ? 'text-success' : 'text-danger'}>
                {policy.valid ? '已授权' : '授权失效，请核对目标及来源'}</span></div>
              <p>{describe(policy)} · 最近一小时已用 {policy.used} 次 · {policy.notify ? '已申请飞书推送' : '仅本机'}</p>
              <p className="text-muted">最近决策 · {policy.last || '暂无'}</p>
            </div>
            {t && <button className={secondary} onClick={() => setSelected(t.id)}>编辑策略</button>}
            <button className="btn btn-danger h-8 px-3 text-[12px]" onClick={() => void revoke(policy.connectionId, label)}>撤销授权</button>
          </li>
        })}
      </ul>
    </>}
  </fieldset>
}

function Editor({ state, selected, save }: {
  state: PolicyState
  selected: string
  save: (scope: Scope) => Promise<void>
}) {
  const current = state.policies.find(p => p.connectionId === selected)
  const [scope, setScope] = useState<Scope>({
    local: current?.local ?? true, external: state.externalAvailable && !!current?.external,
    minimum: current?.minimum ?? 'critical', hourly: current?.hourly ?? 1, notify: !!current?.notify
  })
  return <div className="space-y-2">
    <div className="flex flex-wrap items-center gap-3">
      <label className="flex items-center gap-2"><input aria-label="站内告警" type="checkbox" checked={scope.local}
        onChange={e => setScope({ ...scope, local: e.target.checked })} />站内告警</label>
      <label className="flex items-center gap-2"><input aria-label="外部告警" type="checkbox" checked={scope.external}
        disabled={!state.externalAvailable} onChange={e => setScope({ ...scope, external: e.target.checked })} />
        外部告警{!state.externalAvailable && '（需先保存监控来源）'}</label>
      <label className="flex items-center gap-2">最低等级
        <select aria-label="最低等级" className="field w-32" value={scope.minimum}
          onChange={e => setScope({ ...scope, minimum: e.target.value === 'warning' ? 'warning' : 'critical' })}>
          <option value="critical">仅严重</option><option value="warning">警告及严重</option>
        </select>
      </label>
      <label className="flex items-center gap-2">每小时上限
        <select aria-label="每小时上限" className="field w-20" value={scope.hourly}
          onChange={e => setScope({ ...scope, hourly: Number(e.target.value) })}>
          {[1, 2, 3, 4, 5, 6].map(n => <option key={n} value={n}>{n} 次</option>)}
        </select>
      </label>
    </div>
    <div className="flex flex-wrap items-center gap-2">
      <label className="flex items-center gap-2"><input aria-label="飞书推送诊断结果" type="checkbox" checked={scope.notify}
        onChange={e => setScope({ ...scope, notify: e.target.checked })} />飞书推送诊断结果</label>
      <span className="text-muted">需同时启用飞书渠道并订阅自动诊断结果，受等级、静默和限流约束。</span>
      <button className="btn btn-primary ml-auto h-8 px-3 text-[12px]" disabled={!scope.local && !scope.external}
        onClick={() => void save(scope)}>保存策略</button>
    </div>
  </div>
}
