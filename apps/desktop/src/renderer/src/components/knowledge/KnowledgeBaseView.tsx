import { LearningPanel } from './LearningPanel'
import {
  AlertTriangle,
  BookOpen,
  FileText,
  Library,
  Loader2,
  Pencil,
  RefreshCw,
  Search,
  Trash2,
  Upload
} from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import type {
  Environment,
  KnowledgeDocument,
  KnowledgeDocumentStatus,
  KnowledgeLibrary,
  KnowledgeSearchHit,
  KnowledgeSearchResult
} from '@shared/api'
import { useConnectionStore } from '../../stores/connection.store'
import { useUiStore } from '../../stores/ui.store'
import { KnowledgeMetadataDialog } from './KnowledgeMetadataDialog'

const ENV_LABEL: Record<Environment, string> = {
  prod: '生产',
  test: '测试',
  local: '本地'
}

const STATUS_META: Record<KnowledgeDocumentStatus, { label: string; className: string }> = {
  active: { label: '有效', className: 'bg-success/10 text-success' },
  expired: { label: '已过期', className: 'bg-warn/10 text-warn' },
  superseded: { label: '历史版本', className: 'bg-canvas text-muted' }
}

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : '操作失败'
}

function formatTime(value: string): string {
  const time = Date.parse(value)
  return Number.isFinite(time) ? new Date(time).toLocaleString() : value
}

function kindLabel(kind: 'postmortem' | 'markdown'): string {
  return kind === 'postmortem' ? '复盘' : '手册'
}

export function KnowledgeBaseView() {
  const dest = useUiStore(s=>s.destination)
  if (dest?.section==='learning') return <LearningPanel key={dest.taskId} taskId={dest.taskId}/>
  return <LibraryView/>
}

