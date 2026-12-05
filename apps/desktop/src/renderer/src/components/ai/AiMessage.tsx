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
import type { AiMessage } from '../../stores/ai.store'
import type { SqlTab } from '../../stores/workspace.store'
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
}

export function AiMessageItem({
  message,
  targetTab,
  streaming,
  onApply,
  onDismiss
}: AiMessageItemProps) {
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [answerCollapsed, setAnswerCollapsed] = useState(false)
  const [elapsed, setElapsed] = useState<number | null>(null)
  const startRef = useRef<number | null>(streaming ? Date.now() : null)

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

  if (message.role === 'user') {
    return (
      <div className="flex justify-end pl-8">
        <div className="max-w-full rounded-2xl rounded-br-md border border-line bg-panel-soft px-3 py-2 text-[12px] leading-6 text-ink">
          <p className="whitespace-pre-wrap break-words">{message.text}</p>
          {message.attachments?.length ? (
            <p className="mt-1 flex flex-wrap gap-1 text-[12px] leading-4 text-muted">
              {message.attachments.map((name, index) => (
                <span
                  key={`${name}-${index}`}
                  className="max-w-[180px] truncate rounded border border-line bg-panel px-1 py-0.5"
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
  const displayText =
    message.autoRan || hasSqlWorkspace ? stripSqlSuggestion(message.text) : message.text
  const isLong = displayText.length > 700 || displayText.split('\n').length > 16

  const summaryParts: string[] = []
  if (message.tools.length > 0) summaryParts.push(`${message.tools.length} 个工具`)
  if (failedCount > 0) summaryParts.push(`${failedCount} 项失败`)
  if (message.thought) summaryParts.push('思考过程')

  return (
    <div className="flex items-start gap-2.5 pr-1">
      <span className="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full bg-brand-soft text-brand">
        <Sparkles size={12} />
      </span>

      <div className="min-w-0 flex-1 pt-0.5">
        {hasDetails && (
          <button
            type="button"
            onClick={() => setDetailsOpen((open) => !open)}
            className="mb-1.5 flex max-w-full items-center gap-1.5 rounded-md px-1 py-0.5 text-[12px] text-muted transition-colors hover:bg-panel-soft hover:text-ink"
          >
            {streaming ? (
              <Loader2 size={11} className="shrink-0 animate-spin text-brand" />
            ) : (
              failedCount > 0 ? <XCircle size={13} className="shrink-0 text-danger" /> : stopped ? <AlertCircle size={13} className="shrink-0 text-warn" /> : <CheckCircle2 size={13} className="shrink-0 text-success" />
            )}
            <span className={`shrink-0 font-medium ${failedCount ? 'text-danger' : stopped ? 'text-warn' : ''}`}>{summary}</span>
            {!streaming && elapsed !== null && (
              <>
                <span className="shrink-0 text-muted">·</span>
                <span className="shrink-0">用时 {formatElapsed(elapsed)}</span>
              </>
            )}
            {summaryParts.length > 0 && (
              <>
                <span className="shrink-0 text-muted">·</span>
                <span className="truncate">{summaryParts.join(' · ')}</span>
              </>
            )}
            <ChevronDown
              size={12}
              className={`ml-0.5 shrink-0 transition-transform ${showDetails ? 'rotate-180' : ''}`}
            />
          </button>
        )}

        {showDetails && (
          <div className="mb-2 max-h-64 overflow-y-auto rounded-lg border border-line bg-panel-soft/60">
            {message.thought && (
              <div className="border-b border-line/70 px-2.5 py-2">
                <p className="mb-1 text-[12px] font-medium uppercase tracking-wide text-muted">
                  思考过程
                </p>
                <p className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words border-l-2 border-line pl-2 text-[12px] leading-4 text-muted">
                  {message.thought}
                </p>
              </div>
            )}
            {message.tools.length > 0 && (
              <div className="space-y-1 px-2.5 py-2">
                {message.tools.map((tool, index) => {
                  const running = streaming && index === message.tools.length - 1
                  return (
                    <div key={tool.id} className="flex items-center gap-1.5 text-[12px] text-muted">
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
                        <span className={`chip h-4 shrink-0 ${toolStatusClass(tool.status)}`}>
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
              <MarkdownText text={displayText} />
              {answerCollapsed && (
                <div className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-panel via-panel/70 to-transparent" />
              )}
            </div>
            {isLong && !streaming && (
              <button
                type="button"
                onClick={() => setAnswerCollapsed((collapsed) => !collapsed)}
                className="mt-0.5 flex items-center gap-1 rounded px-1 py-0.5 text-[12px] text-muted transition-colors hover:text-ink"
              >
                <ChevronDown
                  size={11}
                  className={`transition-transform ${answerCollapsed ? '' : 'rotate-180'}`}
                />
                {answerCollapsed ? '展开全文' : '收起'}
              </button>
            )}
          </div>
        ) : message.autoRan ? null : (
          <p className="animate-pulse text-[12px] text-muted">
            {hasDetails ? '正在执行…' : '思考中…'}
          </p>
        )}

        {message.autoRan && (
          <div
            className={`mt-2 flex items-start gap-1.5 rounded-lg border px-2.5 py-1.5 text-[12px] leading-4 ${
              message.autoRan.running
                ? 'border-line bg-panel-soft text-muted'
                : message.autoRan.error
                  ? 'border-danger/25 bg-danger/10 text-danger'
                  : 'border-success/25 bg-success/10 text-success'
            }`}
          >
            {message.autoRan.running ? (
              <Loader2 size={11} className="mt-px shrink-0 animate-spin text-brand" />
            ) : message.autoRan.error ? (
              <XCircle size={11} className="mt-px shrink-0" />
            ) : (
              <CheckCircle2 size={11} className="mt-px shrink-0" />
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
          <div className="mt-2 overflow-hidden rounded-lg border border-line bg-panel">
            <div className="flex items-center justify-between gap-2 border-b border-line px-2.5 py-1.5 text-[12px]">
              <span className="font-medium text-ink">建议 SQL</span>
              <span className="text-muted">只写入编辑器，不会执行</span>
            </div>
            {targetTab ? (
              <div className="max-h-40 overflow-auto py-1 font-mono text-[12px] leading-4">
                {diff.map((line, index) => (
                  <div
                    key={`${message.id}-${index}`}
                    className={`whitespace-pre-wrap break-all px-2.5 ${
                      line.kind === 'add'
                        ? 'bg-success/10 text-success'
                        : line.kind === 'remove'
                          ? 'bg-danger/10 text-danger'
                          : 'text-muted'
                    }`}
                  >
                    {line.kind === 'add' ? '+ ' : line.kind === 'remove' ? '- ' : '  '}
                    {line.text || ' '}
                  </div>
                ))}
              </div>
            ) : (
              <p className="px-2.5 py-2 text-[12px] leading-4 text-muted">
                目标 查询标签 已关闭或已切换连接，请重新发起。
              </p>
            )}
            <div className="flex items-center justify-end gap-1 border-t border-line px-2 py-1.5">
              <button
                type="button"
                onClick={() => onDismiss(message.id)}
                className="btn btn-ghost h-6 px-2 text-[12px]"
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
                className="btn h-6 bg-brand-soft px-2 text-[12px] text-brand hover:bg-brand/15 disabled:cursor-not-allowed disabled:opacity-40"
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
