import { FileText, Search, Star, Trash2, X } from 'lucide-react'
import { useState } from 'react'
import {
  addFavorite,
  FAVORITES_STORAGE_KEY,
  filterSnippets,
  parseFavorites,
  removeFavorite,
  templatesFor,
  type SqlFavorite
} from '../../lib/sql-snippets'
import type { SqlFormatDialect } from '../../lib/sql-format'

interface SqlSnippetPanelProps {
  dialect: SqlFormatDialect
  currentSql: string
  onApply: (sql: string) => void
  onClose: () => void
}

function readFavorites(): SqlFavorite[] {
  if (typeof localStorage === 'undefined') return []
  try {
    return parseFavorites(localStorage.getItem(FAVORITES_STORAGE_KEY))
  } catch {
    return []
  }
}

function writeFavorites(items: SqlFavorite[]): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(FAVORITES_STORAGE_KEY, JSON.stringify(items))
  } catch {
    // 容量不足或隐私模式失败时仅保留当前会话
  }
}

export function SqlSnippetPanel({
  dialect,
  currentSql,
  onApply,
  onClose
}: SqlSnippetPanelProps) {
  const [mode, setMode] = useState<'favorites' | 'templates'>('favorites')
  const [favorites, setFavorites] = useState<SqlFavorite[]>(readFavorites)
  const [name, setName] = useState('')
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState<string | null>(null)

  const visibleFavorites = filterSnippets(favorites, query)
  const templates = filterSnippets(templatesFor(dialect), query)

  function saveCurrent(): void {
    if (!name.trim() || !currentSql.trim()) {
      setStatus('请输入名称，且当前 SQL 不能为空')
      return
    }
    const next = addFavorite(favorites, {
      name,
      sql: currentSql,
      dialect
    })
    setFavorites(next)
    writeFavorites(next)
    setName('')
    setStatus('已收藏当前 SQL')
  }

  function remove(id: string): void {
    const next = removeFavorite(favorites, id)
    setFavorites(next)
    writeFavorites(next)
    setStatus('已删除收藏')
  }

  return (
    <div className="absolute right-3 top-[46px] z-30 flex w-[440px] flex-col overflow-hidden rounded-2xl border border-line bg-panel shadow-[var(--app-shadow-pop)]">
      <div className="flex h-10 shrink-0 items-center justify-between border-b border-line px-3">
        <span className="flex items-center gap-1.5 text-[12px] font-medium text-ink">
          <Star size={12} className="text-muted" />
          SQL 收藏与模板
        </span>
        <button
          type="button"
          onClick={onClose}
          title="关闭"
          aria-label="关闭收藏面板"
          className="grid h-6 w-6 place-items-center rounded text-muted transition-colors hover:bg-panel-soft hover:text-ink"
        >
          <X size={12} />
        </button>
      </div>

      <div className="flex shrink-0 gap-1 border-b border-line px-2 py-1.5">
        <button
          type="button"
          onClick={() => setMode('favorites')}
          className={`btn btn-ghost h-6 px-2 text-[12px] ${mode === 'favorites' ? 'bg-panel-soft text-ink' : ''}`}
        >
          <Star size={10} />
          收藏
        </button>
        <button
          type="button"
          onClick={() => setMode('templates')}
          className={`btn btn-ghost h-6 px-2 text-[12px] ${mode === 'templates' ? 'bg-panel-soft text-ink' : ''}`}
        >
          <FileText size={10} />
          模板
        </button>
      </div>

      {mode === 'favorites' && (
        <div className="shrink-0 border-b border-line p-2">
          <div className="flex items-center gap-1.5">
            <input
              value={name}
              onChange={(event) => {
                setName(event.target.value)
                setStatus(null)
              }}
              placeholder="收藏名称"
              spellCheck={false}
              className="field h-7 min-w-0 flex-1 text-[12px]"
            />
            <button
              type="button"
              onClick={saveCurrent}
              disabled={!currentSql.trim()}
              className="btn btn-primary h-7 shrink-0 px-2 text-[12px]"
            >
              收藏当前 SQL
            </button>
          </div>
          {status && <p className="mt-1 text-[12px] text-muted">{status}</p>}
        </div>
      )}

      <div className="shrink-0 border-b border-line p-2">
        <div className="relative">
          <Search
            size={11}
            className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-muted"
          />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={mode === 'favorites' ? '搜索收藏' : '搜索模板'}
            spellCheck={false}
            className="field h-7 pl-7 text-[12px]"
          />
        </div>
      </div>

      <div className="max-h-80 overflow-y-auto p-1">
        {mode === 'favorites' &&
          (visibleFavorites.length === 0 ? (
            <p className="px-2 py-6 text-center text-[12px] text-muted">
              {favorites.length === 0 ? '还没有收藏，输入名称保存当前 SQL' : '没有匹配的收藏'}
            </p>
          ) : (
            visibleFavorites.map((item) => (
              <div
                key={item.id}
                className="group flex items-start gap-1 rounded-lg px-1.5 py-1.5 transition-colors hover:bg-panel-soft"
              >
                <button
                  type="button"
                  onClick={() => onApply(item.sql)}
                  className="min-w-0 flex-1 text-left"
                  title="应用到当前编辑器"
                >
                  <span className="flex items-center gap-1.5">
                    <span className="truncate text-[12px] text-ink">{item.name}</span>
                    <span className="shrink-0 rounded bg-panel-soft px-1 text-[12px] uppercase tracking-wide text-muted">
                      {item.dialect === 'postgres'
                        ? 'PG'
                        : item.dialect === 'sqlite'
                          ? 'SQLITE'
                          : 'MYSQL'}
                    </span>
                  </span>
                  <span className="mt-0.5 block truncate font-mono text-[12px] text-muted">
                    {item.sql.replace(/\s+/g, ' ').slice(0, 100)}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => remove(item.id)}
                  title="删除收藏"
                  aria-label={`删除收藏 ${item.name}`}
                  className="mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded text-muted opacity-0 transition-opacity hover:bg-panel hover:text-danger group-hover:opacity-100"
                >
                  <Trash2 size={11} />
                </button>
              </div>
            ))
          ))}

        {mode === 'templates' &&
          (templates.length === 0 ? (
            <p className="px-2 py-6 text-center text-[12px] text-muted">没有匹配的模板</p>
          ) : (
            templates.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => onApply(item.sql)}
                className="block w-full rounded-lg px-1.5 py-1.5 text-left transition-colors hover:bg-panel-soft"
                title="应用到当前编辑器"
              >
                <span className="block truncate text-[12px] text-ink">{item.name}</span>
                <span className="mt-0.5 block truncate text-[12px] text-muted">
                  {item.description}
                </span>
              </button>
            ))
          ))}
      </div>

      <p className="shrink-0 border-t border-line px-3 py-1.5 text-[12px] text-muted">
        点击条目应用到当前编辑器
      </p>
    </div>
  )
}