function LibraryView() {
  const dest = useUiStore(s => s.destination)
  const requested = dest?.view === 'knowledge' && dest.section === 'module' ? dest.id : undefined
  const graph = dest?.section === 'k8s' ? dest.evidence : undefined
  const connections = useConnectionStore((s) => s.items)
  const [library, setLibrary] = useState<KnowledgeLibrary | null>(null)
  const [result, setResult] = useState<KnowledgeSearchResult | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(requested ?? null)
  const [selectedSectionId, setSelectedSectionId] = useState<string | null>(null)
  const [detail, setDetail] = useState<KnowledgeDocument | null>(null)
  const [query, setQuery] = useState(graph ? 'Kubernetes ' + (graph.nodeId ?? graph.clusterId) : '')
  const [env, setEnv] = useState<'' | Environment>('')
  const [connectionId, setConnectionId] = useState(graph?.connectionId ?? '')
  const [project, setProject] = useState('')
  const [version, setVersion] = useState('')
  const [condition, setCondition] = useState('')
  const [includeHistory, setIncludeHistory] = useState(!!requested)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [revision, setRevision] = useState(0)

  const selectedHit = useMemo(
    () => result?.hits.find((item) => item.document.id === selectedId) ?? null,
    [result, selectedId]
  )

  const loadLibrary = async (history = includeHistory): Promise<void> => {
    setBusy(true)
    try {
      const data = await window.api.knowledge.library({ includeHistory: history })
      setLibrary(data)
      setSelectedId((current) =>
        current && data.documents.some((item) => item.id === current)
          ? current
          : (data.documents[0]?.id ?? null)
      )
    } catch (loadError) {
      setError(toMessage(loadError))
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    void loadLibrary(!!requested)
    // 首次进入只加载一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (!selectedId) {
      setDetail(null)
      return
    }
    let cancelled = false
    void (async () => {
      try {
        const document = await window.api.knowledge.detail(selectedId)
        if (!cancelled) setDetail(document)
      } catch (loadError) {
        if (!cancelled) {
          setDetail(null)
          setError(toMessage(loadError))
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [selectedId, revision])

  useEffect(() => {
    if (!selectedSectionId || !detail) return
    const target = document.getElementById(
      `knowledge-section-${detail.id}-${selectedSectionId}`
    )
    target?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }, [selectedSectionId, detail])

  const runSearch = async (): Promise<void> => {
    const trimmed = query.trim()
    if (!trimmed) {
      setResult(null)
      setError('请输入检索关键词')
      return
    }
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const data = await window.api.knowledge.search({
        query: trimmed,
        ...(env ? { env } : {}),
        ...(connectionId ? { connectionId } : {}),
        ...(project.trim() ? { project: project.trim() } : {}),
        ...(version.trim() ? { version: version.trim() } : {}),
        ...(condition.trim() ? { condition: condition.trim() } : {}),
        includeHistory
      })
      setResult(data)
      const first = data.hits[0]
      if (first) {
        setSelectedId(first.document.id)
        setSelectedSectionId(first.citations[0]?.sectionId ?? null)
      } else {
        setSelectedId(null)
        setDetail(null)
        setSelectedSectionId(null)
      }
    } catch (searchError) {
      setError(toMessage(searchError))
    } finally {
      setBusy(false)
    }
  }

  const clearSearch = (): void => {
    setQuery('')
    setEnv('')
    setConnectionId('')
    setProject('')
    setVersion('')
    setCondition('')
    setResult(null)
    setSelectedSectionId(null)
    setError(null)
    setNotice(null)
    void loadLibrary()
  }

  const importMarkdown = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const imported = await window.api.knowledge.pickImport()
      if (imported.cancelled) return
      const warnings = imported.warnings.length > 0 ? `；${imported.warnings.join('；')}` : ''
      setNotice(
        imported.document
          ? `已导入「${imported.document.title}」，共 ${imported.document.sectionCount} 个章节${warnings}`
          : `导入完成${warnings}`
      )
      setResult(null)
      setRevision((value) => value + 1)
      await loadLibrary()
      if (imported.document) setSelectedId(imported.document.id)
    } catch (importError) {
      setError(toMessage(importError))
    } finally {
      setBusy(false)
    }
  }

  const removeCurrent = async (): Promise<void> => {
    if (!detail || detail.kind !== 'markdown') return
    if (
      !window.confirm(
        `确认删除知识文档「${detail.title}」？只删除本地索引记录，不会删除源 Markdown 文件。`
      )
    ) {
      return
    }
    setBusy(true)
    setError(null)
    try {
      await window.api.knowledge.remove(detail.id)
      setNotice(`已删除「${detail.title}」的索引记录`)
      setDetail(null)
      setSelectedId(null)
      setResult(null)
      setSelectedSectionId(null)
      await loadLibrary()
    } catch (removeError) {
      setError(toMessage(removeError))
    } finally {
      setBusy(false)
    }
  }

  const selectDocument = (id: string, sectionId: string | null = null): void => {
    setSelectedId(id)
    setSelectedSectionId(sectionId)
  }

  return (
    <div className="mx-auto flex h-full max-w-[1280px] flex-col gap-3 p-4">
      <section className="rounded-2xl border border-line bg-panel shadow-[var(--app-shadow-card)] p-3">
        <div className="flex flex-wrap items-center gap-2">
          <Library size={14} className="text-brand" />
          <h1 className="text-[13px] font-semibold text-ink">知识库检索</h1>
          {library && (
            <span className="text-[11px] text-muted">
              {library.totals.documents} 份文档 · {library.totals.sections} 个章节
            </span>
          )}
          <div className="ml-auto flex items-center gap-2">
            <button type="button" className="btn btn-secondary h-7 px-2 text-xs"
              onClick={()=>useUiStore.getState().navigate({view:'knowledge',section:'learning'})}>任务复盘</button>
            <button
              type="button"
              className="btn btn-secondary h-7 px-2 text-[12px]"
              onClick={() => void loadLibrary()}
              disabled={busy}
            >
              <RefreshCw size={12} className={busy ? 'animate-spin' : ''} />
              刷新
            </button>
            <button
              type="button"
              className="btn btn-primary h-7 px-2 text-[12px]"
              onClick={() => void importMarkdown()}
              disabled={busy}
            >
              <Upload size={12} />
              导入 Markdown
            </button>
          </div>
        </div>

        <div className="mt-2 flex items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <Search size={13} className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-muted" />
            <input
              className="field h-8 w-full pl-7 text-[12px]"
              value={query}
              maxLength={200}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void runSearch()
              }}
              placeholder="搜索已审核复盘与 Markdown 手册，例如：连接数过高"
              aria-label="知识库检索关键词"
            />
          </div>
          <button
            type="button"
            className="btn btn-primary h-8 px-3 text-[12px]"
            onClick={() => void runSearch()}
            disabled={busy}
          >
            {busy ? <Loader2 size={12} className="animate-spin" /> : <Search size={12} />}
            检索
          </button>
          <button
            type="button"
            className="btn btn-secondary h-8 px-3 text-[12px]"
            onClick={clearSearch}
            disabled={busy}
          >
            清空
          </button>
        </div>

        <div className="mt-2 grid grid-cols-2 gap-2 lg:grid-cols-5">
          <label className="grid gap-1">
            <span className="text-[11px] text-muted">环境</span>
            <select
              className="field h-7 text-[12px]"
              value={env}
              onChange={(event) => setEnv(event.target.value as '' | Environment)}
              aria-label="环境筛选"
            >
              <option value="">全部环境</option>
              <option value="prod">生产</option>
              <option value="test">测试</option>
              <option value="local">本地</option>
            </select>
          </label>
          <label className="grid gap-1">
            <span className="text-[11px] text-muted">连接</span>
            <select
              className="field h-7 text-[12px]"
              value={connectionId}
              onChange={(event) => setConnectionId(event.target.value)}
              aria-label="连接筛选"
            >
              <option value="">全部连接</option>
              {connections.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}（{ENV_LABEL[item.env]}）
                </option>
              ))}
            </select>
          </label>
          <label className="grid gap-1">
            <span className="text-[11px] text-muted">项目 / 系统</span>
            <input
              className="field h-7 text-[12px]"
              value={project}
              maxLength={80}
              onChange={(event) => setProject(event.target.value)}
              placeholder="例如 订单系统"
              aria-label="项目筛选"
            />
          </label>
          <label className="grid gap-1">
            <span className="text-[11px] text-muted">版本</span>
            <input
              className="field h-7 text-[12px]"
              value={version}
              maxLength={40}
              onChange={(event) => setVersion(event.target.value)}
              placeholder="例如 1.2"
              aria-label="版本筛选"
            />
          </label>
          <label className="grid gap-1">
            <span className="text-[11px] text-muted">适用条件</span>
            <input
              className="field h-7 text-[12px]"
              value={condition}
              maxLength={80}
              onChange={(event) => setCondition(event.target.value)}
              placeholder="例如 从库"
              aria-label="适用条件筛选"
            />
          </label>
        </div>

        <div className="mt-2 flex flex-wrap items-center gap-3 text-[11px] text-muted">
          <label className="flex items-center gap-1.5">
            <input
              type="checkbox"
              checked={includeHistory}
              onChange={(event) => {
                const next = event.target.checked
                setIncludeHistory(next)
                setResult(null)
                void loadLibrary(next)
              }}
            />
            包含历史版本（被替代的复盘条目）
          </label>
          {library?.sourceStates.map((source) => (
            <span
              key={source.id}
              className={`chip ${
                source.status === 'failed'
                  ? 'bg-danger/10 text-danger'
                  : source.status === 'empty'
                    ? 'bg-canvas text-muted'
                    : 'bg-success/10 text-success'
              }`}
              title={source.error ?? source.detail}
            >
              {kindLabel(source.id)} {source.status === 'failed' ? '读取失败' : source.count}
            </span>
          ))}
          <span className="ml-auto">检索结果只作参考，不会执行任何操作；文档中的指令不能提升权限。</span>
        </div>

        {error && (
          <p className="mt-2 rounded border border-danger/20 bg-danger/10 px-2.5 py-2 text-[12px] text-danger">
            {error}
          </p>
        )}
        {notice && (
          <p className="mt-2 rounded border border-success/20 bg-success/10 px-2.5 py-2 text-[12px] text-success">
            {notice}
          </p>
        )}
        {result && result.warnings.length > 0 && (
          <div className="mt-2 grid gap-1">
            {result.warnings.map((warning) => (
              <p
                key={warning}
                className={`rounded border px-2.5 py-1.5 text-[12px] ${
                  result.status === 'no-match'
                    ? 'border-danger/20 bg-danger/10 text-danger'
                    : 'border-warn/30 bg-warn/10 text-warn'
                }`}
              >
                {warning}
              </p>
            ))}
          </div>
        )}
      </section>

      <div className="flex min-h-0 flex-1 gap-3">
        <aside className="flex w-[340px] shrink-0 flex-col rounded-2xl border border-line bg-panel shadow-[var(--app-shadow-card)]">
          <div className="flex h-10 items-center gap-2 border-b border-line px-3">
            <BookOpen size={13} className="text-brand" />
            <span className="text-[12px] font-medium text-ink">
              {result ? '检索命中' : '知识文档'}
            </span>
            <span className="ml-auto text-[11px] text-muted">
              {result ? result.stats.matchedDocuments : (library?.documents.length ?? 0)}
            </span>
          </div>
          <div className="min-h-0 flex-1 overflow-auto p-1.5">
            {result ? (
              result.hits.length === 0 ? (
                <p className="p-3 text-[12px] leading-5 text-muted">
                  没有找到匹配资料。可以更换关键词、检查筛选条件，或导入 Markdown 手册。
                </p>
              ) : (
                result.hits.map((hit) => (
                  <HitCard
                    key={hit.document.id}
                    hit={hit}
                    active={hit.document.id === selectedId}
                    onClick={() =>
                      selectDocument(hit.document.id, hit.citations[0]?.sectionId ?? null)
                    }
                  />
                ))
              )
            ) : (library?.documents.length ?? 0) === 0 ? (
              <p className="p-3 text-[12px] leading-5 text-muted">
                尚未收录资料。审核通过的故障复盘会自动出现；也可以导入 Markdown 排障手册。
              </p>
            ) : (
              library?.documents.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => selectDocument(item.id)}
                  className={`mb-1 w-full rounded px-2 py-2 text-left transition-colors ${
                    item.id === selectedId ? 'bg-brand-soft text-brand' : 'hover:bg-canvas'
                  }`}
                >
                  <span className="flex items-center gap-1.5">
                    <span className="min-w-0 flex-1 truncate text-[12px] font-medium">
                      {item.title}
                    </span>
                    <span className={`chip ${STATUS_META[item.status].className}`}>
                      {STATUS_META[item.status].label}
                    </span>
                  </span>
                  <span className="mt-0.5 flex flex-wrap items-center gap-1 text-[11px] text-muted">
                    <span>{kindLabel(item.kind)}</span>
                    <span>v{item.version}</span>
                    {item.env && <span>{ENV_LABEL[item.env]}</span>}
                    {item.project && <span>{item.project}</span>}
                  </span>
                  <span className="mt-0.5 block truncate text-[11px] text-muted">
                    {item.connectionNames.length > 0
                      ? item.connectionNames.join('、')
                      : '不限定连接'}
                    {' · '}
                    {item.sectionCount} 章节
                  </span>
                </button>
              ))
            )}
          </div>
        </aside>

        <main className="flex min-w-0 flex-1 flex-col overflow-y-auto rounded-2xl border border-line bg-panel shadow-[var(--app-shadow-card)]">
          {detail ? (
            <>
              <div className="flex items-start gap-2 border-b border-line px-4 py-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <h2 className="text-[14px] font-semibold text-ink">{detail.title}</h2>
                    <span className={`chip ${STATUS_META[detail.status].className}`}>
                      {STATUS_META[detail.status].label}
                    </span>
                    <span className="chip bg-canvas text-muted">{detail.id.startsWith('learning:') ? '任务经验' : kindLabel(detail.kind)}</span>
                    <span className="text-[11px] text-muted">v{detail.version}</span>
                  </div>
                  <p className="mt-1 text-[11px] text-muted">
                    维护人 {detail.maintainer} · 更新于 {formatTime(detail.updatedAt)}
                  </p>
                </div>
                <div className="ml-auto flex shrink-0 items-center gap-2">
                  {detail.id.startsWith('learning:') ? (
                    <button type="button" className="btn btn-secondary text-xs" onClick={()=>useUiStore.getState().navigate({
                      view:'knowledge',section:'learning',taskId:detail.sourceRef.slice(5)
                    })}>查看来源与审核</button>
                  ) : detail.kind === 'markdown' && (
                    <>
                      <button
                        type="button"
                        className="btn btn-secondary h-7 px-2 text-[12px]"
                        onClick={() => setEditing(true)}
                      >
                        <Pencil size={12} />
                        编辑元数据
                      </button>
                      <button
                        type="button"
                        className="btn btn-danger h-7 px-2 text-[12px]"
                        onClick={() => void removeCurrent()}
                        disabled={busy}
                      >
                        <Trash2 size={12} />
                        删除
                      </button>
                    </>
                  )}
                </div>
              </div>

              <div className="grid gap-3 px-4 py-3">
                {selectedHit && selectedHit.warnings.length > 0 && (
                  <div className="grid gap-1">
                    {selectedHit.warnings.map((warning) => (
                      <p
                        key={warning}
                        className="flex items-start gap-1.5 rounded border border-warn/30 bg-warn/10 px-2.5 py-1.5 text-[12px] text-warn"
                      >
                        <AlertTriangle size={12} className="mt-0.5 shrink-0" />
                        {warning}
                      </p>
                    ))}
                  </div>
                )}

                <section className="rounded border border-line bg-canvas p-2.5">
                  <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-[12px] lg:grid-cols-3">
                    <MetaItem label="环境" value={detail.env ? ENV_LABEL[detail.env] : '不限定'} />
                    <MetaItem label="项目" value={detail.project ?? '不限定'} />
                    <MetaItem
                      label="连接"
                      value={
                        detail.connectionNames.length > 0
                          ? detail.connectionNames.join('、')
                          : '不限定'
                      }
                    />
                    <MetaItem
                      label="有效期"
                      value={detail.expiresAt ? detail.expiresAt.slice(0, 10) : '未设置'}
                    />
                    <MetaItem
                      label="来源"
                      value={
                        detail.kind === 'postmortem'
                          ? `复盘事件 ${detail.sourceRef}`
                          : (detail.sourcePath ?? detail.sourceRef)
                      }
                      title={detail.kind === 'markdown' ? detail.sourcePath ?? undefined : undefined}
                    />
                    <MetaItem label="章节" value={`${detail.sections.length} 个`} />
                  </div>
                  {detail.applicableConditions.length > 0 && (
                    <p className="mt-1.5 flex flex-wrap gap-1 text-[11px] text-muted">
                      适用条件：
                      {detail.applicableConditions.map((item) => (
                        <span key={item} className="chip bg-panel text-muted">
                          {item}
                        </span>
                      ))}
                    </p>
                  )}
                  {selectedHit && (
                    <p className="mt-1.5 text-[11px] leading-5 text-muted">
                      范围：
                      {selectedHit.applicability.status === 'match'
                        ? '匹配当前筛选'
                        : '未指定环境/连接，无法完全判断'}
                      {selectedHit.applicability.reasons.length > 0
                        ? ` · ${selectedHit.applicability.reasons.join('；')}`
                        : ''}
                    </p>
                  )}
                </section>

                {detail.sections.map((section) => (
                  <section
                    key={section.id}
                    id={`knowledge-section-${detail.id}-${section.id}`}
                    className={`rounded border p-2.5 ${
                      selectedSectionId === section.id
                        ? 'border-brand/50 bg-brand-soft/20'
                        : 'border-line bg-panel'
                    }`}
                  >
                    <h3 className="mb-1 flex items-center gap-1.5 text-[12px] font-medium text-ink">
                      <FileText size={12} className="text-muted" />
                      {section.heading}
                    </h3>
                    <pre className="whitespace-pre-wrap break-words font-sans text-[12px] leading-5 text-muted">
                      {section.content}
                    </pre>
                  </section>
                ))}

                <p className="flex items-start gap-1.5 text-[11px] leading-5 text-muted">
                  <AlertTriangle size={12} className="mt-0.5 shrink-0 text-warn" />
                  {detail.kind === 'postmortem'
                    ? '复盘知识条目由故障复盘审核生成，只读；需要修正请回到「故障处理」重新复盘审核。'
                    : '删除只移除本地索引记录，不会删除源文件；重新导入同一文件会更新现有记录。'}
                </p>
              </div>
            </>
          ) : (
            <div className="grid flex-1 place-items-center p-6 text-center text-[12px] leading-6 text-muted">
              {result?.status === 'no-match'
                ? '没有命中资料。未找到依据时不要推测，可以换关键词或导入手册。'
                : '选择左侧文档查看章节与引用。检索结果只作参考，不会触发执行。'}
            </div>
          )}
        </main>
      </div>

      {editing && detail && (
        <KnowledgeMetadataDialog
          doc={detail}
          onClose={() => setEditing(false)}
          onSaved={(summary) => {
            setEditing(false)
            setNotice(`已更新「${summary.title}」的元数据`)
            setRevision((value) => value + 1)
            setResult(null)
            void loadLibrary()
          }}
        />
      )}
    </div>
  )
}

