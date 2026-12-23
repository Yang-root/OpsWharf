import { useEffect, useState } from 'react'
import { Boxes, Loader2 } from 'lucide-react'
import type { KubeRequest, KubeResult } from '@shared/infra'
import { useConnectionStore } from '../../stores/connection.store'

const tabs = ['集群接入', '发布与恢复', '状态与日志'] as const
const example = [
  'apiVersion: apps/v1', 'kind: Deployment', 'metadata:', '  name: web', '  namespace: default',
  'spec:', '  replicas: 1', '  selector:', '    matchLabels: {app: web}', '  template:',
  '    metadata:', '      labels: {app: web}', '    spec:', '      containers:',
  '        - name: web', '          image: nginx:1.27'
].join('\n')
const button = 'btn btn-secondary h-8 px-3 text-[12px]'
const primary = 'btn btn-primary h-8 px-3 text-[12px]'

export function KubeWizard({ initialId, initialPod }: { initialId?: string; initialPod?: string }) {
  const connections = useConnectionStore(s => s.items)
  const load = useConnectionStore(s => s.load)
  const loaded = useConnectionStore(s => s.loaded)
  const [id, select] = useState(initialId ?? '')
  const targets = connections.filter(c => c.type === 'ssh')
  const selected = targets.find(c => c.id === id)
  useEffect(() => { if (!loaded) void load() }, [loaded,load])
  return <details open={initialId ? true : undefined} className="rounded-2xl border border-line bg-panel p-3">
    <summary className="cursor-pointer font-medium"><Boxes size={14} className="mr-2 inline text-brand" />
      Kubernetes · SSH 集群向导
    </summary>
    <div className="mt-3 flex flex-wrap items-center gap-3">
      <label className="w-64">SSH 目标
        <select className="field mt-1" value={selected?.id ?? ''} onChange={e => select(e.target.value)}>
          <option value="">请选择已保存的连接</option>
          {targets.map(c => <option key={c.id} value={c.id}>{c.name} · {c.env}</option>)}
        </select>
      </label>
      <p className="text-muted">{targets.length ? 'kubectl 在所选主机运行。每个 SSH 连接绑定一个命名空间。' : '请先在连接管理中添加 SSH 主机。'}</p>
    </div>
    {selected && <Steps key={selected.id + selected.updatedAt} connectionId={selected.id} revision={selected.updatedAt}
      fromGraph={id === initialId} pod={id === initialId ? initialPod : undefined} />}
  </details>
}

