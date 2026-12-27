import { AgentApprovalCard } from './AgentApprovalCard'
import { useEffect, useState } from 'react'
import { confirmAction, notify } from '../../lib/feedback'
import { useLayoutStore } from '../../stores/layout.store'
import { useAiStore } from '../../stores/ai.store'
import { useConnectionStore } from '../../stores/connection.store'
import {
  AlertCircle,
  Ban,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CircleDashed,
  CircleSlash,
  Clock3,
  Loader2,
  MinusCircle,
  RotateCcw,
  ShieldAlert,
  UserCog,
  XCircle
} from 'lucide-react'
import type {
  AgentPlanStep,
  AgentStepStatus,
  AgentTaskApprovalRequest,
  AgentTaskEvent,
  AgentTaskStatus
} from '@shared/api'
import { cx } from '../../lib/cx'
import { useAgentTaskStore } from '../../stores/agent-task.store'

export const TASK_STATUS_LABEL: Record<AgentTaskStatus, string> = {
  queued: '排队中',
  planning: '生成计划中',
  running: '执行中',
  awaiting_approval: '等待审批',
  paused: '已暂停',
  succeeded: '已完成',
  failed: '失败',
  cancelled: '已取消',
  manual_takeover: '人工接管'
}

const STEP_STATUS_LABEL: Record<AgentStepStatus, string> = {
  pending: '待执行',
  in_progress: '进行中',
  awaiting_approval: '等待审批',
  blocked: '已阻塞',
  done: '已完成',
  failed: '失败',
  skipped: '已跳过',
  cancelled: '已取消'
}

const RISK_LABEL: Record<AgentPlanStep['risk'], string> = {
  read: '只读',
  write: '变更',
  high: '高风险'
}

const APPROVAL_STATUS_LABEL: Record<string, string> = {
  requested: '待审批',
  allowed: '已允许',
  denied: '已拒绝',
  expired: '已过期',
  revised: '已退回修改',
  hard_blocked: '已硬拦截'
}

function isActiveTask(status: AgentTaskStatus): boolean {
  return (
    status === 'queued' ||
    status === 'planning' ||
    status === 'running' ||
    status === 'awaiting_approval' ||
    status === 'paused'
  )
}

function isTerminalStep(status: AgentStepStatus): boolean {
  return status === 'done' || status === 'skipped' || status === 'cancelled'
}

function stepTitleClass(status: AgentStepStatus): string {
  if (status === 'failed') return 'font-medium text-danger'
  if (status === 'awaiting_approval') return 'font-medium text-ink'
  if (status === 'done') return 'text-ink/75'
  if (status === 'in_progress') return 'font-medium text-ink/90'
  if (status === 'pending') return 'text-muted/60'
  if (status === 'blocked') return 'text-muted'
  return 'text-muted/60'
}