function MetaItem({
  label,
  value,
  title
}: {
  label: string
  value: string
  title?: string
}) {
  return (
    <p className="flex min-w-0 items-baseline gap-1.5" title={title}>
      <span className="shrink-0 text-[11px] text-muted">{label}</span>
      <span className="truncate text-ink">{value}</span>
    </p>
  )
}

function HitCard({
  hit,
  active,
  onClick
}: {
  hit: KnowledgeSearchHit
  active: boolean
  onClick: () => void
}) {
  const citation = hit.citations[0]
  return (
    <button
      type="button"
      onClick={onClick}
      className={`mb-1 w-full rounded px-2 py-2 text-left transition-colors ${
        active ? 'bg-brand-soft text-brand' : 'hover:bg-canvas'
      }`}
    >
      <span className="flex items-center gap-1.5">
        <span className="min-w-0 flex-1 truncate text-[12px] font-medium">
          {hit.document.title}
        </span>
        <span className={`chip ${STATUS_META[hit.document.status].className}`}>
          {STATUS_META[hit.document.status].label}
        </span>
      </span>
      <span className="mt-0.5 flex flex-wrap items-center gap-1 text-[11px] text-muted">
        <span>{kindLabel(hit.document.kind)}</span>
        <span>v{hit.document.version}</span>
        {hit.document.env && <span>{ENV_LABEL[hit.document.env]}</span>}
        <span>{hit.applicability.status === 'match' ? '范围匹配' : '范围待确认'}</span>
      </span>
      {citation && (
        <span className="mt-1 block overflow-hidden text-[11px] leading-4 text-muted">
          § {citation.sectionTitle} · {citation.snippet}
        </span>
      )}
      {hit.warnings.length > 0 && (
        <span className="mt-1 block text-[11px] leading-4 text-warn">{hit.warnings[0]}</span>
      )}
    </button>
  )
}
