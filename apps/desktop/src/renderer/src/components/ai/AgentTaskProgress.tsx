import { ApprovalDialog } from './ApprovalDialog'
import { useUiStore } from '../../stores/ui.store'
import { useEffect } from 'react'
import {
  AlertCircle,
  Ban,
  CheckCircle2,
  CircleDashed,
  CircleSlash,
  Clock3,
  Loader2,
  Minus,
  MinusCircle,
  Plus,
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

const TASK_STATUS_LABEL: Record<AgentTaskStatus, string> = {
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
  expired: '已过期'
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
    <span className={cx('chip h-4 shrink-0 px-1 text-[10px]', tone)}>
      {STEP_STATUS_LABEL[status]}
    </span>
  )
}

interface AgentTaskProgressProps {
  taskId: string
}

/**
 * 单轮助手回复内的任务进度块：收敛在对应 AI 消息容器内部，
 * 位于工具调用/思考过程与最终回复之前。
 */
export function AgentTaskProgress({ taskId }: AgentTaskProgressProps) {
  const view = useAgentTaskStore((s) => s.views[taskId])
  const ensure = useAgentTaskStore((s) => s.ensure)
  const setCollapsed = useAgentTaskStore((s) => s.setCollapsed)
  const toggleStep = useAgentTaskStore((s) => s.toggleStep)
  const cancel = useAgentTaskStore((s) => s.cancel)
  const approve = useAgentTaskStore((s) => s.approve)
  const retryStep = useAgentTaskStore((s) => s.retryStep)
  const takeover = useAgentTaskStore((s) => s.takeover)
  const clearError = useAgentTaskStore((s) => s.clearError)

  useEffect(() => {
    void ensure(taskId)
  }, [ensure, taskId])

  const detail = view?.detail ?? null
  const events = view?.events ?? []
  const collapsed = view?.collapsed ?? false
  const expandedStepId = view?.expandedStepId ?? null
  const error = view?.error ?? null
  const approval = detail?.approval ?? null


  // 旧消息对应任务被裁剪或读取失败时静默隐藏，不影响对话展示
  if (!detail) return null

  const { task, plan } = detail
  const steps = plan?.steps ?? []
  const remaining = steps.filter((step) => !isTerminalStep(step.status)).length
  const doneCount = steps.filter((step) => step.status === 'done' || step.status === 'skipped').length
  const active = isActiveTask(task.status)
  const hasNotice =
    Boolean(approval) ||
    task.status === 'failed' ||
    steps.some((step) => step.status === 'failed' || step.status === 'blocked')
  const simpleRead = task.driver === 'acp' && task.status === 'succeeded' && steps.length === 1 &&
    steps[0].id === 'run' && !events.some(event => event.type === 'approval' ||
      (event.type === 'tool_result' && (event.payload.write || !event.payload.ok)))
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
      <div
        className={cx(
          'rounded-xl border border-line bg-panel shadow-[var(--app-shadow-card)] transition-[padding] duration-150',
          expanded ? 'px-2.5 py-2' : 'px-2.5 py-1'
        )}
      >
        <div className="flex items-center justify-between gap-1.5">
          <button
            type="button"
            onClick={() => {
              if (!hasNotice) setCollapsed(task.id, !collapsed)
            }}
            disabled={hasNotice}
            aria-expanded={expanded}
            title={hasNotice ? '存在审批或错误时保持展开' : expanded ? '收起任务进度' : '展开任务进度'}
            className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg text-left disabled:cursor-default"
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
            <span className="truncate text-[11.5px] font-medium leading-4 text-ink" title={task.title}>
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
            className="flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-md bg-panel-soft text-muted transition-colors hover:bg-line hover:text-ink disabled:cursor-not-allowed disabled:opacity-45"
          >
            {expanded ? <Minus size={10} aria-hidden /> : <Plus size={10} aria-hidden />}
          </button>
        </div>

        {expanded ? (
          steps.length === 0 ? (
            <p className="mt-1.5 px-1 text-[11.5px] text-muted">正在生成任务计划…</p>
          ) : (
            <ol className="mt-1.5 flex flex-col gap-0.5">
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
                        'flex w-fit max-w-full items-center gap-2 rounded-lg border px-2 py-1 text-left transition-colors',
                        isCurrent
                          ? 'border-line bg-panel shadow-[0_1px_2px_rgb(15_23_42/5%)]'
                          : 'border-transparent hover:bg-panel-soft'
                      )}
                    >
                      <StepIcon status={step.status} />
                      <span
                        className={cx(
                          'min-w-0 flex-1 truncate text-[11.5px] leading-4',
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
          <p className="mx-1 mt-1.5 flex items-start gap-1.5 break-words rounded-xl bg-danger-bg px-2 py-1.5 text-[12px] text-danger">
            <AlertCircle size={12} className="mt-0.5 shrink-0" aria-hidden />
            <span className="min-w-0 flex-1">{error}</span>
            <button
              type="button"
              aria-label="关闭任务错误提示"
              onClick={() => clearError(task.id)}
              className="shrink-0 rounded px-1 text-[11px] hover:bg-panel-soft"
            >
              ×
            </button>
          </p>
        ) : null}
      </div>

      {!active && (!simpleRead || expanded) && <button type="button" className="btn btn-ghost mt-1 h-6 px-2 text-xs text-brand"
        onClick={()=>useUiStore.getState().navigate({view:'knowledge',section:'learning',taskId:task.id})}>
        查看复盘与反馈
      </button>}
      {active || (task.result?.summary && task.status !== 'succeeded') || task.result?.unresolved.length ? (
        <div className="mt-2 flex items-start justify-between gap-2 px-1">
          <div className="min-w-0">
            {task.result?.summary && task.status !== 'succeeded' ? (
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
              <button
                type="button"
                onClick={() => void takeover(task.id)}
                className="btn btn-ghost h-6 px-2 text-[12px]"
              >
                人工接管
              </button>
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
    <div className="ml-6 mr-1 mb-1.5 mt-1.5 rounded-xl bg-panel-soft/70 px-2.5 py-2 text-[12px] leading-5">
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
            <span key={ref} className="chip max-w-full truncate font-mono text-[10.5px]" title={ref}>
              证据 {ref}
            </span>
          ))}
          {step.artifactRefs.slice(0, 4).map((ref) => (
            <span key={ref} className="chip max-w-full truncate font-mono text-[10.5px]" title={ref}>
              产物 {ref}
            </span>
          ))}
        </div>
      ) : null}

      {visibleEvents.length ? (
        <ul className="mt-1.5 space-y-1 border-t border-line/60 pt-1.5">
          {visibleEvents.map((event) => (
            <li key={event.id} className="break-words text-[11.5px] leading-4 text-muted">
              {formatEvent(event)}
            </li>
          ))}
        </ul>
      ) : null}

      {approval && <ApprovalDialog key={approval.id} request={approval}
        respond={(option,confirmed) => onApprove(approval.id,option,confirmed)} />}

      {canRetry ? (
        <div className="mt-2 flex items-center justify-end">
          <button
            type="button"
            onClick={onRetry}
            className="btn btn-secondary h-6 gap-1 px-2.5 text-[12px]"
          >
            <RotateCcw size={11} aria-hidden />
            重试该步骤
          </button>
        </div>
      ) : null}
    </div>
  )
}
