import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  Loader2,
  Sparkles,
  Wrench,
  XCircle
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { diffLines, stripSqlSuggestion } from '../../lib/sql-suggestion'
import { cx } from '../../lib/cx'
import { stabilizeStreamingMarkdown, useSmoothText } from '../../lib/use-smooth-text'
import { useAiStore, type AiMessage } from '../../stores/ai.store'
import type { SqlTab } from '../../stores/workspace.store'
import { AgentApprovalCard } from './AgentApprovalCard'
import { AgentThinkingSteps, type AgentThinkingStep } from './AgentThinkingSteps'
import { AgentTaskProgress } from './AgentTaskProgress'
import { AgentToolCalls } from './AgentToolCalls'
import { MarkdownText } from './MarkdownText'

const TOOL_STATUS_LABEL: Record<string, string> = {
  running: '执行中',
  started: '执行中',
  pending: '等待中',
  completed: '完成',
  success: '完成',
  failed: '失败',
  error: '失败'
}

function toolStatusClass(status: string): string {
  const value = status.toLowerCase()
  if (value.includes('fail') || value.includes('error')) return 'chip-danger'
  if (value.includes('run') || value.includes('pending') || value.includes('start')) return 'chip-warn'
  return 'chip-success'
}

function formatElapsed(seconds: number): string {
  if (seconds < 60) return `${seconds} 秒`
  const minutes = Math.floor(seconds / 60)
  const rest = seconds % 60
  return rest > 0 ? `${minutes} 分 ${rest} 秒` : `${minutes} 分`
}

interface AiMessageItemProps {
  message: AiMessage
  targetTab: SqlTab | null
  streaming: boolean
  onApply: (tabId: string, sql: string, messageId: string) => void
  onDismiss: (messageId: string) => void
  onRunSql?: (sql: string) => void | Promise<void>
}

