import { Loader2, X } from 'lucide-react'
import { useState } from 'react'
import type {
  Environment,
  KnowledgeDocument,
  KnowledgeDocumentSummary
} from '@shared/api'

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : '保存失败'
}

export function KnowledgeMetadataDialog({
  doc,
  onClose,
  onSaved
}: {
  doc: KnowledgeDocument
  onClose: () => void
  onSaved: (summary: KnowledgeDocumentSummary) => void
}) {
  const [title, setTitle] = useState(doc.title)
  const [version, setVersion] = useState(doc.version)
  const [env, setEnv] = useState<'' | Environment>(doc.env ?? '')
  const [project, setProject] = useState(doc.project ?? '')
  const [connections, setConnections] = useState(doc.connectionNames.join('，'))
  const [conditions, setConditions] = useState(doc.applicableConditions.join('\n'))
  const [maintainer, setMaintainer] = useState(doc.maintainer)
  const [status, setStatus] = useState<'active' | 'expired'>(
    doc.status === 'expired' ? 'expired' : 'active'
  )
  const [expiresAt, setExpiresAt] = useState(doc.expiresAt?.slice(0, 10) ?? '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const save = async (): Promise<void> => {
    setSaving(true)
    setError(null)
    try {
      const summary = await window.api.knowledge.update({
        id: doc.id,
        title,
        version,
        env: env === '' ? null : env,
        project,
        connectionNames: connections
          .split(/[,，、;；\n]/)
          .map((item) => item.trim())
          .filter(Boolean),
        applicableConditions: conditions
          .split('\n')
          .map((item) => item.trim())
          .filter(Boolean),
        maintainer,
        status,
        expiresAt: expiresAt || null
      })
      onSaved(summary)
    } catch (saveError) {
      setError(toMessage(saveError))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="dialog-backdrop" onMouseDown={() => !saving && onClose()}>
      <div
        className="dialog-panel w-[680px] max-w-full"
        role="dialog"
        aria-modal="true"
        aria-labelledby="knowledge-metadata-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b border-line px-4 py-3">
          <h2 id="knowledge-metadata-title" className="text-[14px] font-semibold text-ink">
            编辑 Markdown 手册元数据
          </h2>
          <button
            type="button"
            className="icon-btn ml-auto h-7 w-7"
            aria-label="关闭"
            onClick={onClose}
            disabled={saving}
          >
            <X size={14} />
          </button>
        </div>

        <div className="grid gap-3 px-4 py-4">
          <p className="rounded border border-line bg-panel-soft/40 px-2.5 py-2 text-[11px] leading-5 text-muted">
            只修改索引元数据，不改写 Markdown 正文。正文以源文件为准，重新导入同一文件会同步更新。
          </p>

          <div className="grid grid-cols-2 gap-3">
            <label className="grid gap-1">
              <span className="text-[11px] text-muted">标题</span>
              <input
                className="field h-7 text-[12px]"
                value={title}
                maxLength={120}
                onChange={(event) => setTitle(event.target.value)}
              />
            </label>
            <label className="grid gap-1">
              <span className="text-[11px] text-muted">版本</span>
              <input
                className="field h-7 text-[12px]"
                value={version}
                maxLength={40}
                onChange={(event) => setVersion(event.target.value)}
              />
            </label>
            <label className="grid gap-1">
              <span className="text-[11px] text-muted">环境</span>
              <select
                className="field h-7 text-[12px]"
                value={env}
                onChange={(event) => setEnv(event.target.value as '' | Environment)}
              >
                <option value="">不限定</option>
                <option value="prod">生产</option>
                <option value="test">测试</option>
                <option value="local">本地</option>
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
              />
            </label>
          </div>

          <label className="grid gap-1">
            <span className="text-[11px] text-muted">适用连接（逗号分隔，留空表示不限定）</span>
            <input
              className="field h-7 text-[12px]"
              value={connections}
              onChange={(event) => setConnections(event.target.value)}
              placeholder="例如 生产数据库，生产从库"
            />
          </label>

          <label className="grid gap-1">
            <span className="text-[11px] text-muted">适用条件（每行一条，最多 10 条）</span>
            <textarea
              className="field min-h-[72px] resize-y text-[12px]"
              value={conditions}
              onChange={(event) => setConditions(event.target.value)}
              placeholder={'例如 MySQL 8.0\n仅适用于从库'}
            />
          </label>

          <div className="grid grid-cols-3 gap-3">
            <label className="grid gap-1">
              <span className="text-[11px] text-muted">维护人</span>
              <input
                className="field h-7 text-[12px]"
                value={maintainer}
                maxLength={40}
                onChange={(event) => setMaintainer(event.target.value)}
              />
            </label>
            <label className="grid gap-1">
              <span className="text-[11px] text-muted">状态</span>
              <select
                className="field h-7 text-[12px]"
                value={status}
                onChange={(event) => setStatus(event.target.value as 'active' | 'expired')}
              >
                <option value="active">有效</option>
                <option value="expired">已过期</option>
              </select>
            </label>
            <label className="grid gap-1">
              <span className="text-[11px] text-muted">有效期</span>
              <input
                className="field h-7 text-[12px]"
                type="date"
                value={expiresAt}
                onChange={(event) => setExpiresAt(event.target.value)}
              />
            </label>
          </div>

          {error && (
            <p className="rounded border border-danger/20 bg-danger/10 px-2.5 py-2 text-[12px] text-danger">
              {error}
            </p>
          )}
        </div>

        <div className="flex justify-end gap-2 border-t border-line px-4 py-3">
          <button type="button" className="btn btn-secondary h-7 text-[12px]" onClick={onClose} disabled={saving}>
            取消
          </button>
          <button
            type="button"
            className="btn btn-primary h-7 text-[12px]"
            onClick={() => void save()}
            disabled={saving || !title.trim() || !maintainer.trim()}
          >
            {saving ? <Loader2 size={12} className="animate-spin" /> : null}
            保存元数据
          </button>
        </div>
      </div>
    </div>
  )
}
