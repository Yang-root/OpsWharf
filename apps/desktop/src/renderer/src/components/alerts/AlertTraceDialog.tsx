import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { RefreshCw, X } from 'lucide-react'
import type { AlertTrace, TraceRequest } from '@shared/alert-trace'
import { useUiStore } from '../../stores/ui.store'
import { useFaultStore } from '../../stores/fault.store'

const secondary = 'btn btn-secondary h-8 px-3 text-[12px]'
const groups = [
  ['facts','触发与运行'], ['evidence','历史证据'], ['hypotheses','未证实推测'],
  ['receipts','审批与回执'], ['gaps','未完成与缺口'], ['next','下一步']
] as const

export function AlertTraceDialog({ id, close, openIncident }: {
  id: string; close: () => void; openIncident: (id: string) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [data, show] = useState<AlertTrace>()
  const [entry, edit] = useState('')
  const [notice, tell] = useState('')
  const [error, fail] = useState('')
  const [busy, setBusy] = useState(false)
  const request = useRef(0)
  const pending = useRef(false)
  const [unlink, setUnlink] = useState(false)

  async function load(action: TraceRequest['action'] = 'view') {
    if (pending.current) return
    const item = action === 'link' ? data?.candidate : data?.incident
    const token = ++request.current
    pending.current = true
    setBusy(true)
    fail('')
    tell('')
    setUnlink(false)
    try {
      const result = await window.api.incidents.trace({ notificationId: id, action,
        incidentId: action === 'check' ? entry.trim() : item?.id, version: item?.version })
      if (token !== request.current) return
      if (!result.ok) {
        fail(result.error)
        if (action !== 'check') show(undefined)
        return
      }
      show(result.data)
      if (action !== 'check') edit('')
    } catch {
      if (token === request.current) { fail('读取失败，请刷新后核对本地记录。'); show(undefined) }
    } finally {
      if (token === request.current) { pending.current = false; setBusy(false) }
    }
  }
  useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    void load()
    return () => { request.current++; pending.current = false; node.close() }
  }, [id])

  async function copy() {
    if (!data) return
    try { await navigator.clipboard.writeText(data.handover); tell('交班摘要已复制') }
    catch { fail('复制失败，可直接选择摘要文字。') }
  }

  async function locate(kind: 'incident' | 'fault', targetId: string) {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    const token = ++request.current
    try {
      const fresh = await window.api.incidents.trace({ action:'view', notificationId:id })
      if (token !== request.current) return
      if (!fresh.ok || !(kind === 'incident' ? fresh.data.incident?.id === targetId :
        fresh.data.faults.some(f => f.id === targetId))) {
        show(undefined)
        fail('关联已变化，请刷新后核对。')
        return
      }
      if (kind === 'incident') openIncident(targetId)
      else {
        const { alertPosition } = useUiStore.getState()
        if (!alertPosition.trace || alertPosition.trace.notificationId !== id) return
        void useFaultStore.getState().select(targetId)
        useUiStore.setState({ view:'fault', destination:undefined,
          alertPosition:{ ...alertPosition, trace:{ ...alertPosition.trace, section:'fault', targetId } } })
      }
    } catch { fail('暂时无法核对关联，请刷新。') }
    finally { pending.current = false; setBusy(false) }
  }

  return createPortal(<dialog aria-label="告警追溯" ref={dialog} onCancel={close}
    onKeyDown={e => e.stopPropagation()}
    className="m-auto w-[740px] max-w-[94vw] rounded-2xl border border-line bg-panel p-0 text-ink shadow-xl backdrop:bg-black/25">
    <div className="flex max-h-[85vh] flex-col text-[13px]">
      <header className="flex items-center gap-2 border-b border-line px-5 py-3">
        <strong>告警追溯</strong><span className="text-[12px] text-muted">仅查看本地历史</span>
        <button aria-label="刷新追溯" className="icon-btn ml-auto" disabled={busy} onClick={() => void load()}><RefreshCw size={14}/></button>
        <button aria-label="返回通知" className="icon-btn" onClick={close}><X size={15}/></button>
      </header>
      {error && <p role="alert" className="px-5 py-3 text-danger">{error}</p>}
      {busy && !data && <p className="p-5 text-muted">正在核对运行编号与目标…</p>}
      {data && <div className="select-text space-y-4 overflow-y-auto break-words px-5 py-4">
        {groups.map(([key,title]) => data[key].length > 0 && <section key={key} className="space-y-1">
          <h3 className="font-medium">{title}</h3>
          {data[key].map((line,i) => <p key={i} className={key === 'gaps' ? 'text-warn' : 'text-muted'}>{line}</p>)}
        </section>)}
        <section className="space-y-2 border-t border-line pt-3">
          {data.incident && <div className="flex flex-wrap items-center gap-2">
            <button className={secondary} disabled={busy} onClick={() => void locate('incident',data.incident!.id)}>查看关联事件</button>
            {data.incident.manual && <button className={secondary} disabled={busy}
              onClick={() => unlink ? void load('unlink') : setUnlink(true)}>{unlink ? '确认解除人工关联' : '解除人工关联'}</button>}
          </div>}
          {data.faults.map(f => <button className={secondary} key={f.id} disabled={busy}
            onClick={() => void locate('fault',f.id)}>查看故障与复盘 · {f.id}</button>)}
          {data.canLink && <>
            <div className="flex gap-2">
              <input className="field min-w-0 flex-1" placeholder="粘贴同一目标的完整事件编号" aria-label="事件完整编号"
                value={entry} disabled={busy} onChange={e => { edit(e.target.value); show({...data,candidate:undefined}) }} />
              <button className={secondary} disabled={!entry.trim() || busy} onClick={() => void load('check')}>核对事件</button>
            </div>
            {data.candidate && <div className="space-y-2">
              <p>{data.candidate.label} · {data.candidate.id}</p>
              <button className={secondary} disabled={busy} onClick={() => void load('link')}>确认建立人工关联</button>
            </div>}
          </>}
        </section>
      </div>}
      <footer className="flex items-center gap-3 border-t border-line px-5 py-3">
        <span role="status" className="text-success">{notice}</span>
        <button className="btn btn-primary ml-auto h-8 px-3" disabled={busy || !data} onClick={() => void copy()}>复制交班摘要</button>
      </footer>
    </div>
  </dialog>, document.body)
}