export function AiMessageItem({
  message,
  targetTab,
  streaming,
  onApply,
  onDismiss,
  onRunSql
}: AiMessageItemProps) {
  const [reviewed, setReviewed] = useState(false)
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [thoughtOpenSet, setThoughtOpenSet] = useState<boolean | null>(null)
  const [answerCollapsed, setAnswerCollapsed] = useState(false)
  const [elapsed, setElapsed] = useState<number | null>(null)
  const startRef = useRef<number | null>(streaming ? Date.now() : null)
  const respondApproval = useAiStore((s) => s.respondApproval)
  const approvalGrants = useAiStore((s) => s.approvalGrants)
  const revokeApprovalGrant = useAiStore((s) => s.revokeApprovalGrant)

  useEffect(() => {
    if (streaming) {
      if (startRef.current === null) startRef.current = Date.now()
      setElapsed(null)
      return
    }
    if (startRef.current !== null) {
      setElapsed(Math.max(1, Math.round((Date.now() - startRef.current) / 1000)))
      startRef.current = null
    }
  }, [streaming])

  const smooth = useSmoothText(message.text, streaming)

  if (message.role === 'user') {
    return (
      <div
        data-ai-message="user"
        className="flex animate-[rise-in_180ms_ease-out] justify-end pl-8"
      >
        <div className="max-w-full rounded-[18px] rounded-br-md border border-line/70 bg-panel-soft px-4 py-2.5 text-[12.5px] leading-6 text-ink shadow-[var(--app-shadow-card)]">
          <p className="whitespace-pre-wrap break-words">{message.text}</p>
          {message.attachments?.length ? (
            <p className="mt-1 flex flex-wrap gap-1 text-[12px] leading-4 text-muted">
              {message.attachments.map((name, index) => (
                <span
                  key={`${name}-${index}`}
                  className="max-w-[180px] truncate rounded-md bg-panel px-1.5 py-0.5 text-muted"
                  title={name}
                >
                  {name}
                </span>
              ))}
            </p>
          ) : null}
        </div>
      </div>
    )
  }

  const failedCount = message.tools.filter((tool) => /fail|error/i.test(tool.status)).length
  const stopped = message.interrupted === true || (!streaming && message.tools.some((tool) => /running|pending|started/i.test(tool.status)))
  const hasDetails = message.tools.length > 0 || Boolean(message.thought) || message.interrupted === true
  const showDetails = hasDetails && (detailsOpen || failedCount > 0 || (streaming && !message.text))
  const summary = streaming ? '执行中' : stopped ? '已停止' : failedCount > 0 ? failedCount === message.tools.length ? '执行失败' : '部分失败' : '已完成'
  const diff =
    message.suggestion && targetTab
      ? diffLines(targetTab.sql, message.suggestion.sql)
      : []
  const hasSqlWorkspace =
    message.workspaces?.some((item) => item.kind === 'sql' || item.kind === 'chart') ?? false
  const visibleWorkspaces =
    message.workspaces?.filter(
      (item) =>
        !(
          item.kind === 'sql' &&
          message.workspaces?.some((other) => other.kind === 'chart')
        )
    ) ?? []
  // 逐字展开时用平滑文本，并暂缓露出未闭合的 Markdown 行内标记
  const streamedText = smooth.typing ? stabilizeStreamingMarkdown(smooth.text) : message.text
  const displayText =
    message.autoRan || hasSqlWorkspace ? stripSqlSuggestion(streamedText) : streamedText
  const isLong = displayText.length > 700 || displayText.split('\n').length > 16
  const lastTool = message.tools[message.tools.length - 1]
  // 阶段只看真实状态：有正文 → 写下答案；最近一次工具还在跑 → 调用工具；否则 → 思考
  const thinkingStep: AgentThinkingStep = message.text
    ? 'write'
    : lastTool && /run|pending|start/i.test(lastTool.status)
      ? 'tool'
      : 'think'
  const live = streaming || smooth.typing
  const thoughtOpen = thoughtOpenSet ?? (streaming && !message.text)

  const summaryParts: string[] = []
  if (message.tools.length > 0) summaryParts.push(`${message.tools.length} 个工具`)
  if (failedCount > 0) summaryParts.push(`${failedCount} 项失败`)
  if (message.thought) summaryParts.push('思考过程')

  return (
    <div
      data-ai-message="assistant"
      className="flex animate-[rise-in_180ms_ease-out] items-start gap-2.5 pr-1"
    >
      <span className="brand-tile mt-0.5 h-7 w-7 shrink-0 rounded-full">
        <Sparkles size={13} />
      </span>

      <div className="min-w-0 flex-1 pt-1">
        {/* 当前阶段状态（思考 / 调用工具 / 写下答案）置顶展示 */}
        {live && !message.autoRan ? <AgentThinkingSteps active={thinkingStep} /> : null}
        {message.taskId ? <AgentTaskProgress taskId={message.taskId} /> : null}
        {message.tools.length > 0 && (
          <AgentToolCalls compact={!!message.taskId && !failedCount} tools={message.tools} streaming={streaming} stopped={stopped} />
        )}
        {message.approvals && message.approvals.length > 0 && (
          <div className="my-1.5 space-y-2">
            {message.approvals.map((item) => (
              <AgentApprovalCard
                key={item.approvalId}
                item={item}
                canRevise
                grantActive={
                  item.kind === 'resolved' &&
                  Boolean(item.grantId) &&
                  approvalGrants.some((g) => g.grantId === item.grantId)
                }
                onRevokeGrant={(grantId) => void revokeApprovalGrant({ grantId })}
                respond={(optionId, confirmedProd, revise, reviseFeedback) =>
                  respondApproval(optionId, confirmedProd, item.approvalId, revise, reviseFeedback)
                }
              />
            ))}
          </div>
        )}

        {message.tools.length > 0 && message.thought ? (
          <div className="mb-2">
            <button
              type="button"
              aria-expanded={thoughtOpen}
              onClick={() => setThoughtOpenSet(!thoughtOpen)}
              className="flex items-center gap-1.5 rounded-lg py-0.5 pr-1.5 text-[12px] text-muted transition-colors hover:text-ink"
            >
              {streaming ? (
                <span className="soft-pulse h-1.5 w-1.5 shrink-0 rounded-full bg-brand" />
              ) : (
                <Sparkles size={12} className="shrink-0" />
              )}
              <span className="font-medium">思考过程</span>
              <ChevronDown
                size={12}
                className={cx('shrink-0 transition-transform duration-200', thoughtOpen && 'rotate-180')}
              />
            </button>
            {thoughtOpen && (
              <p className="mt-1 max-h-56 overflow-y-auto whitespace-pre-wrap break-words border-l-2 border-brand/25 pl-2.5 text-[12px] leading-[18px] text-muted">
                {message.thought}
              </p>
            )}
          </div>
        ) : null}

        {hasDetails && message.tools.length === 0 && (
          <button
            type="button"
            aria-expanded={showDetails}
            onClick={() => setDetailsOpen((open) => !open)}
            className="mb-1.5 flex max-w-full items-center gap-1.5 rounded-lg px-1.5 py-1 text-[12px] text-muted transition-colors duration-150 hover:bg-panel-soft hover:text-ink"
          >
            {streaming ? (
              <Loader2 size={11} className="shrink-0 animate-spin text-brand" />
            ) : (
              failedCount > 0 ? <XCircle size={13} className="shrink-0 text-danger" /> : stopped ? <AlertCircle size={13} className="shrink-0 text-warn" /> : <CheckCircle2 size={13} className="shrink-0 text-success" />
            )}
            <span
              className={cx(
                'shrink-0 font-medium',
                streaming && 'agent-shimmer',
                !streaming && failedCount > 0 && 'text-danger',
                !streaming && !failedCount && stopped && 'text-warn'
              )}
            >
              {summary}
            </span>
            {!streaming && elapsed !== null && (
              <>
                <span className="shrink-0 text-muted/70">·</span>
                <span className="shrink-0">用时 {formatElapsed(elapsed)}</span>
              </>
            )}
            {summaryParts.length > 0 && (
              <>
                <span className="shrink-0 text-muted/70">·</span>
                <span className="truncate">{summaryParts.join(' · ')}</span>
              </>
            )}
            <ChevronDown
              size={12}
              className={cx('ml-0.5 shrink-0 transition-transform duration-200', showDetails && 'rotate-180')}
            />
          </button>
        )}

        {/* 思考过程与工具步骤折叠面板 */}
        {showDetails && message.tools.length === 0 && (
          <div className="mb-2 max-h-64 overflow-y-auto rounded-2xl bg-panel-soft/70 ring-1 ring-line/70">
            {message.thought && (
              <div className="px-3 py-2.5">
                <p className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium tracking-[0.02em] text-muted">
                  {streaming && <span className="soft-pulse h-1.5 w-1.5 rounded-full bg-brand" />}
                  思考过程
                </p>
                <p className="whitespace-pre-wrap break-words border-l-2 border-brand/25 pl-2.5 text-[12px] leading-[18px] text-muted">
                  {message.thought}
                </p>
              </div>
            )}
            {message.tools.length > 0 && (
              <div className={cx('space-y-0.5 px-1.5 pb-2', message.thought ? 'pt-0.5' : 'pt-2')}>
                {message.tools.map((tool, index) => {
                  const running = streaming && index === message.tools.length - 1
                  return (
                    <div
                      key={tool.id}
                      className={cx(
                        'flex animate-[rise-in_180ms_ease-out] items-center gap-1.5 rounded-lg px-1.5 py-1 text-[12px] text-muted transition-colors',
                        running && 'bg-panel text-ink shadow-[var(--app-shadow-card)]'
                      )}
                    >
                      {running ? (
                        <Loader2 size={10} className="shrink-0 animate-spin text-brand" />
                      ) : toolStatusClass(tool.status) === 'chip-danger' ? (
                        <XCircle size={10} className="shrink-0 text-danger" />
                      ) : (
                        <CheckCircle2 size={10} className="shrink-0 text-success" />
                      )}
                      <Wrench size={9} className="shrink-0 text-muted" />
                      <span className="min-w-0 flex-1 truncate">{tool.title}</span>
                      {tool.status ? (
                        <span className={`chip h-4 shrink-0 px-1.5 ${toolStatusClass(tool.status)}`}>
                          {TOOL_STATUS_LABEL[tool.status.toLowerCase()] ?? tool.status}
                        </span>
                      ) : null}
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )}

        {displayText ? (
          <div>
            <div
              className={
                answerCollapsed
                  ? 'relative max-h-44 overflow-hidden'
                  : 'relative'
              }
            >
              <MarkdownText text={displayText} onRunSql={streaming ? undefined : onRunSql} />
              {answerCollapsed && (
                <div className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-panel via-panel/70 to-transparent" />
              )}
            </div>
            {isLong && !streaming && (
              <button
                type="button"
                onClick={() => setAnswerCollapsed((collapsed) => !collapsed)}
                className="mt-0.5 flex items-center gap-1 rounded-lg px-1.5 py-1 text-[12px] text-muted transition-colors hover:bg-panel-soft hover:text-ink"
              >
                <ChevronDown
                  size={11}
                  className={`transition-transform ${answerCollapsed ? '' : 'rotate-180'}`}
                />
                {answerCollapsed ? '展开全文' : '收起'}
              </button>
            )}
          </div>
        ) : message.autoRan || streaming ? null : (
          <p className="agent-shimmer inline-block text-[12px] font-medium">
            {hasDetails ? '正在执行…' : '思考中…'}
          </p>
        )}

        {message.reviewOnly && !live && !message.interrupted && message.text && (
          <button type="button" className="btn btn-ghost text-xs" disabled={reviewed}
            onClick={() => setReviewed(true)}>
            {reviewed ? '方案已确认，未授予执行权限' : '确认方案，暂不执行'}
          </button>
        )}

        {message.autoRan && (
          <div
            className={cx(
              'mt-2 flex items-start gap-1.5 text-[12px] leading-4',
              message.autoRan.error
                ? 'rounded-lg bg-danger-bg/60 px-2 py-1.5 text-danger'
                : 'text-muted/90'
            )}
          >
            {message.autoRan.running ? (
              <Loader2 size={11} className="mt-[2px] shrink-0 animate-spin text-brand/70" />
            ) : message.autoRan.error ? (
              <XCircle size={11} className="mt-[2px] shrink-0" />
            ) : (
              <CheckCircle2 size={11} className="mt-[2px] shrink-0 text-success/70" />
            )}
            <span className="min-w-0 flex-1 break-words">
              {message.autoRan.running
                ? '正在写入工作区并执行…'
                : message.autoRan.error
                  ? `已写入 SQL「${message.autoRan.tabTitle}」，执行失败：${message.autoRan.error}`
                  : `已写入 SQL「${message.autoRan.tabTitle}」并执行${
                      message.autoRan.rowCount !== null
                        ? ` · ${message.autoRan.rowCount} 行`
                        : ''
                    }${
                      message.autoRan.durationMs !== null
                        ? ` · ${message.autoRan.durationMs}ms`
                        : ''
                    }${message.autoRan.chart ? '，图表已生成，见工作区' : '，结果见工作区'}`}
            </span>
          </div>
        )}

        {visibleWorkspaces.length > 0 && (
          <div className="mt-1.5 flex flex-wrap gap-1">
            {visibleWorkspaces.map((item, index) => (
              <span
                key={`${item.kind}-${index}`}
                title={item.error ?? item.detail}
                className={`chip max-w-full truncate ${item.error ? 'chip-danger' : ''}`}
              >
                {item.label}
                {item.error ? ' · 失败' : item.detail ? ` · ${item.detail}` : ''}
              </span>
            ))}
          </div>
        )}

        {message.suggestion && !message.autoRan ? (
          <div className="mt-2 overflow-hidden rounded-2xl border border-line bg-panel shadow-[var(--app-shadow-card)]">
            <div className="flex items-center justify-between gap-2 bg-panel-soft/60 px-3 py-2 text-[12px]">
              <span className="font-medium text-ink">建议 SQL</span>
              <span className="text-muted">只写入编辑器，不会执行</span>
            </div>
            {targetTab ? (
              <div className="max-h-40 overflow-auto py-1.5 font-mono text-[12px] leading-5">
                {diff.map((line, index) => (
                  <div
                    key={`${message.id}-${index}`}
                    className={`whitespace-pre-wrap break-all px-3 ${
                      line.kind === 'add'
                        ? 'bg-success-bg text-success'
                        : line.kind === 'remove'
                          ? 'bg-danger-bg text-danger'
                          : 'text-muted'
                    }`}
                  >
                    {line.kind === 'add' ? '+ ' : line.kind === 'remove' ? '- ' : '  '}
                    {line.text || ' '}
                  </div>
                ))}
              </div>
            ) : (
              <p className="px-3 py-2.5 text-[12px] leading-4 text-muted">
                目标 查询标签 已关闭或已切换连接，请重新发起。
              </p>
            )}
            <div className="flex items-center justify-end gap-1 px-3 py-2">
              <button
                type="button"
                onClick={() => onDismiss(message.id)}
                className="btn btn-ghost h-7 px-2.5 text-[12px]"
              >
                放弃
              </button>
              <button
                type="button"
                disabled={!targetTab}
                onClick={() => {
                  if (!targetTab || !message.suggestion) return
                  onApply(targetTab.id, message.suggestion.sql, message.id)
                }}
                className="btn btn-primary h-7 px-2.5 text-[12px]"
              >
                应用到编辑器
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  )
}
