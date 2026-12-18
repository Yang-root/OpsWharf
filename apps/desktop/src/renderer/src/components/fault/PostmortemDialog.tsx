import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Clock3,
  FileText,
  Loader2,
  RefreshCw,
  ShieldCheck,
  X,
  XCircle
} from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import type {
  FaultEventDetail,
  PostmortemDraft,
  PostmortemDraftStatus,
  PostmortemDraftSummary,
  PostmortemFollowUp,
  PostmortemKnowledgeEntry,
  PostmortemSourceState,
  PostmortemStatement
} from '@shared/api'
import { confirmAction, notify } from '../../lib/feedback'

const ENV_LABEL: Record<string, string> = { prod: '生产', test: '测试', local: '本地' }

const EVENT_STATUS_LABEL: Record<FaultEventDetail['status'], string> = {
  open: '待诊断',
  diagnosing: '诊断中',
  'waiting-confirm': '待确认',
  recovering: '恢复中',
  verifying: '验证中',
  recovered: '已恢复',
  failed: '未恢复',
  stopped: '已停止',
  interrupted: '已中断'
}

const DRAFT_STATUS_META: Record<
  PostmortemDraftStatus,
  { label: string; className: string }
> = {
  draft: { label: '待审核草稿', className: 'bg-warn/10 text-warn' },
  approved: { label: '已通过', className: 'bg-success/10 text-success' },
  rejected: { label: '已驳回', className: 'bg-danger/10 text-danger' }
}

const SOURCE_LABEL: Record<PostmortemSourceState['id'], string> = {
  fault: '故障事件',
  release: '发布记录',
  notification: '告警通知',
  'script-run': '脚本运行',
  audit: '操作审计'
}

const SOURCE_STATUS_META: Record<
  PostmortemSourceState['status'],
  { label: string; className: string }
> = {
  ok: { label: '已读取', className: 'text-success' },
  empty: { label: '无记录', className: 'text-muted' },
  failed: { label: '读取失败', className: 'text-danger' }
}

const STATEMENT_META: Record<
  PostmortemStatement['kind'],
  { label: string; hint: string; className: string; border: string }
> = {
  fact: {
    label: '事实',
    hint: '已采集且可引用',
    className: 'bg-success/10 text-success',
    border: 'border-success/20'
  },
  assumption: {
    label: '假设',
    hint: '未验证，不能当作结论',
    className: 'bg-warn/10 text-warn',
    border: 'border-warn/20'
  },
  gap: {
    label: '证据缺口',
    hint: '缺失或未验证',
    className: 'bg-danger/10 text-danger',
    border: 'border-danger/20'
  }
}

const FOLLOWUP_META: Record<PostmortemFollowUp['kind'], string> = {
  monitoring: '监控',
  automation: '自动化',
  runbook: '手册',
  process: '流程',
  verification: '验证'
}

function formatTime(value: string | null): string {
  if (!value) return '时间未知'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString()
}

function formatDay(value: string | null): string {
  if (!value) return '—'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString()
}

function buildConditions(draft: PostmortemDraft): string {
  const lines = [
    `环境=${ENV_LABEL[draft.env] ?? draft.env}`,
    `连接=${draft.connectionName}`
  ]
  const container = draft.followUps[0]?.applicableConditions.find((item) =>
    item.startsWith('容器=')
  )
  if (container) lines.push(container)
  const project = draft.followUps[0]?.applicableConditions.find((item) =>
    item.startsWith('项目=')
  )
  if (project) lines.push(project)
  return lines.join('\n')
}

function EvidenceChips({ items }: { items: PostmortemDraft['facts'][number]['evidence'] }) {
  if (items.length === 0) return <p className="mt-1 text-[11px] text-muted">无证据引用</p>
  return (
    <div className="mt-1 flex flex-wrap gap-1">
      {items.map((item) => (
        <span
          key={`${item.type}:${item.id}`}
          title={`${item.type}: ${item.id}`}
          className="rounded border border-line bg-panel-soft px-1.5 py-0.5 text-[10px] text-muted"
        >
          {item.label}
        </span>
      ))}
    </div>
  )
}