function Steps({ connectionId, revision, fromGraph, pod: initialPod }: Pick<KubeRequest,'connectionId'|'revision'|'pod'> & {fromGraph:boolean}) {
  const [tab, setTab] = useState<number>(fromGraph ? 2 : 0)
  const [mode, setMode] = useState('kubectl')
  const [namespace, setNamespace] = useState('default')
  const [writable, setWritable] = useState(false)
  const [manifest, setManifest] = useState('')
  const [runId, setRunId] = useState('')
  const [kind, setKind] = useState(initialPod ? 'logs' : 'pods')
  const [pod, setPod] = useState(initialPod ?? '')
  const [result, setResult] = useState<KubeResult>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  function clear() { setError(''); setResult(undefined) }
  async function submit(args: Omit<KubeRequest,'connectionId'|'revision'>) {
    if (busy) return
    setBusy(true)
    clear()
    try {
      const value = await window.api.infra.kube({ ...args, connectionId, revision })
      setResult(value)
      if (value.runId) setRunId(value.runId)
    } catch (err) { setError(err instanceof Error ? err.message : '无法完成集群请求') }
    finally { setBusy(false) }
  }
  return <fieldset disabled={busy} className="mt-3 min-w-0 space-y-3 border-t border-line pt-3">
    <div className="flex flex-wrap gap-2">{tabs.map((label,i) => <button key={label} className={i === tab ? primary : button}
      aria-pressed={i === tab} onClick={() => { clear(); setTab(i) }}>{label}</button>)}</div>
    {tab === 0 && <>
      <div className="flex flex-wrap items-center gap-3">
        <div className="w-60"><select className="field" aria-label="集群来源" value={mode}
          onChange={e => { setMode(e.target.value); setWritable(false); clear() }}>
          <option value="kubectl">已有集群 · 默认 kubeconfig</option>
          <option value="k3s">已有集群 · k3s</option>
          <option value="create">新建单节点 k3s · 测试环境</option>
        </select></div>
        {mode !== 'create' ? <>
          <div className="w-40"><input className="field" value={namespace} aria-label="命名空间" placeholder="命名空间"
            onChange={e => { setNamespace(e.target.value); clear() }} /></div>
          <label><input type="checkbox" checked={writable} onChange={e => { setWritable(e.target.checked); clear() }} /> 允许审批发布</label>
          <button className={button} disabled={!namespace} onClick={() => void submit({ action:'import',namespace,writable,k3s: mode === 'k3s' })}>验证并申请纳管</button>
        </> : <button className={button} onClick={() => void submit({ action:'clusterPlan' })}>生成集群计划</button>}
      </div>
      <p className="text-muted">{mode === 'create' ?
        '需要独立 root 测试机、预置 /opt/opswharf/k3s 和桌面 OPSWHARF_K3S_SHA256。就绪后只读纳管 default。' :
        '使用远端可信配置，文件权限需为 0600 或 0400。仅在本地加密保存引用。'}</p>
    </>}
    {tab === 1 && <>
      <p className="text-muted">单份 Deployment YAML，命名空间须与纳管范围一致。请勿填入凭据。</p>
      <textarea className="w-full rounded border border-line bg-canvas p-3 font-mono" rows={10} aria-label="Deployment YAML"
        value={manifest} onChange={e => { clear(); setManifest(e.target.value) }} placeholder={example} />
      <div className="flex flex-wrap items-center gap-2">
        <button className={button} disabled={!!manifest} onClick={() => { clear(); setManifest(example) }}>填入示例</button>
        <button className={button} disabled={!manifest} onClick={() => void submit({action:'workloadPlan',manifest})}>服务端预检</button>
        <div className="w-72"><input className="field" value={runId} aria-label="原发布编号" placeholder="原发布编号"
          onChange={e => { setRunId(e.target.value); clear() }} /></div>
        <button className={button} disabled={!runId} onClick={() => void submit({action:'rollback',runId})}>核对并申请恢复</button>
      </div>
    </>}
    {tab === 2 && <div className="flex flex-wrap items-center gap-2">
      <div className="w-44"><select className="field" aria-label="集群资源" value={kind} onChange={e => { clear(); setKind(e.target.value) }}>
        {['pods','deployments','services','ingresses','events','logs'].map(k => <option key={k}>{k}</option>)}
      </select></div>
      {kind === 'logs' && <div className="w-56"><input className="field" aria-label="Pod 名称" placeholder="完整 Pod 名称" value={pod}
        onChange={e => { setPod(e.target.value); clear() }} /></div>}
      <button className={button} disabled={kind === 'logs' && !pod} onClick={() => void submit(kind === 'logs' ? { action:'logs',pod }
        : kind === 'events' ? { action:'events' } : { action:'status',kind })}>查询集群</button>
    </div>}
    {busy && <p role="status"><Loader2 size={14} className="mr-2 inline animate-spin" />正在核对目标及执行回执，请留意系统审批窗口</p>}
    {error && <p role="alert" className="break-all text-danger">{error}</p>}
    {result && <section className="space-y-2 rounded-md bg-canvas p-3">
      <p role="status" className={'whitespace-pre-wrap break-all ' + (result.status === 'manual_takeover' ? 'text-warn' : '')}>{result.summary}</p>
      {result.runId && <p className="select-text break-all">发布编号 {result.runId}</p>}
      {result.planHash && <p className="select-text break-all font-mono text-muted">{result.planHash}</p>}
      {result.status === 'planned' && <button className={primary} onClick={() => void submit({ action: tab === 0 ? 'create' : 'apply',
        planId: result.planId, planHash: result.planHash })}>核对计划并申请执行</button>}
      {result.rows?.map((row,i) => <div key={i} className="border-t border-line pt-2">
        <span className={row.warning ? 'text-warn' : ''}>{row.name} · {row.state}</span>
        <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-all text-muted">{row.detail}</pre>
      </div>)}
    </section>}
  </fieldset>
}
