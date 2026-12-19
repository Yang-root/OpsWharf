import { useEffect, useRef, useState } from 'react'
import type { FaultEventDetail } from '@shared/api'
import type { CaseFault, IncidentCase, IncidentCaseInput, IncidentDetail } from '@shared/incidents'
import { confirmAction } from '../../lib/feedback'
import { useFaultStore } from '../../stores/fault.store'
import { useUiStore } from '../../stores/ui.store'
import { PostmortemDialog } from '../fault/PostmortemDialog'

const button = 'btn btn-secondary h-8 px-3 text-[12px]'
const statuses = {
  open: '待诊断', diagnosing: '诊断中', 'waiting-confirm': '待确认', recovering: '恢复中',
  verifying: '验证中', recovered: '已恢复', failed: '未恢复', stopped: '已停止', interrupted: '已中断'
}
const drafts = { draft: '待审核', approved: '已批准', rejected: '已驳回' }
const checks = { recovered: '待核实', 'not-recovered': '验证未通过', uncertain: '待核实', stopped: '验证已停止' }

function describe(fault: CaseFault) {
  return [fault.container, statuses[fault.status], new Date(fault.createdAt).toLocaleString(), fault.id.slice(0, 8)].join(' · ')
}

export function IncidentCaseView({ item, expanded, toggle, changed }: {
  item: IncidentDetail
  expanded: boolean
  toggle: () => void
  changed: () => void
}) {
  const [record, setRecord] = useState<IncidentCase>()
  const [selected, setSelected] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [review, setReview] = useState<FaultEventDetail>()
  const serial = useRef(0)
  const candidate = record?.candidates.find(f => f.id === selected)
  const editable = item.status !== 'closed'

  async function load(action: IncidentCaseInput['action'] = 'view', open?: 'fault' | 'draft') {
    if (!item.connectionId) return
    if (action === 'link' && (!candidate || !await confirmAction({
      title: '关联这条处置记录？', confirmLabel: '确认关联',
      message: item.resource + ' · ' + describe(candidate) +
        '。请核对本次实际处置。故障结束后将尝试生成待审核复盘，保留已有记录。'
    }))) return
    if (action === 'unlink' && !await confirmAction({
      title: '解除处置关联？', confirmLabel: '确认解除', danger: true,
      message: '解除后不再跟踪这条故障。已有处置记录和复盘将保留。'
    })) return
    const current = ++serial.current
    setBusy(true)
    setError('')
    try {
      const response = await window.api.incidents.case({
        incidentId: item.id, connectionId: item.connectionId, version: item.version, action,
        ...(action === 'link' ? { faultId: selected } : {})
      })
      if (serial.current !== current) return
      if (!response.ok) {
        setRecord(undefined)
        setError(response.error)
        return
      }
      const data = response.data
      setRecord(data)
      setSelected('')
      if (action === 'link' || action === 'unlink') changed()
      if (!open) return
      const id = data.linked?.id
      if (!id || id !== record?.linked?.id || (open === 'draft' && !data.draft)) {
        setError('处置或复盘已变更，请核对后重试。')
        return
      }
      if (open === 'fault') {
        await useFaultStore.getState().select(id)
        if (serial.current === current && useFaultStore.getState().detail?.id === id) useUiStore.getState().setView('fault')
        else setError('无法打开处置记录，请刷新。')
      } else {
        const fault = await window.api.fault.detail(id)
        if (serial.current !== current) return
        if (fault.connectionId !== item.connectionId || fault.id !== id || (item.env && fault.env !== item.env)) {
          setError('关联目标已变化，请重新核对。')
          return
        }
        setReview(fault)
      }
    } catch {
      if (serial.current === current) setError('无法核对处置结果，请刷新事件。')
    } finally {
      if (serial.current === current) setBusy(false)
    }
  }

  useEffect(() => {
    if (expanded) void load()
    return () => { ++serial.current }
  }, [expanded, item.connectionId, item.version])

  return <div className="space-y-2 rounded-lg border border-line p-3">
    <div className="flex items-center gap-2">
      <button className={button} aria-expanded={expanded} disabled={busy} onClick={toggle}>处置与复盘</button>
      {busy && <span className="text-muted">正在核对…</span>}
      {expanded && item.connectionId && <button className={button + ' ml-auto'} disabled={busy}
        onClick={() => void load()}>刷新处置</button>}
    </div>
    {expanded && <fieldset className="min-w-0 space-y-2" disabled={busy}>
      {!item.connectionId && <p className="text-muted">请先绑定有效的 SSH 连接。</p>}
      {item.connectionId && !record && error && <p className="text-muted">容器处置仅支持已保存的 SSH 连接。</p>}
      {error && <p role="alert" className="text-danger">{error}</p>}
      {item.connectionId && record && <>
        {record.unavailable && <p className="text-danger">原处置记录已不可用，验证结果待核实。</p>}
        {!record.linked && !record.unavailable && (editable ? <>
          <p className="text-muted">仅列出同一连接和环境的故障，时间范围为事件发生前 24 小时至最近观察后 24 小时。</p>
          {record.candidates.length ? <div className="flex items-center gap-2">
            <select className="field min-w-0 flex-1" aria-label="处置故障" value={selected} onChange={e => setSelected(e.target.value)}>
              <option value="">请选择实际处置的故障</option>
              {record.candidates.map(f => <option value={f.id} key={f.id}>{describe(f)}</option>)}
            </select>
            <button className={button} disabled={!candidate} onClick={() => void load('link')}>关联处置</button>
          </div> : <p>暂无符合条件的故障。</p>}
        </> : <p>事件已关闭，未关联处置记录。</p>)}
        {record.linked && <>
          <p>{describe(record.linked)}</p>
          <p>{record.verified && record.linked.status === 'recovered' && record.verification === 'recovered'
            ? '容器验证通过' : record.verification ? checks[record.verification] : '待核实'} · 验证尝试 {record.attempts} 次</p>
          <p>复盘 · {record.draft ? drafts[record.draft.status] : record.terminal ? '暂无草稿，可重试生成' : '等待处置结束'}</p>
          <p className="text-muted">容器验证仅反映该容器的状态。复盘需人工审核后才能入库。</p>
        </>}
        <div className="flex flex-wrap gap-2">
          {record.linked && <button className={button} onClick={() => void load('view', 'fault')}>查看处置</button>}
          {record.linked && record.draft && <button className={button} onClick={() => void load('view', 'draft')}>查看复盘</button>}
          {record.linked && record.terminal && !record.draft && <button className={button} onClick={() => void load('retry')}>重试生成</button>}
          {editable && (record.linked || record.unavailable) &&
            <button className={button + ' ml-auto'} onClick={() => void load('unlink')}>解除关联</button>}
        </div>
      </>}
    </fieldset>}
    {review && <PostmortemDialog event={review} onClose={() => { setReview(undefined); void load() }} />}
  </div>
}