function StatementList({ kind, items }: { kind: PostmortemStatement['kind']; items: PostmortemStatement[] }) {
  const meta = STATEMENT_META[kind]
  return (
    <section className="min-w-0">
      <div className="mb-1.5 flex items-center gap-2">
        <span className={`chip ${meta.className}`}>{meta.label}</span>
        <span className="text-[11px] text-muted">{meta.hint}</span>
      </div>
      {items.length === 0 ? (
        <p className="rounded-xl border border-line bg-panel-soft/30 px-2.5 py-2 text-[11px] text-muted">
          无{meta.label}记录。
        </p>
      ) : (
        <div className="grid gap-1.5">
          {items.map((item) => (
            <div key={item.id} className={`rounded-lg border bg-panel-soft/30 px-2.5 py-2 ${meta.border}`}>
              <p className="text-[12px] font-medium text-ink">{item.title}</p>
              <p className="mt-0.5 break-words text-[11px] leading-5 text-muted">{item.detail}</p>
              <EvidenceChips items={item.evidence} />
            </div>
          ))}
        </div>
      )}
    </section>
  )
}

function SourceRow({ source }: { source: PostmortemSourceState }) {
  const meta = SOURCE_STATUS_META[source.status]
  return (
    <div className="flex items-start gap-2 rounded-xl border border-line bg-panel-soft/30 px-2.5 py-1.5">
      <div className="min-w-0 flex-1">
        <p className="text-[12px] text-ink">{SOURCE_LABEL[source.id]}</p>
        <p className="truncate text-[11px] text-muted" title={source.detail}>
          {source.detail}
        </p>
        {source.error && (
          <p className="mt-0.5 break-words text-[11px] text-danger">{source.error}</p>
        )}
      </div>
      <span className={`shrink-0 text-[11px] ${meta.className}`}>{meta.label}</span>
    </div>
  )
}

