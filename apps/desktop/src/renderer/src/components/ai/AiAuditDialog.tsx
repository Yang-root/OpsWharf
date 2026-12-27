import {
  AlertCircle,
  CheckCircle2,
  Download,
  History,
  Loader2,
  RefreshCw,
  X
} from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import type { AiAuditRecord, AiMode } from '@shared/api'
import { APPROVAL_GRANT_LEVEL_LABELS, APPROVAL_RISK_LABELS } from '../../../../shared/contracts/approval'
import {
  buildAiTimeline,
  filterAuditRecords,
  shortSessionId
} from '../../lib/ai-timeline'
import { useAiStore } from '../../stores/ai.store'

interface AiAuditDialogProps {
  mode: AiMode
  onClose: () => void
}

type Tab = 'timeline' | 'audit'
type AuditFilter = 'all' | 'error' | 'denied'
type AuditScope = 'session' | 'all'

const SOURCE_LABEL: Record<AiAuditRecord['source'], string> = {
  agent: 'Agent',
  user: '用户',
  diagnosis: '诊断'
}

const APPROVAL_LABEL: Record<NonNullable<AiAuditRecord['approval']>, string> = {
  allowed: '允许',
  denied: '拒绝',
  not_required: '无需审批'
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function formatTime(at: string | null): string {
  if (!at) return '—'
  const date = new Date(at)
  if (Number.isNaN(date.getTime())) return '—'
  return date.toLocaleString('zh-CN', {
    hour12: false,
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  })
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text
}

function AuditEntryCard({
  record,
  showSession
}: {
  record: AiAuditRecord
  showSession: boolean
}) {
  return (
    <div className="rounded-xl bg-panel-soft/60 p-2.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="chip chip-brand shrink-0">{SOURCE_LABEL[record.source]}</span>
        <span className="min-w-0 truncate text-[12px] font-medium text-ink">{record.tool}</span>
        <span
          className={`shrink-0 text-[12px] ${
            record.status === 'ok' ? 'text-success' : 'text-danger'
          }`}
        >
          {record.status === 'ok' ? '成功' : '失败'}
        </span>
        {(record.approvalLevel || record.approval) && (
          <span
            className={`shrink-0 text-[12px] ${
              record.approvalLevel === 'denied' ||
              record.approvalLevel === 'timeout' ||
              record.approvalLevel === 'hard_blocked' ||
              record.approval === 'denied'
                ? 'text-danger'
                : record.approvalLevel === 'revise'
                  ? 'text-info'
                  : record.approvalLevel === 'once' ||
                      record.approvalLevel === 'session' ||
                      record.approval === 'allowed'
                    ? 'text-success'
                    : 'text-muted'
            }`}
          >
            {record.approvalLevel
              ? APPROVAL_GRANT_LEVEL_LABELS[record.approvalLevel]
              : record.approval
                ? APPROVAL_LABEL[record.approval]
                : ''}
          </span>
        )}
        {record.finalRisk && (
          <span
            className={`chip shrink-0 ${
              record.finalRisk === 'critical'
                ? 'chip-danger'
                : record.finalRisk === 'high'
                  ? 'chip-warn'
                  : record.finalRisk === 'medium'
                    ? 'chip-info'
                    : 'chip-success'
            }`}
          >
            {APPROVAL_RISK_LABELS[record.finalRisk]}
          </span>
        )}
        {record.hardBlockRuleId && (
          <span className="chip chip-danger shrink-0 font-mono text-[10.5px]">
            {record.hardBlockRuleId}
          </span>
        )}
        <span className="ml-auto shrink-0 text-[12px] text-muted">
          {formatTime(record.at)} · {record.durationMs}ms
        </span>
      </div>
      {record.taskId && <p className="mt-1 break-all text-[12px] text-muted">任务 {record.taskId}</p>}
      {showSession && (
        <p className="mt-0.5 text-[12px] text-muted">
          会话：{shortSessionId(record.sessionId)}
          {record.connectionId ? ` · 连接：${record.connectionId}` : ''}
        </p>
      )}
      {!showSession && record.connectionId && (
        <p className="mt-0.5 text-[12px] text-muted">连接：{record.connectionId}</p>
      )}
      {record.args && (
        <details className="mt-1">
          <summary className="cursor-pointer text-[12px] text-muted">参数</summary>
          <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-all rounded bg-panel-soft/60 p-1.5 text-[12px] leading-4 text-ink">
            {record.args}
          </pre>
        </details>
      )}
      {record.error && (
        <p className="mt-1 whitespace-pre-wrap break-all text-[12px] leading-4 text-danger">
          {record.error}
        </p>
      )}
    </div>
  )
}

/** 会话审计与回溯：时间线 + 审计列表，只读展示。 */
export function AiAuditDialog({ mode, onClose }: AiAuditDialogProps) {
  const sessionId = useAiStore((state) => state.sessions[mode])
  const messages = useAiStore((state) => state.messages[mode])

  const [tab, setTab] = useState<Tab>('timeline')
  const [scope, setScope] = useState<AuditScope>('session')
  const [filter, setFilter] = useState<AuditFilter>('all')
  const [keyword, setKeyword] = useState('')
  const [entries, setEntries] = useState<AiAuditRecord[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [refreshedAt, setRefreshedAt] = useState<string | null>(null)

  async function load(): Promise<void> {
    if (scope === 'session' && !sessionId) {
      setEntries([])
      setError(null)
      setLoading(false)
      return
    }
    setLoading(true)
    setError(null)
    try {
      const list = await window.api.ai.audit({
        sessionId: scope === 'session' ? sessionId ?? undefined : undefined,
        limit: 500
      })
      setEntries(list)
      setRefreshedAt(new Date().toISOString())
    } catch (cause) {
      setError(messageOf(cause))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope, sessionId])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); onClose() }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const timelineAudit = useMemo(
    () => (sessionId ? entries.filter((record) => record.sessionId === sessionId) : []),
    [entries, sessionId]
  )
  const timeline = useMemo(
    () => buildAiTimeline(messages, timelineAudit, keyword),
    [messages, timelineAudit, keyword]
  )
  const auditList = useMemo(
    () => filterAuditRecords(entries, { status: filter, keyword }),
    [entries, filter, keyword]
  )

  async function exportCsv(): Promise<void> {
    setNotice(null)
    try {
      const result = await window.api.ai.exportAudit(scope==='session'?{sessionId:sessionId??''}:undefined)
      setNotice(result.saved ? `已导出审计：${result.path}` : null)
    } catch (cause) {
      setNotice(messageOf(cause))
    }
  }

  const modeLabel = mode === 'agent' ? 'Agent' : 'Copilot'

  return (
    <div className="absolute inset-x-0 bottom-0 top-12 z-30 flex flex-col border-t border-line bg-panel shadow-[var(--app-shadow-pop)]">
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-line px-3">
        <History size={13} className="shrink-0 text-brand" />
        <p className="shrink-0 text-[12px] font-semibold text-ink">会话审计与回溯</p>
        <p className="min-w-0 truncate text-[12px] text-muted">
          {modeLabel} · {shortSessionId(sessionId)}
        </p>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading}
            title="刷新审计"
            aria-label="刷新审计"
            className="icon-btn h-6 w-6"
          >
            <RefreshCw size={12} className={loading ? 'animate-spin' : undefined} />
          </button>
          <button
            type="button"
            onClick={() => void exportCsv()}
            disabled={scope==='session' && !sessionId}
            title={scope==='session'?'导出本会话全部记录':'导出全部审计记录'}
            aria-label="导出 CSV"
            className="icon-btn h-6 w-6"
          >
            <Download size={12} />
          </button>
          <button
            type="button"
            onClick={onClose}
            title="关闭"
            aria-label="关闭审计面板"
            className="icon-btn h-6 w-6"
          >
            <X size={12} />
          </button>
        </div>
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-line px-3 py-1.5">
        <div className="segmented">
          <button
            type="button"
            onClick={() => setTab('timeline')}
            className={`segmented-item h-[22px] px-2 text-[12px] ${
              tab === 'timeline' ? 'is-active' : ''
            }`}
          >
            时间线
          </button>
          <button
            type="button"
            onClick={() => setTab('audit')}
            className={`segmented-item h-[22px] px-2 text-[12px] ${
              tab === 'audit' ? 'is-active' : ''
            }`}
          >
            审计
          </button>
        </div>

        <input
          value={keyword}
          onChange={(event) => setKeyword(event.target.value)}
          placeholder="搜索消息 / 工具 / 参数"
          spellCheck={false}
          className="field h-6 min-w-24 flex-1 px-2 text-[12px]"
        />

        {tab === 'audit' && (
          <>
            <select
              value={scope}
              onChange={(event) => setScope(event.target.value as AuditScope)}
              className="field h-6 w-auto px-1 text-[12px]"
              title="审计范围"
            >
              <option value="session">当前会话</option>
              <option value="all">全部会话</option>
            </select>
            <select
              value={filter}
              onChange={(event) => setFilter(event.target.value as AuditFilter)}
              className="field h-6 w-auto px-1 text-[12px]"
              title="状态筛选"
            >
              <option value="all">全部状态</option>
              <option value="error">失败 / 拒绝</option>
              <option value="denied">仅拒绝</option>
            </select>
          </>
        )}
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-3 py-1 text-[12px] text-muted">
        <span>{tab === 'timeline' ? `${timeline.length} 项` : `${auditList.length} 条`}</span>
        <span>· 最近 500 条审计</span>
        {refreshedAt && (
          <span>
            · 更新于{' '}
            {new Date(refreshedAt).toLocaleTimeString('zh-CN', { hour12: false })}
          </span>
        )}
      </div>

      {error && (
        <div className="mx-3 mt-2 flex shrink-0 items-start gap-1.5 rounded-lg border border-danger/25 bg-danger/10 px-2 py-1.5 text-[12px] text-danger">
          <AlertCircle size={11} className="mt-0.5 shrink-0" />
          <span className="min-w-0 break-all">{error}</span>
        </div>
      )}
      {notice && (
        <div className="mx-3 mt-2 flex shrink-0 items-center gap-1.5 rounded-lg border border-success/25 bg-success/10 px-2 py-1.5 text-[12px] text-success">
          <CheckCircle2 size={11} className="shrink-0" />
          <span className="min-w-0 flex-1 truncate">{notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            aria-label="关闭提示"
            className="shrink-0 text-success/70 hover:text-success"
          >
            <X size={10} />
          </button>
        </div>
      )}

      <div className="min-h-0 flex-1 space-y-2 overflow-auto p-3">
        {loading && entries.length === 0 && messages.length === 0 ? (
          <p className="flex items-center justify-center gap-1.5 py-8 text-[12px] text-muted">
            <Loader2 size={12} className="animate-spin" />
            加载审计…
          </p>
        ) : tab === 'timeline' ? (
          timeline.length === 0 ? (
            <p className="py-8 text-center text-[12px] text-muted">
              当前会话暂无消息或审计记录
            </p>
          ) : (
            timeline.map((item) =>
              item.kind === 'message' ? (
                <div
                  key={item.id}
                  className={`rounded-lg border p-2 ${
                    item.role === 'user'
                      ? 'border-brand/20 bg-brand-soft/40'
                      : 'border-line bg-panel-soft/30'
                  }`}
                >
                  <div className="flex items-center gap-1.5 text-[12px] text-muted">
                    <span
                      className={`chip shrink-0 ${item.role === 'user' ? 'chip-brand' : ''}`}
                    >
                      {item.role === 'user' ? '提问' : '回复'}
                    </span>
                    <span>{formatTime(item.at)}</span>
                  </div>
                  <p className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words text-[12px] leading-5 text-ink">
                    {truncate(item.text, 2000) || '（空内容）'}
                  </p>
                  {item.thought && (
                    <details className="mt-1">
                      <summary className="cursor-pointer text-[12px] text-muted">思考</summary>
                      <p className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-words text-[12px] leading-4 text-muted">
                        {truncate(item.thought, 1500)}
                      </p>
                    </details>
                  )}
                </div>
              ) : (
                <AuditEntryCard
                  key={item.id}
                  record={item.record}
                  showSession={false}
                />
              )
            )
          )
        ) : auditList.length === 0 ? (
          <p className="py-8 text-center text-[12px] text-muted">
            {scope === 'session' && !sessionId
              ? '当前会话尚未建立，切换到「全部会话」查看历史审计'
              : '没有符合条件的审计记录'}
          </p>
        ) : (
          auditList.map((record, index) => (
            <AuditEntryCard
              key={`${record.at}-${record.tool}-${index}`}
              record={record}
              showSession={scope === 'all'}
            />
          ))
        )}
      </div>
    </div>
  )
}
