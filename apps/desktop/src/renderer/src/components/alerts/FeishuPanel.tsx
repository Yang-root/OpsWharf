import { useEffect, useRef, useState } from 'react'
import { RefreshCw, Send } from 'lucide-react'
import type { FeishuInput, FeishuResult, FeishuState } from '@shared/feishu'
import { confirmAction, notify } from '../../lib/feedback'

const kinds = { alert: '阈值告警', recovery: '指标恢复', inspection: '定时巡检摘要', fault: '故障处理结果', diagnosis: '自动诊断结果', test: '渠道测试' }
const labels = { unknown: '结果未知', sent: '飞书已接收', cancelled: '配置变更，已取消', muted: '已静默', limited: '已限流', failed: '投递失败', rejected: '飞书拒绝' }
const categories = ['alert', 'recovery', 'inspection', 'fault', 'diagnosis'] as const

function options(s: FeishuState): FeishuInput {
  const { enabled, alert, recovery, inspection, fault, diagnosis, minimum, independent, revision } = s
  return { enabled, alert, recovery, inspection, fault, diagnosis, minimum, independent, revision }
}

export function FeishuPanel() {
  const [saved, setSaved] = useState<FeishuState>()
  const [form, setForm] = useState<FeishuInput>()
  const [now, setNow] = useState(Date.now)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [changed, setChanged] = useState(false)
  const url = useRef<HTMLInputElement>(null)
  const secret = useRef<HTMLInputElement>(null)

  function resetKeys() {
    if (url.current) url.current.value = ''
    if (secret.current) secret.current.value = ''
  }

  async function run(action: () => Promise<FeishuResult>, message?: string) {
    setBusy(true)
    setError('')
    try {
      const result = await action()
      if (!result.ok) { setError(result.error); return }
      resetKeys()
      setNow(Date.now())
      setSaved(result.state)
      setForm(options(result.state))
      setChanged(false)
      if (message) notify(message)
    } catch {
      setError('未能获取操作结果，请刷新核对记录。')
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => { void run(() => window.api.feishu.state()) }, [])

  function patch(values: Partial<FeishuInput>) {
    setForm(old => old && { ...old, ...values })
    setChanged(true)
  }

  async function save() {
    if (!form) return
    if (form.enabled && !await confirmAction({
      title: '允许向飞书群推送通知？',
      message: '将发送所选事件的类型、时间、短编号和相关数值。'
        + (form.independent ? '退出工作台后，独立巡检节点也可推送。' : '仅工作台可推送。')
        + '请确认群成员有权接收。', confirmLabel: '确认启用'
    })) return
    await run(() => {
      const result = window.api.feishu.save({ ...form, url: url.current?.value.trim(), secret: secret.current?.value.trim() })
      resetKeys()
      return result
    }, '飞书通知设置已保存')
  }

  async function test() {
    if (!saved || changed || !await confirmAction({
      title: '发送一条测试消息？', message: '将立即发送到已保存的群，停用或静默期间也会发送。内容为「' + saved.preview + '」',
      confirmLabel: '确认发送'
    })) return
    await run(() => window.api.feishu.test(saved.revision))
  }

  async function clear() {
    if (!saved || !await confirmAction({
      title: '清除飞书配置？', message: '将停止后续推送，删除本机保存的机器人凭据和投递记录。已提交的消息无法撤回。',
      danger: true, confirmLabel: '确认清除'
    })) return
    await run(() => window.api.feishu.clear(saved.revision), '已清除飞书配置')
  }

  useEffect(() => {
    if (!saved || saved.mutedUntil <= now) return
    const timeout = setTimeout(() => setNow(Date.now()), Math.max(0, saved.mutedUntil - Date.now()))
    return () => clearTimeout(timeout)
  }, [saved, now])

  const muted = saved && saved.mutedUntil > now
  return (
    <section aria-label="飞书群机器人" className="mt-4 rounded-2xl border border-line bg-canvas/40 p-4 text-[12px] text-ink">
      <div className="flex items-center gap-2">
        <Send size={15} className="text-brand" />
        <h2 className="text-[14px] font-semibold">飞书群机器人</h2>
        {saved && <span className={saved.enabled ? 'chip chip-brand' : 'chip'}>
          {!saved.configured ? '未配置' : !saved.enabled ? '已停用' : muted ? '静默中' : '推送中'}
        </span>}
        {muted && <span className="text-muted">静默至 {new Date(saved.mutedUntil).toLocaleString()}</span>}
        <button className="btn btn-ghost ml-auto h-7" disabled={busy} onClick={() => void run(() => window.api.feishu.state())}>
          <RefreshCw size={12} />{changed ? '放弃修改并刷新' : '刷新记录'}
        </button>
      </div>
      {error && <p role="alert" className="mt-2 text-danger">{error}</p>}
      {saved && form && <div className="mt-3 grid gap-5 lg:grid-cols-[1.3fr_1fr]">
        <fieldset disabled={busy} className="min-w-0 space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <label>Webhook 地址
              <input ref={url} type="password" autoComplete="new-password" className="field mt-1" onChange={() => setChanged(true)}
                placeholder={saved.configured ? '已加密保存' : 'https://open.feishu.cn/…'} />
            </label>
            <label>签名密钥
              <input ref={secret} type="password" autoComplete="new-password" className="field mt-1" onChange={() => setChanged(true)}
                placeholder={saved.configured ? '已加密保存' : '请开启签名校验'} />
            </label>
          </div>
          <p className="text-muted">两项留空沿用原配置，更换时需同时填写。保存不会发送测试消息。</p>
          <div className="flex flex-wrap gap-x-4 gap-y-2">
            {categories.map(key => <label key={key} className="flex items-center gap-1.5">
              <input type="checkbox" checked={form[key]} disabled={key === 'recovery' && !form.alert}
                onChange={e => patch(key === 'alert' && !e.target.checked ? { alert: false, recovery: false } : { [key]: e.target.checked })} />
              {kinds[key]}
            </label>)}
          </div>
          {form.diagnosis && <p className="text-muted">自动诊断还需在事件中心逐条策略授权。按原事件等级筛选，仅发送结果状态、时间和短编号。</p>}
          <div className="grid grid-cols-2 gap-3">
            <label>告警等级
              <select className="field mt-1" value={form.minimum} disabled={!form.alert && !form.diagnosis}
                onChange={e => patch({ minimum: e.target.value === 'warning' ? 'warning' : 'critical' })}>
                <option value="critical">仅严重</option><option value="warning">警告及严重</option>
              </select>
            </label>
            <label>暂停自动推送
              <select className="field mt-1" value={form.muteMinutes ?? ''} onChange={e => patch({ muteMinutes: e.target.value ? Number(e.target.value) : undefined })}>
                <option value="">{muted ? '保持静默' : '不静默'}</option>
                {muted && <option value="0">解除静默</option>}
                <option value="15">15 分钟</option><option value="60">1 小时</option>
                <option value="480">8 小时</option><option value="1440">24 小时</option>
              </select>
            </label>
          </div>
          <div className="flex flex-wrap gap-4">
            <label className="flex items-center gap-1.5 font-medium"><input type="checkbox" checked={form.enabled}
              onChange={e => patch({ enabled: e.target.checked })} />启用自动推送</label>
            <label className="flex items-center gap-1.5"><input type="checkbox" checked={form.independent}
              onChange={e => patch({ independent: e.target.checked })} />允许独立巡检节点推送</label>
          </div>
          <p className="text-muted">群内仅显示事件类型、时间、短编号和相关数值。静默或失败的消息不补发。</p>
          <div className="flex flex-wrap items-center gap-2">
            <button className="btn btn-primary h-8 px-3" disabled={!changed} onClick={() => void save()}>保存设置</button>
            <button className="btn btn-secondary h-8 px-3" disabled={!saved.configured || changed} onClick={() => void test()}>发送测试</button>
            <button className="btn btn-ghost ml-auto h-8 text-danger" disabled={!saved.configured} onClick={() => void clear()}>清除配置</button>
          </div>
        </fieldset>
        <div className="min-w-0 space-y-3">
          <div className="rounded-lg bg-brand-soft/40 p-3">
            <h3 className="mb-1 font-medium text-brand">测试消息预览</h3>
            <p className="leading-5">{saved.preview}</p>
          </div>
          <h3 className="font-medium">最近投递 <span className="text-muted">· 最多 100 条</span></h3>
          {!saved.history.length && <p className="py-5 text-center text-muted">暂无投递记录</p>}
          <ol className="max-h-60 divide-y divide-line overflow-auto">
            {saved.history.map(row => <li key={row.id} className="space-y-1 py-2">
              <div className="flex flex-wrap items-center gap-2">
                <span>{kinds[row.kind]}</span>
                <span className={row.status === 'sent' ? 'text-success' : row.status === 'muted' ? 'text-muted' : 'text-danger'}>{labels[row.status]}</span>
                <span className="ml-auto text-muted">{new Date(row.at).toLocaleString()}</span>
              </div>
              {row.source && <p className="break-all font-mono text-muted">
                {row.independent && '独立节点 · '}#{row.reference} · {row.kind === 'fault' ? '故障' : row.kind === 'diagnosis' ? '事件' : '运行'} {row.source}
              </p>}
            </li>)}
          </ol>
        </div>
      </div>}
    </section>
  )
}
