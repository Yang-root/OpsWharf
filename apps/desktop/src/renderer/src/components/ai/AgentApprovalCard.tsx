import { useEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  Clock3,
  Copy,
  Database,
  FileCode2,
  FolderCog,
  HardDrive,
  Package,
  RotateCcw,
  ServerCog,
  ShieldAlert,
  ShieldBan,
  ShieldCheck,
  Terminal,
  Trash2,
  XCircle
} from 'lucide-react'
import {
  Button as AriaButton,
  Checkbox as AriaCheckbox,
  Disclosure as AriaDisclosure,
  DisclosurePanel as AriaDisclosurePanel
} from 'react-aria-components'
import type {
  AiApprovalGrantLevel,
  AiApprovalRequest,
  AiApprovalRisk,
  ApprovalOperationCategory,
  Environment
} from '@shared/api'
import {
  APPROVAL_CATEGORY_LABELS,
  APPROVAL_GRANT_LEVEL_LABELS,
  APPROVAL_RISK_LABELS,
  isHighOrCriticalRisk
} from '../../../../shared/contracts/approval'
import { cx } from '../../lib/cx'
import { ChangePreviewBlock } from './ChangePreviewBlock'

export type ApprovalCardItem =
  | {
      kind: 'pending'
      approvalId: string
      request: AiApprovalRequest
    }
  | {
      kind: 'resolved'
      approvalId: string
      title: string
      toolName?: string
      category?: ApprovalOperationCategory
      finalRisk: AiApprovalRisk
      level: Exclude<AiApprovalGrantLevel, 'hard_blocked'>
      autoMatched?: boolean
      grantId?: string
      hitCount?: number
      maxHits?: number
      reviseFeedback?: string
      resolvedAt: number
    }
  | {
      kind: 'blocked'
      approvalId: string
      title: string
      toolName?: string
      category?: ApprovalOperationCategory
      ruleId?: string
      reason?: string
      saferAlternatives?: string[]
      blockedAt: number
    }

interface CategoryVisual {
  icon: typeof Terminal
  toneClass: string
}

const CATEGORY_VISUALS: Record<ApprovalOperationCategory, CategoryVisual> = {
  terminal_script: { icon: Terminal, toneClass: 'tone-amber' },
  file_write: { icon: FileCode2, toneClass: 'tone-blue' },
  package_install: { icon: Package, toneClass: 'tone-violet' },
  service_action: { icon: ServerCog, toneClass: 'tone-teal' },
  database_write: { icon: Database, toneClass: 'tone-violet' },
  k8s_deploy: { icon: FolderCog, toneClass: 'tone-blue' },
  storage_cleanup: { icon: Trash2, toneClass: 'tone-rose' },
  system_config: { icon: HardDrive, toneClass: 'tone-amber' },
  generic_write: { icon: ShieldAlert, toneClass: 'tone-amber' }
}

const ENV_LABEL: Record<Environment, string> = {
  prod: '生产',
  test: '测试',
  local: '本地'
}

function riskChipClass(risk: AiApprovalRisk): string {
  switch (risk) {
    case 'low':
      return 'chip-success'
    case 'medium':
      return 'chip-info'
    case 'high':
      return 'chip-warn'
    case 'critical':
      return 'chip-danger'
  }
}

function envChipClass(env?: Environment): string {
  if (env === 'prod') return 'chip-danger'
  if (env === 'test') return 'chip-warn'
  if (env === 'local') return ''
  return 'chip-warn'
}

export interface AgentApprovalCardProps {
  item: ApprovalCardItem
  respond?: (
    optionId: string | null,
    confirmedProd: boolean,
    revise?: boolean,
    reviseFeedback?: string
  ) => Promise<void>
  canRevise?: boolean
  grantActive?: boolean
  onRevokeGrant?: (grantId: string) => void | Promise<void>
}

/**
 * 144 对话内风险审批卡片（BoardUI v2 + React Aria）：
 * - pending 态：6 区完整审查要素、复用 135 ChangePreviewBlock、四级风险标色、诚实评估标题、
 *   60s 实时倒计时（≤ 1s 禁用允许按钮）、生产/高/极高强制二次确认、Esc 拒绝与 Ctrl+Enter 允许一次；
 * - resolved 态：原地收敛为脱敏回执卡（auto_allowed_session 紧凑展示 + 一键撤销）；
 * - blocked 态：柔红只读硬拦截警示卡，无任何允许按钮。
 */