export function PostmortemDialog({
  event,
  onClose
}: {
  event: FaultEventDetail
  onClose: () => void
}) {
  const [lookbackHours, setLookbackHours] = useState(24)
  const [draft, setDraft] = useState<PostmortemDraft | null>(null)
  const [history, setHistory] = useState<PostmortemDraftSummary[]>([])
  const [entries, setEntries] = useState<PostmortemKnowledgeEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [reviewer, setReviewer] = useState('')
  const [comment, setComment] = useState('')
  const [conditionsText, setConditionsText] = useState('')

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError('')
    Promise.all([
      window.api.postmortem.list({ eventId: event.id, limit: 20 }),
      window.api.postmortem.knowledge({ eventId: event.id, limit: 50 })
    ])
      .then(async ([list, knowledge]) => {
        if (cancelled) return
        setHistory(list)
        setEntries(knowledge)
        if (list.length > 0) {
          const detail = await window.api.postmortem.detail(list[0].id)
          if (cancelled) return
          setDraft(detail)
          setConditionsText(buildConditions(detail))
          setReviewer(detail.review?.reviewer ?? '')
          setComment(detail.review?.comment ?? '')
        }
      })
      .catch((cause) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : '读取复盘失败')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [event.id])

  const canReview = draft?.status === 'draft'

  async function refreshLists(): Promise<void> {
    const [list, knowledge] = await Promise.all([
      window.api.postmortem.list({ eventId: event.id, limit: 20 }),
      window.api.postmortem.knowledge({ eventId: event.id, limit: 50 })
    ])
    setHistory(list)
    setEntries(knowledge)
  }

  async function generate(): Promise<void> {
    setBusy(true)
    setError('')
    try {
      const created = await window.api.postmortem.create({
        eventId: event.id,
        lookbackHours
      })
      setDraft(created)
      setConditionsText(buildConditions(created))
      setReviewer('')
      setComment('')
      await refreshLists()
      notify('复盘草稿已生成')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '生成复盘失败')
    } finally {
      setBusy(false)
    }
  }

  async function loadHistory(item: PostmortemDraftSummary): Promise<void> {
    setBusy(true)
    setError('')
    try {
      const detail = await window.api.postmortem.detail(item.id)
      setDraft(detail)
      setConditionsText(
        detail.review ? '' : buildConditions(detail)
      )
      setReviewer(detail.review?.reviewer ?? '')
      setComment(detail.review?.comment ?? '')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '读取复盘详情失败')
    } finally {
      setBusy(false)
    }
  }

  function parseConditions(): string[] {
    return conditionsText
      .split(/\r?\n/)
      .map((item) => item.trim())
      .filter(Boolean)
  }

  async function approve(): Promise<void> {
    if (!draft) return
    if (!reviewer.trim()) {
      setError('请填写审核人')
      return
    }
    const conditions = parseConditions()
    if (conditions.length === 0) {
      setError('审核通过时至少填写 1 条适用条件')
      return
    }
    const accepted = await confirmAction({
      title: '审核通过并纳入知识库',
      message: `将生成知识条目并记录审核人「${reviewer.trim()}」与 ${conditions.length} 条适用条件。审核通过后草稿不可再次审核。`,
      confirmLabel: '通过并入库'
    })
    if (!accepted) return
    setBusy(true)
    setError('')
    try {
      const result = await window.api.postmortem.review({
        draftId: draft.id,
        decision: 'approved',
        reviewer: reviewer.trim(),
        comment: comment.trim(),
        applicableConditions: conditions
      })
      setDraft(result.draft)
      await refreshLists()
      notify(
        result.entry
          ? `已纳入知识库：v${result.entry.version}`
          : '审核已通过'
      )
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '审核失败')
    } finally {
      setBusy(false)
    }
  }

  async function reject(): Promise<void> {
    if (!draft) return
    if (!reviewer.trim()) {
      setError('请填写审核人')
      return
    }
    if (!comment.trim()) {
      setError('驳回时必须填写原因')
      return
    }
    const accepted = await confirmAction({
      title: '驳回复盘草稿',
      message: '驳回后不会生成知识条目，原因会保留在草稿审核记录中。',
      confirmLabel: '驳回',
      danger: true
    })
    if (!accepted) return
    setBusy(true)
    setError('')
    try {
      const result = await window.api.postmortem.review({
        draftId: draft.id,
        decision: 'rejected',
        reviewer: reviewer.trim(),
        comment: comment.trim()
      })
      setDraft(result.draft)
      await refreshLists()
      notify('复盘草稿已驳回')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '审核失败')
    } finally {
      setBusy(false)
    }
  }

  const headerMeta = useMemo(
    () =>
      `${event.connectionName} · ${ENV_LABEL[event.env] ?? event.env} · ${EVENT_STATUS_LABEL[event.status]} · ${event.targetContainerName}`,
    [event]
  )

  return createPortal(
    <div className="dialog-backdrop" onMouseDown={onClose}>
      <div
        className="dialog-panel max-h-[90vh] w-[900px] max-w-full overflow-y-auto"
        role="dialog"
        aria-modal="true"
        aria-label="故障复盘与知识沉淀"
        onMouseDown={(mouseEvent) => mouseEvent.stopPropagation()}
      >
        <div className="sticky top-0 z-10 flex items-start justify-between gap-3 border-b border-line bg-panel px-5 py-3.5">
          <div className="flex min-w-0 items-start gap-2">
            <BookOpen size={16} className="mt-0.5 shrink-0 text-brand" />
            <div className="min-w-0">
              <h2 className="text-[14px] font-semibold text-ink">故障复盘与知识沉淀</h2>
              <p className="mt-0.5 truncate text-[11px] text-muted" title={event.title}>
                {event.title} · {headerMeta}
              </p>
            </div>
          </div>
          <button type="button" className="icon-btn -mr-1 -mt-1" onClick={onClose} aria-label="关闭">
            <X size={15} />
          </button>
        </div>

        <div className="grid gap-3 px-5 py-4">
          <div className="flex flex-wrap items-end gap-2 rounded-xl border border-line bg-panel-soft/30 px-3 py-2">
            <label className="grid gap-1">
              <span className="text-[11px] text-muted">回看时长</span>
              <select
                className="field h-7 w-[120px] text-[12px]"
                value={lookbackHours}
                onChange={(changeEvent) => setLookbackHours(Number(changeEvent.target.value))}
                disabled={busy || loading}
              >
                <option value={12}>12 小时</option>
                <option value={24}>24 小时</option>
                <option value={72}>72 小时</option>
                <option value={168}>168 小时</option>
              </select>
            </label>
            <button
              type="button"
              className="btn btn-primary h-7 text-[12px]"
              disabled={busy || loading}
              onClick={() => void generate()}
            >
              {busy ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
              {draft ? '重新生成草稿' : '生成复盘草稿'}
            </button>
            <p className="ml-auto max-w-[520px] text-[11px] leading-4 text-muted">
              只汇总本地事实、假设与证据缺口；审核通过后才会生成知识条目，不会自动修改手册或执行检查项。
            </p>
          </div>

          {error && (
            <p className="rounded-lg border border-danger/30 bg-danger/5 px-3 py-2 text-[12px] text-danger">
              {error}
            </p>
          )}

          {loading && !draft && (
            <div className="grid place-items-center py-10 text-[12px] text-muted">
              <Loader2 size={16} className="animate-spin" />
            </div>
          )}

          {!loading && !draft && (
            <div className="rounded-xl border border-line bg-panel-soft/30 px-4 py-8 text-center text-[12px] text-muted">
              <BookOpen size={24} className="mx-auto mb-2 opacity-50" />
              该事件还没有复盘草稿
              <p className="mt-1 text-[11px]">
                选择回看时长后点击「生成复盘草稿」，草稿只保存在本地，审核通过后才会进入知识库。
              </p>
            </div>
          )}

          {draft && (
            <>
              <section className="rounded-2xl border border-line bg-panel shadow-[var(--app-shadow-card)] px-3 py-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className={`chip ${DRAFT_STATUS_META[draft.status].className}`}>
                    {DRAFT_STATUS_META[draft.status].label}
                  </span>
                  <span className="text-[11px] text-muted">
                    窗口 {formatDay(draft.windowStart)} → {formatDay(draft.windowEnd)}
                  </span>
                  <span className="ml-auto text-[11px] text-muted">
                    更新 {formatDay(draft.updatedAt)}
                  </span>
                </div>
                <p className="mt-2 text-[12px] leading-5 text-ink">{draft.headline}</p>
                {draft.review && (
                  <p className="mt-1.5 flex items-center gap-1.5 text-[11px] text-muted">
                    {draft.review.decision === 'approved' ? (
                      <CheckCircle2 size={12} className="text-success" />
                    ) : (
                      <XCircle size={12} className="text-danger" />
                    )}
                    审核人 {draft.review.reviewer} · {formatDay(draft.review.reviewedAt)}
                    {draft.review.comment ? ` · ${draft.review.comment}` : ''}
                    {draft.review.entryId ? ' · 已生成知识条目' : ''}
                  </p>
                )}
              </section>

              <section>
                <h3 className="mb-1.5 flex items-center gap-1.5 text-[12px] font-medium text-ink">
                  <FileText size={13} className="text-muted" />
                  来源状态
                </h3>
                <div className="grid grid-cols-2 gap-1.5">
                  {draft.sources.map((source) => (
                    <SourceRow key={source.id} source={source} />
                  ))}
                </div>
              </section>

              <section className="grid gap-3">
                <StatementList kind="fact" items={draft.facts} />
                <StatementList kind="assumption" items={draft.assumptions} />
                <StatementList kind="gap" items={draft.gaps} />
              </section>

              <section>
                <h3 className="mb-1.5 flex items-center gap-1.5 text-[12px] font-medium text-ink">
                  <ShieldCheck size={13} className="text-muted" />
                  后续检查项（需人工确认）
                </h3>
                {draft.followUps.length === 0 ? (
                  <p className="text-[11px] text-muted">没有生成后续检查项。</p>
                ) : (
                  <div className="grid gap-1.5">
                    {draft.followUps.map((item) => (
                      <div key={item.id} className="rounded-xl border border-line bg-panel-soft/30 px-2.5 py-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="chip bg-brand-soft text-brand-text">
                            {FOLLOWUP_META[item.kind]}
                          </span>
                          <span className="text-[12px] font-medium text-ink">{item.title}</span>
                          <span className="text-[10px] text-warn">需人工确认，不自动执行</span>
                        </div>
                        <p className="mt-1 text-[11px] leading-5 text-muted">{item.detail}</p>
                        <div className="mt-1 flex flex-wrap gap-1">
                          {item.applicableConditions.map((condition) => (
                            <span
                              key={condition}
                              className="rounded border border-line bg-panel px-1.5 py-0.5 text-[10px] text-muted"
                            >
                              {condition}
                            </span>
                          ))}
                        </div>
                        <EvidenceChips items={item.evidence} />
                      </div>
                    ))}
                  </div>
                )}
              </section>

              <section>
                <h3 className="mb-1.5 flex items-center gap-1.5 text-[12px] font-medium text-ink">
                  <Clock3 size={13} className="text-muted" />
                  合并时间线（{draft.timeline.length}）
                </h3>
                <div className="grid max-h-64 gap-1 overflow-y-auto pr-1">
                  {draft.timeline.map((item) => (
                    <div key={item.id} className="flex items-start gap-2 rounded-lg border border-line/70 px-2.5 py-1.5">
                      <span className="w-[116px] shrink-0 text-[10px] text-muted">{formatTime(item.at)}</span>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[11px] text-muted">{SOURCE_LABEL[item.source]}</span>
                          <span className="text-[12px] text-ink">{item.title}</span>
                        </div>
                        <p className="mt-0.5 break-words text-[11px] text-muted">{item.detail}</p>
                      </div>
                    </div>
                  ))}
                </div>
              </section>

              {draft.notes.length > 0 && (
                <section className="rounded-xl border border-line bg-panel-soft/30 px-3 py-2">
                  <p className="text-[11px] font-medium text-muted">生成说明</p>
                  <ul className="mt-1 grid gap-0.5">
                    {draft.notes.map((note) => (
                      <li key={note} className="text-[11px] leading-4 text-muted">
                        · {note}
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              <section className="rounded-2xl border border-line bg-panel shadow-[var(--app-shadow-card)] px-3 py-3">
                <h3 className="mb-2 flex items-center gap-1.5 text-[12px] font-medium text-ink">
                  <ShieldCheck size={13} className="text-muted" />
                  人工审核
                </h3>
                {canReview ? (
                  <div className="grid gap-2">
                    <div className="grid grid-cols-[180px_1fr] gap-2">
                      <label className="grid gap-1">
                        <span className="text-[11px] text-muted">审核人</span>
                        <input
                          className="field h-7 text-[12px]"
                          value={reviewer}
                          maxLength={40}
                          onChange={(changeEvent) => setReviewer(changeEvent.target.value)}
                          placeholder="姓名或工号"
                        />
                      </label>
                      <label className="grid gap-1">
                        <span className="text-[11px] text-muted">审核备注（驳回时必填）</span>
                        <input
                          className="field h-7 text-[12px]"
                          value={comment}
                          maxLength={500}
                          onChange={(changeEvent) => setComment(changeEvent.target.value)}
                          placeholder="根因确认、改进项或驳回原因"
                        />
                      </label>
                    </div>
                    <label className="grid gap-1">
                      <span className="text-[11px] text-muted">
                        适用条件（每行一条，通过时必填 1–10 条）
                      </span>
                      <textarea
                        className="field min-h-[72px] resize-y text-[12px]"
                        value={conditionsText}
                        onChange={(changeEvent) => setConditionsText(changeEvent.target.value)}
                        placeholder={buildConditions(draft)}
                      />
                    </label>
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        className="btn btn-danger h-7 text-[12px]"
                        disabled={busy}
                        onClick={() => void reject()}
                      >
                        驳回
                      </button>
                      <button
                        type="button"
                        className="btn btn-primary h-7 text-[12px]"
                        disabled={busy || !reviewer.trim()}
                        onClick={() => void approve()}
                      >
                        {busy ? <Loader2 size={12} className="animate-spin" /> : <CheckCircle2 size={12} />}
                        审核通过并纳入知识库
                      </button>
                    </div>
                  </div>
                ) : (
                  <p className="flex items-start gap-1.5 text-[11px] text-muted">
                    <AlertTriangle size={12} className="mt-0.5 shrink-0 text-warn" />
                    该草稿已审核，不能重复审核。审核结论与备注已保留在上方。
                  </p>
                )}
              </section>

              <div className="grid gap-3 md:grid-cols-2">
                <section>
                  <h3 className="mb-1.5 text-[12px] font-medium text-ink">该事件历史复盘</h3>
                  {history.length === 0 ? (
                    <p className="text-[11px] text-muted">暂无历史草稿。</p>
                  ) : (
                    <div className="grid gap-1">
                      {history.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          className={`flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-left ${
                            item.id === draft.id
                              ? 'border-brand/40 bg-brand-soft/40'
                              : 'border-line bg-panel-soft/30 hover:bg-panel-soft'
                          }`}
                          disabled={busy}
                          onClick={() => void loadHistory(item)}
                        >
                          <span className={`chip ${DRAFT_STATUS_META[item.status].className}`}>
                            {DRAFT_STATUS_META[item.status].label}
                          </span>
                          <span className="min-w-0 flex-1 truncate text-[11px] text-ink">
                            {formatDay(item.updatedAt)}
                          </span>
                          <span className="text-[10px] text-muted">
                            事实 {item.factCount} · 缺口 {item.gapCount}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </section>

                <section>
                  <h3 className="mb-1.5 text-[12px] font-medium text-ink">
                    已沉淀知识条目（{entries.length}）
                  </h3>
                  {entries.length === 0 ? (
                    <p className="text-[11px] text-muted">审核通过后会在这里生成版本化知识条目。</p>
                  ) : (
                    <div className="grid gap-1">
                      {entries.map((entry) => (
                        <div key={entry.id} className="rounded-xl border border-line bg-panel-soft/30 px-2.5 py-2">
                          <div className="flex items-center gap-2">
                            <span className="chip bg-brand-soft text-brand-text">v{entry.version}</span>
                            <span
                              className={`text-[11px] ${
                                entry.status === 'active' ? 'text-success' : 'text-muted'
                              }`}
                            >
                              {entry.status === 'active' ? '生效中' : '已被新版本替代'}
                            </span>
                            <span className="ml-auto text-[10px] text-muted">
                              {entry.reviewer} · {formatDay(entry.createdAt)}
                            </span>
                          </div>
                          <div className="mt-1 flex flex-wrap gap-1">
                            {entry.applicableConditions.map((condition) => (
                              <span
                                key={condition}
                                className="rounded border border-line bg-panel px-1.5 py-0.5 text-[10px] text-muted"
                              >
                                {condition}
                              </span>
                            ))}
                          </div>
                          <p className="mt-1 text-[11px] text-muted">
                            事实 {entry.facts.length} 条 · 后续项 {entry.followUps.length} 条
                          </p>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </div>
            </>
          )}
        </div>
      </div>
    </div>,
    document.body
  )
}
