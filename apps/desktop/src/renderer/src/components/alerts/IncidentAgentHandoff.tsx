import { useEffect, useRef, useState } from 'react'
import type { IncidentDetail } from '@shared/incidents'
import { useAiStore } from '../../stores/ai.store'
import { useLayoutStore } from '../../stores/layout.store'
import { incidentAgentOptions } from './incident-agent-options'

const button = 'btn btn-secondary h-8 px-3 text-[12px]'

async function loadOptions(item: IncidentDetail) {
  const [detail, connections] = await Promise.all([
    window.api.incidents.detail(item.id),window.api.connections.list()
  ])
  if (!detail.ok || detail.data.version !== item.version || detail.data.connectionId !== item.connectionId)
    return []
  const ssh = connections.some(c => c.id === item.connectionId && c.type === 'ssh')
  const topology = ssh ? await window.api.incidents.topology() : undefined
  return incidentAgentOptions(detail.data,connections,topology?.ok ? topology.data.routes : [])
}

export function IncidentAgentHandoff({item}: {item: IncidentDetail}) {
  const [options,setOptions] = useState<ReturnType<typeof incidentAgentOptions>>([])
  const [id,setId] = useState('')
  const [error,setError] = useState('')
  const [busy,setBusy] = useState(false)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  },[])
  const selected = options.find(o => o.id === id)

  async function prepare() {
    setBusy(true)
    setError('')
    try {
      const latest = await loadOptions(item)
      if (!mounted.current) return
      if (!latest.length) {
        setOptions([])
        setId('')
        setError('事件或连接已变更，请刷新事件后重试。')
        return
      }
      if (!selected) { setOptions(latest); return }
      const current = latest.find(o => o.id === id)
      if (!current || JSON.stringify(current) !== JSON.stringify(selected)) {
        setOptions(latest)
        setId('')
        setError('资源或授权已变更，请重新选择交接范围。')
        return
      }
      const text = '请分析当前事件' + (id ? '，按选定的服务拓扑核查' : '，仅参考当前连接的本地记录') +
        '，列出已知事实、可能影响、证据缺口和下一步建议。不要执行变更。'
      if (!useAiStore.getState().handoff(current.scope,text)) {
        setError('请先处理 Agent 草稿或等待当前任务结束，再交接。')
        return
      }
      const layout = useLayoutStore.getState()
      layout.setAiMode('agent')
      layout.setAiCollapsed(false)
      setOptions([])
      setId('')
    } catch {
      setError('无法核对交接范围，请刷新事件后重试。')
    } finally { setBusy(false) }
  }

  return <section className="space-y-2">
    {!selected ? <button className={button} disabled={busy} onClick={() => void prepare()}>交给 Agent</button> :
      <fieldset disabled={busy} className="space-y-2 rounded-lg border border-line p-3">
        <label className="block">交接范围
          <select className="field mt-1" aria-label="交接范围" value={id} onChange={e => setId(e.target.value)}>
            {options.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
          </select>
        </label>
        <p>{selected.summary}</p>
        <p className="text-muted">仅预填事件编号、版本和任务范围。在对话中确认后再发送。</p>
        <div className="flex gap-2">
          <button className={button} onClick={() => void prepare()}>预填到对话</button>
          <button className={button} onClick={() => { setId(''); setOptions([]); setError('') }}>取消</button>
        </div>
      </fieldset>}
    {error && <p role="alert" className="text-danger">{error}</p>}
  </section>
}