export function AgentApprovalCard({
  item,
  respond,
  canRevise = true,
  grantActive = false,
  onRevokeGrant
}: AgentApprovalCardProps) {
  if (item.kind === 'blocked') {
    const visual = CATEGORY_VISUALS[item.category ?? 'generic_write']
    return (
      <section
        data-approval-card="blocked"
        data-approval-id={item.approvalId}
        aria-label="安全红线已拦截"
        className="my-2 overflow-hidden rounded-[20px] border border-danger/35 border-l-4 border-l-danger bg-panel p-3.5 text-[12.5px] text-ink shadow-[var(--app-shadow-card)]"
      >
        <div className="flex flex-wrap items-center gap-2">
          <span className={cx('flex h-7 w-7 shrink-0 items-center justify-center rounded-xl', visual.toneClass)}>
            <ShieldBan size={14} aria-hidden />
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate font-semibold text-ink">{item.title}</p>
            <p className="text-[11px] text-muted">
              {item.category ? APPROVAL_CATEGORY_LABELS[item.category] : '安全拦截'}
              {item.ruleId ? ` · 规则 ${item.ruleId}` : ''}
            </p>
          </div>
          <span className="chip chip-danger shrink-0">已硬拦截 · 零执行</span>
        </div>
        {item.reason && (
          <p className="mt-2 break-words rounded-xl bg-danger-bg px-2.5 py-2 text-[12px] leading-5 text-danger">
            {item.reason}
          </p>
        )}
        {item.saferAlternatives && item.saferAlternatives.length > 0 && (
          <div className="mt-2 rounded-xl bg-panel-soft px-2.5 py-2 text-[12px] text-muted">
            <p className="font-medium text-ink">安全替代建议</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-4">
              {item.saferAlternatives.map((alt, idx) => (
                <li key={idx} className="break-words">
                  {alt}
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>
    )
  }

  if (item.kind === 'resolved') {
    const visual = CATEGORY_VISUALS[item.category ?? 'generic_write']
    const Icon = visual.icon
    const isAllowed = item.level === 'once' || item.level === 'session'
    const StatusIcon = isAllowed
      ? CheckCircle2
      : item.level === 'revise'
        ? RotateCcw
        : item.level === 'timeout'
          ? Clock3
          : XCircle
    const statusChip = isAllowed
      ? 'chip-success'
      : item.level === 'revise'
        ? 'chip-info'
        : 'chip-danger'

    return (
      <section
        data-approval-card={item.autoMatched ? 'auto_allowed_session' : 'resolved'}
        data-approval-id={item.approvalId}
        data-approval-level={item.level}
        aria-label={`审批结果：${APPROVAL_GRANT_LEVEL_LABELS[item.level]}`}
        className="my-2 rounded-[20px] border border-line bg-panel-soft/75 px-3 py-2.5 text-[12px] text-ink shadow-[var(--app-shadow-card)]"
      >
        <div className="flex flex-wrap items-center gap-2">
          <span className={cx('flex h-6 w-6 shrink-0 items-center justify-center rounded-lg', visual.toneClass)}>
            <Icon size={12} aria-hidden />
          </span>
          <span className="min-w-0 flex-1 truncate font-medium text-ink" title={item.title}>
            {item.title}
          </span>
          <span className={cx('chip shrink-0', riskChipClass(item.finalRisk))}>
            {APPROVAL_RISK_LABELS[item.finalRisk]}
          </span>
          <span className={cx('chip shrink-0 gap-1', statusChip)}>
            <StatusIcon size={11} aria-hidden />
            {item.autoMatched
              ? `命中本次对话允许${
                  item.hitCount !== undefined && item.maxHits !== undefined
                    ? `（${item.hitCount}/${item.maxHits}）`
                    : ''
                }`
              : APPROVAL_GRANT_LEVEL_LABELS[item.level]}
          </span>
          {item.grantId && grantActive && onRevokeGrant && (
            <AriaButton
              onPress={() => void onRevokeGrant(item.grantId!)}
              className="btn btn-ghost h-6 px-2 text-[11.5px] text-danger"
            >
              撤销授权
            </AriaButton>
          )}
        </div>
        {item.reviseFeedback && (
          <p className="mt-1.5 break-words rounded-lg bg-panel px-2 py-1 text-[11.5px] text-muted">
            修改意见：{item.reviseFeedback}
          </p>
        )}
      </section>
    )
  }

  return (
    <PendingApprovalCard
      request={item.request}
      respond={respond}
      canRevise={canRevise}
    />
  )
}

function PendingApprovalCard({
  request,
  respond,
  canRevise
}: {
  request: AiApprovalRequest
  respond?: AgentApprovalCardProps['respond']
  canRevise: boolean
}) {
  const cardRef = useRef<HTMLElement>(null)
  const sending = useRef(false)
  const [busy, setBusy] = useState(false)
  const [confirmed, setConfirmed] = useState(false)
  const [reviseOpen, setReviseOpen] = useState(false)
  const [reviseFeedback, setReviseFeedback] = useState('')
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState('')
  const [remainingMs, setRemainingMs] = useState(() =>
    request.expiresAt ? Math.max(0, request.expiresAt - Date.now()) : 60_000
  )

  const allowOnce = request.options.find((opt) => opt.kind === 'allow_once')
  const allowSession = request.sessionGrantEligible
    ? request.options.find((opt) => opt.kind === 'allow_session')
    : undefined
  const finalRisk = request.assessment?.finalRisk ?? request.risk
  const needsSecondConfirm =
    request.requiresProdConfirm === true ||
    request.env === 'prod' ||
    isHighOrCriticalRisk(finalRisk)
  const nearExpiry = remainingMs <= 1_000
  const allowDisabled = busy || nearExpiry || (needsSecondConfirm && !confirmed)
  const sessionDisabled = busy || nearExpiry || needsSecondConfirm

  useEffect(() => {
    const expiresAt = request.expiresAt ?? Date.now() + 60_000
    const update = () => setRemainingMs(Math.max(0, expiresAt - Date.now()))
    update()
    const timer = window.setInterval(update, 250)
    return () => window.clearInterval(timer)
  }, [request.expiresAt, request.id])

  const submit = async (
    optionId: string | null,
    revise = false,
    feedback?: string
  ): Promise<void> => {
    if (!respond || sending.current) return
    sending.current = true
    setBusy(true)
    setError('')
    try {
      await respond(optionId, Boolean(optionId) && confirmed, revise, feedback)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '提交审批失败，请核对当前状态。')
    } finally {
      sending.current = false
      setBusy(false)
    }
  }

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return
      if (document.querySelector('.dialog-backdrop, [aria-modal="true"]')) return

      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        if (reviseOpen) {
          setReviseOpen(false)
          return
        }
        void submit(null, false)
        return
      }

      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        if (!allowOnce || allowDisabled || reviseOpen) return
        event.preventDefault()
        event.stopPropagation()
        void submit(allowOnce.optionId, false)
      }
    }

    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  })

  const category = request.category ?? 'generic_write'
  const visual = CATEGORY_VISUALS[category]
  const Icon = visual.icon
  const secondsLeft = Math.ceil(remainingMs / 1000)
  const progressPct = Math.max(0, Math.min(100, (remainingMs / 60_000) * 100))
  const assessment = request.assessment
  const assessmentHeading =
    assessment?.aiSource === 'model'
      ? 'AI 风险评估（确定性规则复核）'
      : '确定性规则与预演风险评估'

  const copyDetail = (): void => {
    const text =
      request.preview?.diffs
        .map((d) => d.unifiedDiff ?? d.contentPreview ?? '')
        .filter(Boolean)
        .join('\n\n') ||
      request.detail ||
      request.title
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    })
  }

  return (
    <section
      ref={cardRef}
      data-approval-card="pending"
      data-approval={request.id}
      data-approval-risk={finalRisk}
      role="region"
      aria-label={`风险审批卡片：${request.title}`}
      className="my-2.5 overflow-hidden rounded-[20px] border border-line bg-panel text-[12.5px] text-ink shadow-[var(--app-shadow-card)] transition-shadow hover:shadow-[var(--app-shadow-hover)]"
    >
      {/* 头部栏：类别图标 + 标题 + 四级风险 + 环境 + 60s 倒计时 */}
      <div className="relative border-b border-line/70 px-3.5 pb-3 pt-3">
        <div className="flex flex-wrap items-start gap-2.5">
          <span
            className={cx(
              'flex h-8 w-8 shrink-0 items-center justify-center rounded-xl',
              visual.toneClass
            )}
          >
            <Icon size={15} aria-hidden />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-medium text-muted">
                {APPROVAL_CATEGORY_LABELS[category]}
              </span>
              <span className={cx('chip', riskChipClass(finalRisk))}>
                {APPROVAL_RISK_LABELS[finalRisk]}
              </span>
              <span className={cx('chip', envChipClass(request.env))}>
                {request.env ? ENV_LABEL[request.env] : '环境未知'}
              </span>
              <span
                data-approval-countdown
                className={cx(
                  'chip ml-auto gap-1 font-mono',
                  secondsLeft <= 10 ? 'chip-danger' : 'chip-warn'
                )}
              >
                <Clock3 size={11} aria-hidden />
                {nearExpiry ? '即将超时…' : `${secondsLeft}s`}
              </span>
            </div>
            <h3 className="mt-1 break-words text-[13.5px] font-semibold leading-5 text-ink">
              {request.title}
            </h3>
          </div>
        </div>
        <div
          aria-hidden
          className="absolute inset-x-0 bottom-0 h-[2px] bg-line/40"
        >
          <div
            className={cx(
              'h-full transition-[width] duration-200',
              secondsLeft <= 10 ? 'bg-danger' : 'bg-brand'
            )}
            style={{ width: `${progressPct}%` }}
          />
        </div>
      </div>

      <div className="space-y-3 p-3.5">
        {/* 意图摘要与目标上下文条 */}
        <div className="space-y-2">
          {assessment?.intentSummary && (
            <p className="break-words text-[12.5px] leading-5 text-ink">
              {assessment.intentSummary}
            </p>
          )}
          {request.target && (
            <div className="flex flex-wrap gap-1.5 text-[11.5px] text-muted">
              {request.target.connectionName && (
                <span className="rounded-lg bg-panel-soft px-2 py-0.5 text-ink">
                  主机：{request.target.connectionName}
                </span>
              )}
              {request.target.hostSummary && (
                <span className="rounded-lg bg-panel-soft px-2 py-0.5 font-mono">
                  {request.target.hostSummary}
                </span>
              )}
              {request.target.workdir && (
                <span className="max-w-full truncate rounded-lg bg-panel-soft px-2 py-0.5 font-mono">
                  目录：{request.target.workdir}
                </span>
              )}
              {request.target.execUser && (
                <span className="rounded-lg bg-panel-soft px-2 py-0.5 font-mono">
                  用户：{request.target.execUser}
                </span>
              )}
              {request.preview && (
                <span className="rounded-lg bg-info-bg px-2 py-0.5 text-info">
                  {request.preview.source === 'dry_run_135' ? '135 预演哈希已绑定' : '工具预览已绑定'}
                </span>
              )}
            </div>
          )}
        </div>

        {/* 精确操作与差异区（直接复用 135 独立纯组件 ChangePreviewBlock） */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11.5px] font-medium text-muted">精确操作与差异</span>
            <AriaButton
              onPress={copyDetail}
              className="btn btn-ghost h-6 gap-1 px-2 text-[11px]"
            >
              <Copy size={11} aria-hidden />
              {copied ? '已复制' : '复制内容'}
            </AriaButton>
          </div>
          {request.preview ? (
            <ChangePreviewBlock preview={request.preview} compact />
          ) : (
            request.detail && (
              <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-2xl border border-line bg-panel-soft p-2.5 font-mono text-[11.5px] leading-5 select-text">
                {request.detail}
              </pre>
            )
          )}
        </div>

        {/* 确定性裁决与风险评估区 */}
        {assessment && (
          <div className="space-y-2 rounded-2xl border border-line bg-panel-soft/65 p-3 text-[12px]">
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <span
                data-assessment-heading
                className="flex items-center gap-1.5 font-semibold text-ink"
              >
                <ShieldCheck size={13} className="text-brand" aria-hidden />
                {assessmentHeading}
              </span>
              {assessment.reversibility === 'irreversible' && (
                <span className="chip chip-danger">不可自动回滚 · 禁止记住授权</span>
              )}
            </div>

            {assessment.elevatedByStaticRule && (
              <p className="flex items-start gap-1.5 rounded-xl bg-warn-bg px-2.5 py-1.5 text-[11.5px] text-warn">
                <AlertTriangle size={12} className="mt-0.5 shrink-0" aria-hidden />
                <span>
                  确定性安全策略已将风险定级为【{APPROVAL_RISK_LABELS[assessment.staticRisk]}
                  】（高于 AI 评估【{APPROVAL_RISK_LABELS[assessment.aiRisk]}】）。
                </span>
              </p>
            )}

            {assessment.reasons.length > 0 && (
              <ul className="list-disc space-y-0.5 pl-4 text-ink/90">
                {assessment.reasons.map((reason, idx) => (
                  <li key={idx} className="break-words">
                    {reason}
                  </li>
                ))}
              </ul>
            )}

            <dl className="grid grid-cols-1 gap-1.5 text-[11.5px] sm:grid-cols-2">
              <div className="rounded-xl bg-panel p-2">
                <dt className="font-medium text-muted">影响范围</dt>
                <dd className="mt-0.5 break-words text-ink">{assessment.impactScope}</dd>
              </div>
              {assessment.precheckSummary && (
                <div className="rounded-xl bg-panel p-2">
                  <dt className="font-medium text-muted">前置检查</dt>
                  <dd className="mt-0.5 break-words text-ink">{assessment.precheckSummary}</dd>
                </div>
              )}
              <div className="rounded-xl bg-panel p-2">
                <dt className="font-medium text-muted">回滚方式</dt>
                <dd className="mt-0.5 break-words text-ink">{assessment.rollbackStrategy}</dd>
              </div>
              <div className="rounded-xl bg-panel p-2">
                <dt className="font-medium text-muted">验证方式</dt>
                <dd className="mt-0.5 break-words text-ink">{assessment.verifyStrategy}</dd>
              </div>
            </dl>

            {assessment.saferAlternatives && assessment.saferAlternatives.length > 0 && (
              <AriaDisclosure>
                <AriaButton
                  slot="trigger"
                  className="flex items-center gap-1 rounded-lg text-[11.5px] font-medium text-brand outline-none focus-visible:ring-2 focus-visible:ring-brand/50"
                >
                  <ChevronDown size={12} aria-hidden />
                  更安全替代建议（{assessment.saferAlternatives.length}）
                </AriaButton>
                <AriaDisclosurePanel className="mt-1.5 rounded-xl bg-panel p-2 text-[11.5px] text-muted">
                  <ul className="list-disc space-y-0.5 pl-4">
                    {assessment.saferAlternatives.map((alt, idx) => (
                      <li key={idx} className="break-words">
                        {alt}
                      </li>
                    ))}
                  </ul>
                </AriaDisclosurePanel>
              </AriaDisclosure>
            )}
          </div>
        )}

        {/* 校验指纹尾注（默认折叠） */}
        <AriaDisclosure>
          <AriaButton
            slot="trigger"
            className="flex items-center gap-1 rounded-lg text-[11px] text-muted outline-none hover:text-ink focus-visible:ring-2 focus-visible:ring-brand/50"
          >
            <ChevronDown size={11} aria-hidden />
            校验指纹与任务绑定
          </AriaButton>
          <AriaDisclosurePanel className="mt-1 space-y-0.5 break-all rounded-xl bg-panel-soft p-2 font-mono text-[10.5px] text-muted">
            <div>审批编号：{request.id}</div>
            {request.taskId && (
              <div>
                任务：{request.taskId}
                {request.stepId ? ` / ${request.stepId}` : ''}
              </div>
            )}
            {request.planHash && <div>计划哈希：{request.planHash}</div>}
            {request.preview?.previewHash && (
              <div>预演基线：{request.preview.previewHash}</div>
            )}
            {request.actionHash && <div>操作指纹：{request.actionHash}</div>}
          </AriaDisclosurePanel>
        </AriaDisclosure>

        {/* 生产 / 高 / 极高风险二次确认区（React Aria Checkbox） */}
        {needsSecondConfirm && (
          <div className="space-y-1.5 rounded-2xl border border-warn/35 bg-warn-bg/70 p-2.5">
            <AriaCheckbox
              isSelected={confirmed}
              onChange={setConfirmed}
              className="group flex cursor-pointer items-start gap-2 text-[12px] font-medium text-warn outline-none"
            >
              {({ isSelected, isFocusVisible }) => (
                <>
                  <span
                    aria-hidden
                    className={cx(
                      'mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-[5px] border transition-colors',
                      isSelected
                        ? 'border-brand bg-brand text-white'
                        : 'border-warn/60 bg-panel',
                      isFocusVisible && 'ring-2 ring-brand/60 ring-offset-1 ring-offset-panel'
                    )}
                  >
                    {isSelected ? '✓' : null}
                  </span>
                  <span className="leading-5">
                    我已核对{request.env === 'prod' ? '生产环境' : ''}目标主机、完整操作内容、影响范围与回滚/验证条件
                  </span>
                </>
              )}
            </AriaCheckbox>
            <p className="pl-6 text-[11px] text-muted">
              生产环境与高/极高风险禁止记住授权，必须逐次确认。
            </p>
          </div>
        )}

        {/* 退回修改可选反馈输入框 */}
        {reviseOpen && (
          <div className="space-y-2 rounded-2xl border border-line bg-panel-soft p-2.5">
            <label className="block text-[11.5px] font-medium text-ink">
              退回修改意见（可选，退回后将零执行并回到只读规划/预演态）
            </label>
            <input
              type="text"
              value={reviseFeedback}
              onChange={(event) => setReviseFeedback(event.target.value)}
              maxLength={500}
              placeholder="例如：改为只读预演，或把端口调整为 8081"
              className="field w-full text-[12px]"
              autoFocus
            />
            <div className="flex flex-wrap justify-end gap-1.5">
              <AriaButton
                isDisabled={busy}
                onPress={() => setReviseOpen(false)}
                className="btn btn-ghost h-7 px-2.5 text-[12px]"
              >
                取消
              </AriaButton>
              <AriaButton
                isDisabled={busy}
                onPress={() => void submit(null, true, reviseFeedback.trim() || undefined)}
                className="btn btn-secondary h-7 px-2.5 text-[12px]"
              >
                确认退回修改
              </AriaButton>
            </div>
          </div>
        )}

        {error && (
          <p role="alert" className="rounded-xl bg-danger-bg px-2.5 py-1.5 text-[12px] text-danger">
            {error}
          </p>
        )}

        {/* 交互按钮区 */}
        <div className="flex flex-wrap items-center justify-end gap-1.5 pt-0.5">
          <AriaButton
            isDisabled={busy}
            onPress={() => void submit(null, false)}
            className="btn btn-ghost h-8 px-3 text-[12px] text-danger hover:bg-danger-bg/60"
          >
            拒绝 (Esc)
          </AriaButton>
          {canRevise && (
            <AriaButton
              isDisabled={busy}
              onPress={() => setReviseOpen((open) => !open)}
              className="btn btn-ghost h-8 px-3 text-[12px]"
            >
              退回修改
            </AriaButton>
          )}
          {allowSession && (
            <AriaButton
              isDisabled={sessionDisabled}
              onPress={() => void submit(allowSession.optionId, false)}
              className="btn btn-secondary h-8 px-3 text-[12px]"
            >
              <span title={request.sessionGrantScopeLabel}>本次对话允许</span>
            </AriaButton>
          )}
          {allowOnce && (
            <AriaButton
              isDisabled={allowDisabled}
              onPress={() => void submit(allowOnce.optionId, false)}
              className="btn btn-primary h-8 px-3.5 text-[12px]"
            >
              {nearExpiry ? '即将超时…' : '允许一次'}
            </AriaButton>
          )}
        </div>
      </div>
    </section>
  )
}