function formatDuration(startedAt?: number, finishedAt?: number): string {
  if (startedAt === undefined) return '—'
  const end = finishedAt ?? Date.now()
  const ms = Math.max(0, end - startedAt)
  if (ms < 1000) return `${ms}ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`
  return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`
}

function formatEvent(event: AgentTaskEvent): string | null {
  const payload = event.payload as Record<string, unknown>
  switch (event.type) {
    case 'tool_call': {
      const title = typeof payload.title === 'string' ? payload.title : ''
      const tool = typeof payload.tool === 'string' ? payload.tool : '工具'
      const args = typeof payload.argsSummary === 'string' ? payload.argsSummary : ''
      return `调用工具：${title || tool}${args ? `（${args}）` : ''}`
    }
    case 'tool_result': {
      const tool = typeof payload.tool === 'string' ? payload.tool : '工具'
      const ok = payload.ok === true
      const duration = typeof payload.durationMs === 'number' ? `${payload.durationMs}ms` : ''
      if (ok) {
        const summary = typeof payload.summary === 'string' ? payload.summary : ''
        return `工具完成：${tool}${duration ? ` · ${duration}` : ''}${summary ? ` · ${summary}` : ''}`
      }
      const error = typeof payload.error === 'string' ? payload.error : '执行失败'
      return `工具失败：${tool} · ${error}`
    }
    case 'thought_summary':
      return typeof payload.text === 'string' ? `决策摘要：${payload.text}` : null
    case 'approval': {
      const title = typeof payload.title === 'string' ? payload.title : '审批'
      const status = typeof payload.status === 'string' ? payload.status : ''
      return `审批：${title} · ${APPROVAL_STATUS_LABEL[status] ?? status}`
    }
    case 'error':
      return typeof payload.message === 'string' ? `错误：${payload.message}` : null
    case 'artifact':
      return typeof payload.artifactRef === 'string' ? `产物：${payload.artifactRef}` : null
    default:
      return null
  }
}

function StepIcon({ status }: { status: AgentStepStatus }) {
  if (status === 'in_progress') {
    return <Loader2 size={12} className="shrink-0 animate-spin text-ink/60" aria-hidden />
  }
  if (status === 'awaiting_approval') {
    return <ShieldAlert size={12} className="shrink-0 text-warn" aria-hidden />
  }
  if (status === 'done') {
    return <CheckCircle2 size={12} className="shrink-0 text-ink/40" aria-hidden />
  }
  if (status === 'failed') {
    return <XCircle size={12} className="shrink-0 text-danger" aria-hidden />
  }
  if (status === 'blocked') {
    return <Ban size={12} className="shrink-0 text-muted/70" aria-hidden />
  }
  if (status === 'cancelled') {
    return <CircleSlash size={12} className="shrink-0 text-muted/70" aria-hidden />
  }
  if (status === 'skipped') {
    return <MinusCircle size={12} className="shrink-0 text-muted/70" aria-hidden />
  }
  return <CircleDashed size={12} className="shrink-0 text-muted/45" aria-hidden />
}

function StepStatusChip({ status }: { status: AgentStepStatus }) {
  const tone = status === 'failed' ? 'chip-danger' : status === 'awaiting_approval' ? 'chip-warn' : ''
  return (
    <span className={cx('chip h-3.5 shrink-0 px-1 text-[9px] leading-none', tone)}>
      {STEP_STATUS_LABEL[status]}
    </span>
  )
}

interface AgentTaskProgressProps {
  taskId: string
  onResumed?: () => void
}

/**
 * 单轮助手回复内的任务进度块：收敛在对应 AI 消息容器内部，
 * 位于工具调用/思考过程与最终回复之前。
 */
export function AgentTaskProgress({ taskId, onResumed }: AgentTaskProgressProps) {
  const [busy,setBusy]=useState(false)
  const view = useAgentTaskStore((s) => s.views[taskId])
  const ensure = useAgentTaskStore((s) => s.ensure)
  const setCollapsed = useAgentTaskStore((s) => s.setCollapsed)
  const toggleStep = useAgentTaskStore((s) => s.toggleStep)
  const cancel = useAgentTaskStore((s) => s.cancel)
  const approve = useAgentTaskStore((s) => s.approve)
  const retryStep = useAgentTaskStore((s) => s.retryStep)
  const clearError = useAgentTaskStore((s) => s.clearError)

  useEffect(() => {
    void ensure(taskId, { catchUp: true })
  }, [ensure, taskId])

  const detail = view?.detail ?? null
  const events = view?.events ?? []
  const collapsed = view?.collapsed ?? false
  const expandedStepId = view?.expandedStepId ?? null
  const error = view?.error ?? null
  const approval = detail?.approval ?? null


  // 旧消息对应任务被裁剪或读取失败时静默隐藏，不影响对话展示
  if (!detail) return onResumed ? <p className="text-xs text-muted">{error || '正在读取任务详情…'}</p> : null

  const { task, plan } = detail
  const canResume=task.driver==='acp' && (task.status==='failed'||task.status==='manual_takeover') &&
    !!plan && !!task.scope?.targets.length && !task.scope.moduleAdmin
  async function background() {
    if (busy) return
    setBusy(true)
    try {
      await window.api.agentTask.background({taskId})
      await useAgentTaskStore.getState().refresh(taskId)
      useLayoutStore.getState().setAiCollapsed(true)
      notify('任务在后台继续。退出应用会中断任务，可从 Agent 任务记录查看。','info')
    } catch (cause) {notify(cause instanceof Error?cause.message:'无法转入后台','error')}
    finally {setBusy(false)}
  }
  async function resume() {
    if (busy || !canResume || !task.scope || !plan) return
    const scope=task.scope
    const connections=useConnectionStore.getState().items
    const names=scope.targets.map(t=>connections.find(c=>c.id===t.id)?.name??t.id)
    setBusy(true)
    try {
      if (!await confirmAction({title:'从原任务只读续查',confirmLabel:'确认只读续查',
        message:'将使用原范围「'+names.join('、')+'」核对未完成项。会发起新的模型请求，不执行变更，不沿用旧审批。'})) return
      const ai=useAiStore.getState()
      if (ai.streaming.agent || ai.starting) throw Error('当前会话忙，请稍后再试')
      if (ai.taskScope.moduleAdmin || (ai.taskScope.incident && JSON.stringify(ai.taskScope.incident)!==JSON.stringify(scope.incident)))
        throw Error('当前任务上下文不同，请先核对目标范围')
      if (ai.taskScope.targets.length && (ai.taskScope.targets.length!==scope.targets.length ||
        ai.taskScope.targets.some(t=>!scope.targets.some(s=>s.id===t.id && s.updatedAt===t.updatedAt))))
        throw Error('当前选择与原任务不一致，请先核对目标范围')
      await ai.send('agent','只读续查「'+task.title+'」',{resume:{taskId,planHash:plan.planHash,scope}})
      onResumed?.()
    } catch (cause) {notify(cause instanceof Error?cause.message:'无法续查','error')}
    finally {setBusy(false)}
  }
  const steps = plan?.steps ?? []
  const remaining = steps.filter((step) => !isTerminalStep(step.status)).length
  const doneCount = steps.filter((step) => step.status === 'done' || step.status === 'skipped').length
  const active = isActiveTask(task.status)
  const hasNotice =
    Boolean(approval) ||
    task.status === 'failed' ||
    steps.some((step) => step.status === 'failed' || step.status === 'blocked')
  const expanded = !collapsed || hasNotice
  const summary = active
    ? task.status === 'planning' || task.status === 'queued'
      ? '正在生成计划'
      : task.status === 'awaiting_approval'
        ? `等待审批 · 还剩 ${remaining} 步`
        : task.status === 'paused'
          ? `已暂停 · 还剩 ${remaining} 步`
          : remaining > 0
            ? `还剩 ${remaining} 步`
            : '正在收尾'
    : `${TASK_STATUS_LABEL[task.status]}${steps.length > 0 ? ` · ${doneCount}/${steps.length}` : ''}`

  const SummaryIcon =
    task.status === 'running' || task.status === 'planning' || task.status === 'queued'
      ? Loader2
      : task.status === 'awaiting_approval'
        ? ShieldAlert
        : task.status === 'succeeded'
          ? CheckCircle2
          : task.status === 'failed'
            ? XCircle
            : task.status === 'manual_takeover'
              ? UserCog
              : CircleSlash

  return (
    <div
      data-agent-task="progress"
      data-task-id={task.id}
      data-task-status={task.status}
      aria-label="智能体任务进度"
      className="mb-2.5 w-fit max-w-[75%]"
    >
      <div>
        <div className="flex items-center justify-between gap-1">
          <button
            type="button"
            onClick={() => {
              if (!hasNotice) setCollapsed(task.id, !collapsed)
            }}
            disabled={hasNotice}
            aria-expanded={expanded}
            title={hasNotice ? '存在审批或错误时保持展开' : expanded ? '收起任务进度' : '展开任务进度'}
            className="flex min-w-0 flex-1 items-center gap-1 rounded-md text-left disabled:cursor-default"
          >
            <SummaryIcon
              size={12}
              aria-hidden
              className={cx(
                'shrink-0',
                task.status === 'running' || task.status === 'planning' || task.status === 'queued'
                  ? 'animate-spin text-ink/60'
                  : task.status === 'awaiting_approval'
                    ? 'text-warn'
                    : task.status === 'succeeded'
                      ? 'text-success'
                      : task.status === 'failed'
                        ? 'text-danger'
                        : 'text-muted/70'
              )}
            />
            <span className="truncate text-[10.5px] font-medium leading-[14px] text-ink" title={task.title}>
              {summary}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setCollapsed(task.id, !collapsed)}
            disabled={hasNotice}
            aria-expanded={expanded}
            aria-label={expanded ? '收起任务进度' : '展开任务进度'}
            title={hasNotice ? '存在审批或错误时保持展开' : expanded ? '收起任务进度' : '展开任务进度'}
            className="flex h-[18px] w-[18px] shrink-0 items-center justify-center text-muted transition-colors hover:text-ink disabled:cursor-not-allowed disabled:opacity-45"
          >
            {expanded ? <ChevronUp size={12} aria-hidden /> : <ChevronDown size={12} aria-hidden />}
          </button>
        </div>

        {expanded ? (
          steps.length === 0 ? (
            <p className="mt-1 text-[10.5px] leading-[14px] text-muted">正在生成任务计划…</p>
          ) : (
            <ol className="mt-1 flex flex-col gap-0.5">
              {steps.map((step) => {
                const approvalForStep = approval && approval.stepId === step.id
                const detailOpen = expandedStepId === step.id || Boolean(approvalForStep)
                const stepEvents = events.filter((event) => event.stepId === step.id)
                const isCurrent = step.status === 'in_progress'
                const canRetry =
                  task.driver === 'internal' &&
                  active &&
                  (step.status === 'failed' || step.status === 'blocked')
                return (
                  <li key={step.id}>
                    <button
                      type="button"
                      data-step-id={step.id}
                      data-step-status={step.status}
                      aria-expanded={detailOpen}
                      onClick={() => toggleStep(task.id, step.id)}
                      className={cx(
                        'flex w-fit max-w-full items-center gap-1.5 rounded-md px-0.5 py-0.5 text-left transition-colors',
                        isCurrent ? 'bg-panel-soft' : 'hover:bg-panel-soft'
                      )}
                    >
                      <StepIcon status={step.status} />
                      <span
                        className={cx(
                          'min-w-0 flex-1 truncate text-[10.5px] leading-[14px]',
                          stepTitleClass(step.status)
                        )}
                        title={step.title}
                      >
                        {step.title}
                      </span>
                      {step.status === 'failed' ||
                      step.status === 'awaiting_approval' ||
                      step.status === 'blocked' ? (
                        <StepStatusChip status={step.status} />
                      ) : null}
                    </button>
                    {detailOpen ? (
                      <StepDetail
                        step={step}
                        events={stepEvents}
                        approval={approvalForStep ? approval : null}
                        riskLabel={RISK_LABEL[step.risk]}
                        canRetry={canRetry}
                        onApprove={async (approvalId, optionId, confirmedProd) => {
                          await approve(task.id, {approvalId, optionId, confirmedProd})
                        }}
                        onRetry={() => void retryStep(task.id, step.id)}
                      />
                    ) : null}
                  </li>
                )
              })}
            </ol>
          )
        ) : null}

        {error ? (
          <p className="mx-1 mt-1 flex items-start gap-1 break-words rounded-md bg-danger-bg px-1.5 py-1 text-[11px] leading-4 text-danger">
            <AlertCircle size={12} className="mt-0.5 shrink-0" aria-hidden />
            <span className="min-w-0 flex-1">{error}</span>
            <button
              type="button"
              aria-label="关闭任务错误提示"
              onClick={() => clearError(task.id)}
              className="shrink-0 rounded px-1 text-[10px] hover:bg-panel-soft"
            >
              ×
            </button>
          </p>
        ) : null}
      </div>

      {expanded && task.backgroundAt!==undefined && events.filter(e=>e.type==='tool_result').slice(-1).map(e=>
        <p key={e.seq} className="break-words text-xs text-muted">{formatEvent(e)}</p>)}
      {task.resumedFrom && <p className="text-xs text-muted">只读续查 · 原任务 {task.resumedFrom.slice(0,8)}，未重放变更</p>}
      {canResume && <button type="button" disabled={busy} onClick={()=>void resume()}
        className="btn btn-ghost h-6 px-2 text-xs text-brand">只读续查</button>}
      {active || task.result?.summary || task.result?.unresolved.length ? (
        <div className="mt-2 flex items-start justify-between gap-2 px-1">
          <div className="min-w-0">
            {task.result?.summary && (task.status !== 'succeeded' || (expanded && task.backgroundAt!==undefined)) ? (
              <p className="break-words text-[11.5px] leading-4 text-muted/85">
                {task.result.summary}
              </p>
            ) : null}
            {task.result?.unresolved.length ? (
              <ul className="space-y-0.5 text-[11.5px] leading-4 text-muted/80">
                {task.result.unresolved.slice(0, 5).map((item, index) => (
                  <li key={index} className="break-words">
                    未决：{item}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
          {active ? (
            <div className="ml-auto flex shrink-0 items-center gap-1">
              {task.backgroundAt!==undefined ? <span className="text-xs text-muted">后台</span> :
                task.status==='running' && <button type="button" disabled={busy} onClick={()=>void background()}
                  className="btn btn-ghost h-6 px-2 text-xs">转入后台</button>}
              <button
                type="button"
                aria-label="取消任务"
                onClick={() => void cancel(task.id)}
                className="btn btn-ghost h-6 px-2 text-[12px]"
              >
                取消
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

interface StepDetailProps {
  step: AgentPlanStep
  events: AgentTaskEvent[]
  approval: AgentTaskApprovalRequest | null
  riskLabel: string
  canRetry: boolean
  onApprove: (approvalId: string, optionId: string | null, confirmedProd: boolean) => Promise<void>
  onRetry: () => void
}

function StepDetail({
  step,
  events,
  approval,
  riskLabel,
  canRetry,
  onApprove,
  onRetry
}: StepDetailProps) {
  const visibleEvents = events.filter((event) => formatEvent(event) !== null).slice(-12)

  return (
    <div className="ml-4 mr-1 mb-1 mt-1.5 px-1 py-0.5 text-[11px] leading-[15px]">
      <p className="whitespace-pre-wrap break-words text-muted">{step.description}</p>
      <dl className="mt-1.5 grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 text-muted">
        <dt className="shrink-0 text-muted/70">预期结果</dt>
        <dd className="min-w-0 break-words text-ink/85">{step.expectedOutcome}</dd>
        <dt className="shrink-0 text-muted/70">状态</dt>
        <dd className="flex flex-wrap items-center gap-1.5">
          <span className="text-ink/85">{STEP_STATUS_LABEL[step.status]}</span>
          <span className="text-muted/70">· {riskLabel}</span>
          {step.attempts > 0 ? (
            <span className="text-muted/70">
              · 尝试 {step.attempts}/{step.maxAttempts}
            </span>
          ) : null}
        </dd>
        <dt className="shrink-0 text-muted/70">耗时</dt>
        <dd className="flex items-center gap-1 text-ink/85">
          <Clock3 size={11} className="text-muted/60" aria-hidden />
          {formatDuration(step.startedAt, step.finishedAt)}
          {step.startedAt ? (
            <span className="text-muted/60">
              · 开始于 {new Date(step.startedAt).toLocaleTimeString('zh-CN', { hour12: false })}
            </span>
          ) : null}
        </dd>
        {step.dependsOn.length ? (
          <>
            <dt className="shrink-0 text-muted/70">依赖步骤</dt>
            <dd className="break-all text-ink/85">{step.dependsOn.join('、')}</dd>
          </>
        ) : null}
      </dl>

      {step.summary ? <p className="mt-1.5 break-words text-ink/85">{step.summary}</p> : null}
      {step.error ? (
        <p className="mt-1 flex items-start gap-1 break-words rounded-lg bg-danger-bg px-2 py-1 text-danger">
          <AlertCircle size={12} className="mt-0.5 shrink-0" aria-hidden />
          <span className="min-w-0 flex-1">{step.error}</span>
        </p>
      ) : null}

      {step.evidenceRefs.length || step.artifactRefs.length ? (
        <div className="mt-1.5 flex flex-wrap gap-1">
          {step.evidenceRefs.slice(0, 6).map((ref) => (
            <span key={ref} className="chip max-w-full truncate font-mono text-[9.5px]" title={ref}>
              证据 {ref}
            </span>
          ))}
          {step.artifactRefs.slice(0, 4).map((ref) => (
            <span key={ref} className="chip max-w-full truncate font-mono text-[9.5px]" title={ref}>
              产物 {ref}
            </span>
          ))}
        </div>
      ) : null}

      {visibleEvents.length ? (
        <ul className="mt-1.5 space-y-1 border-t border-line/60 pt-1.5">
          {visibleEvents.map((event) => (
            <li key={event.id} className="break-words text-[10.5px] leading-[14px] text-muted">
              {formatEvent(event)}
            </li>
          ))}
        </ul>
      ) : null}

      {approval && (
        <AgentApprovalCard
          key={approval.id}
          item={{
            kind: 'pending',
            approvalId: approval.id,
            request: { ...approval, sessionGrantEligible: false }
          }}
          canRevise={false}
          respond={(option, confirmed) => onApprove(approval.id, option, confirmed)}
        />
      )}

      {canRetry ? (
        <div className="mt-2 flex items-center justify-end">
          <button
            type="button"
            onClick={onRetry}
            className="btn btn-secondary h-5 gap-1 px-2 text-[11px]"
          >
            <RotateCcw size={11} aria-hidden />
            重试该步骤
          </button>
        </div>
      ) : null}
    </div>
  )
}
