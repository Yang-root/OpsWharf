import { useEffect, useRef, useState } from 'react'
import type { AiApprovalRequest } from '@shared/api'
import { useAiStore } from '../../stores/ai.store'
import { ChangePreviewBlock } from './ChangePreviewBlock'

interface Props {
  request: AiApprovalRequest
  respond: (optionId: string | null, confirmed: boolean, revise?: boolean) => Promise<void>
  canRevise?: boolean
}

export function ApprovalDialog({request, respond, canRevise}: Props) {
  const ref = useRef<HTMLDialogElement>(null)
  const sending = useRef(false)
  const [busy, setBusy] = useState(false)
  const [confirmed, setConfirmed] = useState(false)
  const [error, setError] = useState('')
  const allow = request.options.find(option => option.kind === 'allow_once')
  const extra = request.requiresProdConfirm || request.risk === 'high' || request.env === 'prod'
  async function submit(option: string | null, revise = false) {
    if (sending.current) return
    sending.current = true
    setBusy(true)
    try {
      await respond(option, !!option && confirmed, revise)
    } catch {
      setError('提交失败，请核对当前审批状态。')
    } finally {
      sending.current = false
      setBusy(false)
    }
  }
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return (
    <dialog ref={ref} data-approval={request.id} aria-label="是否执行本次操作"
      className="m-auto w-[min(92vw,640px)] rounded-2xl border border-line bg-panel p-5 text-sm text-ink shadow-xl backdrop:bg-black/40"
      onKeyDown={event => { if (event.key === 'Enter') event.preventDefault(); event.stopPropagation() }}
      onCancel={event => { event.preventDefault(); void submit(null) }}>
      <div className="flex items-start justify-between gap-3">
        <h2 className="break-all text-base font-semibold">审批请求：{request.title}</h2>
        <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => void submit(null)}>关闭并拒绝</button>
      </div>
      <p className="my-3 font-medium">是否执行本次操作？ {request.env ? {prod:'生产', test:'测试', local:'本地'}[request.env] : '环境未标注'} · {{low:'低风险', medium:'中风险', high:'高风险'}[request.risk]}</p>
      {request.preview ? (
        <div className="max-h-[46vh] overflow-auto">
          <ChangePreviewBlock preview={request.preview} />
        </div>
      ) : (
        request.detail && (
          <div className="my-3">
            <p className="mb-1 text-xs text-muted">本次将执行的操作</p>
            <pre className="max-h-[40vh] overflow-auto whitespace-pre-wrap break-all rounded-lg bg-panel-soft p-3 text-xs select-text">{request.detail}</pre>
          </div>
        )
      )}
      <div className="my-3 break-all text-xs text-muted">
        {request.planHash && <div>计划 {request.planHash}</div>}
        {request.preview?.previewHash && request.preview.previewHash !== request.planHash && (
          <div>预演基线 {request.preview.previewHash}</div>
        )}
        {request.taskId && <div>任务 {request.taskId} {request.stepId}</div>}
        本次审批 {request.id} {request.expiresAt && <> · {new Date(request.expiresAt).toLocaleTimeString()} 到期</>}
      </div>
      {extra && <label className="mb-3 flex items-center gap-2 text-warn">
        <input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />
        我已核对{request.env === 'prod' ? '生产环境' : ''}目标、影响范围与恢复条件
      </label>}
      {error && <p role="alert">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        {canRevise && <button className="btn btn-ghost" disabled={busy} onClick={() => void submit(null,true)}>退回修改</button>}
        <button className="btn btn-ghost" disabled={busy} onClick={() => void submit(null)}>拒绝</button>
        {allow && <button className="btn btn-primary" disabled={busy || (!!extra && !confirmed)}
          onClick={() => void submit(allow.optionId)}>仅批准并执行本次操作</button>}
      </div>
    </dialog>
  )
}

export function AgentApprovalHost() {
  const request = useAiStore(state => state.approval)
  const respond = useAiStore(state => state.respondApproval)
  return request ? <ApprovalDialog key={request.id} request={request} canRevise
    respond={(option,confirmed,revise) => respond(option,confirmed,request.id,revise)} /> : null
}
