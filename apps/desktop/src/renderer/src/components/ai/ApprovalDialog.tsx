import { useEffect, useRef, useState } from 'react'
import { Clock3, ShieldAlert } from 'lucide-react'
import type { AiApprovalRequest } from '@shared/api'
import { APPROVAL_RISK_LABELS, isHighOrCriticalRisk } from '../../../../shared/contracts/approval'
import { useAiStore } from '../../stores/ai.store'
import { useLayoutStore } from '../../stores/layout.store'
import { ChangePreviewBlock } from './ChangePreviewBlock'

interface Props {
  request: AiApprovalRequest
  respond: (optionId: string | null, confirmed: boolean, revise?: boolean) => Promise<void>
  canRevise?: boolean
}

/** 保留向后兼容的模态审批组件；144 主路径已升级为对话内 AgentApprovalCard。 */
export function ApprovalDialog({ request, respond, canRevise }: Props) {
  const ref = useRef<HTMLDialogElement>(null)
  const sending = useRef(false)
  const [busy, setBusy] = useState(false)
  const [confirmed, setConfirmed] = useState(false)
  const [error, setError] = useState('')
  const allow = request.options.find((option) => option.kind === 'allow_once')
  const extra =
    request.requiresProdConfirm || isHighOrCriticalRisk(request.risk) || request.env === 'prod'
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
    <dialog
      ref={ref}
      data-approval={request.id}
      aria-label="是否执行本次操作"
      className="m-auto w-[min(92vw,640px)] rounded-2xl border border-line bg-panel p-5 text-sm text-ink shadow-xl backdrop:bg-black/40"
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.preventDefault()
        event.stopPropagation()
      }}
      onCancel={(event) => {
        event.preventDefault()
        void submit(null)
      }}
    >
      <div className="flex items-start justify-between gap-3">
        <h2 className="break-all text-base font-semibold">审批请求：{request.title}</h2>
        <button
          type="button"
          className="btn btn-ghost"
          disabled={busy}
          onClick={() => void submit(null)}
        >
          关闭并拒绝
        </button>
      </div>
      <p className="my-3 font-medium">
        是否执行本次操作？{' '}
        {request.env ? { prod: '生产', test: '测试', local: '本地' }[request.env] : '环境未标注'} ·{' '}
        {APPROVAL_RISK_LABELS[request.risk]}
      </p>
      {request.preview ? (
        <div className="max-h-[46vh] overflow-auto">
          <ChangePreviewBlock preview={request.preview} />
        </div>
      ) : (
        request.detail && (
          <div className="my-3">
            <p className="mb-1 text-xs text-muted">本次将执行的操作</p>
            <pre className="max-h-[40vh] overflow-auto whitespace-pre-wrap break-all rounded-lg bg-panel-soft p-3 text-xs select-text">
              {request.detail}
            </pre>
          </div>
        )
      )}
      <div className="my-3 break-all text-xs text-muted">
        {request.planHash && <div>计划 {request.planHash}</div>}
        {request.preview?.previewHash && request.preview.previewHash !== request.planHash && (
          <div>预演基线 {request.preview.previewHash}</div>
        )}
        {request.taskId && (
          <div>
            任务 {request.taskId} {request.stepId}
          </div>
        )}
        本次审批 {request.id}{' '}
        {request.expiresAt && <> · {new Date(request.expiresAt).toLocaleTimeString()} 到期</>}
      </div>
      {extra && (
        <label className="mb-3 flex items-center gap-2 text-warn">
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(event) => setConfirmed(event.target.checked)}
          />
          我已核对{request.env === 'prod' ? '生产环境' : ''}目标、影响范围与恢复条件
        </label>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        {canRevise && (
          <button
            className="btn btn-ghost"
            disabled={busy}
            onClick={() => void submit(null, true)}
          >
            退回修改
          </button>
        )}
        <button className="btn btn-ghost" disabled={busy} onClick={() => void submit(null)}>
          拒绝
        </button>
        {allow && (
          <button
            className="btn btn-primary"
            disabled={busy || (!!extra && !confirmed)}
            onClick={() => void submit(allow.optionId)}
          >
            仅批准并执行本次操作
          </button>
        )}
      </div>
    </dialog>
  )
}

/**
 * 144 顶部非阻塞审批提醒条（Q3 拍板）：
 * 仅当 AI 面板收起或当前停留在 Copilot 模式时显示，避免阻塞工作区；
 * 点击「前往审批」展开 AI 面板、切至 Agent 并滚动定位至对话内 AgentApprovalCard。
 */
export function AgentApprovalHost() {
  const request = useAiStore((state) => state.approval)
  const respond = useAiStore((state) => state.respondApproval)
  const aiCollapsed = useLayoutStore((state) => state.aiCollapsed)
  const aiMode = useLayoutStore((state) => state.aiMode)
  const setAiCollapsed = useLayoutStore((state) => state.setAiCollapsed)
  const setAiMode = useLayoutStore((state) => state.setAiMode)
  const [remainingSec, setRemainingSec] = useState(60)

  const needsBanner = Boolean(request) && (aiCollapsed || aiMode !== 'agent')

  useEffect(() => {
    if (!request || !needsBanner) return
    const expiresAt = request.expiresAt ?? Date.now() + 60_000
    const tick = () => setRemainingSec(Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000)))
    tick()
    const timer = window.setInterval(tick, 500)
    return () => window.clearInterval(timer)
  }, [request, needsBanner])

  useEffect(() => {
    if (!request || !needsBanner) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return
      if (event.key !== 'Escape') return
      if (document.querySelector('.dialog-backdrop, [aria-modal="true"]')) return
      event.preventDefault()
      event.stopPropagation()
      void respond(null, false, request.id)
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [request, needsBanner, respond])

  if (!request || !needsBanner) return null

  const risk = request.assessment?.finalRisk ?? request.risk
  const riskClass = isHighOrCriticalRisk(risk)
    ? risk === 'critical'
      ? 'chip-danger'
      : 'chip-warn'
    : 'chip-info'

  const locateCard = (): void => {
    setAiMode('agent')
    setAiCollapsed(false)
    window.setTimeout(() => {
      const el = document.querySelector(`[data-approval="${request.id}"]`)
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }, 80)
  }

  return (
    <div
      data-approval-banner={request.id}
      role="status"
      aria-live="assertive"
      className="fixed left-1/2 top-10 z-40 flex w-[min(92vw,540px)] -translate-x-1/2 items-center gap-2.5 rounded-[20px] border border-line bg-panel px-3.5 py-2.5 text-[12.5px] text-ink shadow-[var(--app-shadow-pop)]"
    >
      <ShieldAlert size={16} className="shrink-0 text-warn" aria-hidden />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className={`chip ${riskClass}`}>{APPROVAL_RISK_LABELS[risk]}</span>
          <span className="truncate font-semibold text-ink">{request.title}</span>
        </div>
        <p className="mt-0.5 flex items-center gap-1 text-[11.5px] text-muted">
          <Clock3 size={11} aria-hidden />
          <span>待审批 · {remainingSec}s 后自动拒绝</span>
        </p>
      </div>
      <button
        type="button"
        onClick={() => void respond(null, false, request.id)}
        className="btn btn-ghost h-7 shrink-0 px-2.5 text-[12px] text-danger"
      >
        拒绝
      </button>
      <button
        type="button"
        onClick={locateCard}
        className="btn btn-primary h-7 shrink-0 px-3 text-[12px]"
      >
        前往审批
      </button>
    </div>
  )
}
