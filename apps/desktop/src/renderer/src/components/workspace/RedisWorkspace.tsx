import { createPortal } from 'react-dom'
import {
  KeyRound,
  Layers,
  Loader2,
  RefreshCw,
  Search,
  ShieldAlert,
  Terminal
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { RedisKeyDetail, RedisKeyInfo, RedisOverview } from '@shared/api'
import { useWorkspaceStore, type RedisTab } from '../../stores/workspace.store'

const MAX_KEYS = 500

const TYPE_CHIP: Record<string, string> = {
  string: 'chip-success',
  hash: 'chip-warn',
  list: 'chip-info',
  set: 'chip-brand',
  zset: 'chip-warn',
  stream: ''
}

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : '操作失败'
}

function formatTtl(ttl: number): string {
  if (ttl === -1) return '永久'
  if (ttl === -2) return '—'
  if (ttl < 60) return `${ttl}s`
  if (ttl < 3600) return `${Math.floor(ttl / 60)}m`
  if (ttl < 86400) return `${Math.floor(ttl / 3600)}h`
  return `${Math.floor(ttl / 86400)}d`
}

function TypeBadge({ type }: { type: string }) {
  return (
    <span className={`chip shrink-0 uppercase ${TYPE_CHIP[type] ?? ''}`}>{type}</span>
  )
}

interface RedisWorkspaceProps {
  tab: RedisTab
}

export function RedisWorkspace({ tab }: RedisWorkspaceProps) {
  const [overview, setOverview] = useState<RedisOverview | null>(null)
  const [db, setDb] = useState(tab.db)
  const [pattern, setPattern] = useState(tab.pattern)
  const [keys, setKeys] = useState<RedisKeyInfo[]>([])
  const [cursor, setCursor] = useState('0')
  const [done, setDone] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [selected, setSelected] = useState<string | null>(null)
  const [detail, setDetail] = useState<RedisKeyDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState<string | null>(null)

  const [consoleOpen, setConsoleOpen] = useState(false)
  const [cmd, setCmd] = useState('')
  const [cmdRows, setCmdRows] = useState<string[]>([])
  const [cmdError, setCmdError] = useState<string | null>(null)
  const [cmdRunning, setCmdRunning] = useState(false)
  const [cmdDuration, setCmdDuration] = useState<number | null>(null)
  const [pendingWrite, setPendingWrite] = useState<{ command: string; keys: string[] } | null>(null)
  const [confirmText, setConfirmText] = useState('')
  const [writeBusy, setWriteBusy] = useState(false)

  const scanSeq = useRef(0)
  const detailSeq = useRef(0)
  const updateRedisContext = useWorkspaceStore((s) => s.updateRedisContext)

  useEffect(() => {
    let alive = true
    window.api.redis
      .overview({ connectionId: tab.connectionId })
      .then((value) => {
        if (!alive) return
        setOverview(value)
      })
      .catch((err) => {
        if (alive) setError(toMessage(err))
      })
    return () => {
      alive = false
    }
  }, [tab.connectionId])

  async function loadPage(
    nextCursor: string,
    mode: 'replace' | 'append',
    target?: { db: number; pattern: string }
  ): Promise<void> {
    const seq = ++scanSeq.current
    const scanDb = target?.db ?? db
    const scanPattern = target?.pattern ?? pattern
    setLoading(true)
    setError(null)
    if (mode === 'replace') {
      setSelected(null)
      setDetail(null)
      setDetailError(null)
    }

    try {
      const result = await window.api.redis.scan({
        connectionId: tab.connectionId,
        db: scanDb,
        cursor: nextCursor,
        pattern: scanPattern.trim() || undefined
      })
      if (seq !== scanSeq.current) return

      setCursor(result.cursor)
      setDone(result.done)
      setKeys((prev) => {
        const base = mode === 'replace' ? [] : prev
        const seen = new Set(base.map((item) => item.key))
        const merged = [...base]
        for (const item of result.keys) {
          if (!seen.has(item.key) && merged.length < MAX_KEYS) merged.push(item)
        }
        return merged
      })
    } catch (err) {
      if (seq === scanSeq.current) setError(toMessage(err))
    } finally {
      if (seq === scanSeq.current) setLoading(false)
    }
  }

  // 挂载时扫描一次；库切换由 changeDb 显式触发，避免重复扫描
  useEffect(() => {
    void loadPage('0', 'replace')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 连接里保存的库索引可能超出服务端配置，回退到 0 并重新扫描
  useEffect(() => {
    if (!overview || db < overview.totalDatabases) return
    setDb(0)
    void loadPage('0', 'replace', { db: 0, pattern })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [overview])

  // AI 指定 db / pattern 时同步并重新扫描
  const scanNonceRef = useRef(tab.scanNonce)
  useEffect(() => {
    if (tab.scanNonce === scanNonceRef.current) return
    scanNonceRef.current = tab.scanNonce
    setDb(tab.db)
    setPattern(tab.pattern)
    void loadPage('0', 'replace', { db: tab.db, pattern: tab.pattern })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab.scanNonce])

  // 只同步 Copilot 需要的只读摘要；不包含键值内容与命令输出行
  const selectedType = detail?.type ?? null
  const selectedTtl = detail?.ttl ?? null
  const contextError = detailError ?? cmdError ?? error
  useEffect(() => {
    updateRedisContext(tab.id, {
      db,
      pattern,
      command: cmd,
      selectedKey: selected,
      selectedType,
      selectedTtl,
      error: contextError
    })
  }, [tab.id, db, pattern, cmd, selected, selectedType, selectedTtl, contextError, updateRedisContext])

  async function openKey(key: string): Promise<void> {
    const seq = ++detailSeq.current
    setSelected(key)
    setDetail(null)
    setDetailError(null)
    setDetailLoading(true)

    try {
      const value = await window.api.redis.inspect({ connectionId: tab.connectionId, db, key })
      if (seq === detailSeq.current) setDetail(value)
    } catch (err) {
      if (seq === detailSeq.current) setDetailError(toMessage(err))
    } finally {
      if (seq === detailSeq.current) setDetailLoading(false)
    }
  }

  function changeDb(next: number): void {
    if (next === db) return
    setKeys([])
    setCursor('0')
    setDone(false)
    setSelected(null)
    setDetail(null)
    setDetailError(null)
    setCmdRows([])
    setCmdError(null)
    setCmdDuration(null)
    setDb(next)
    void loadPage('0', 'replace', { db: next, pattern })
  }

  function scanFirstPage(): void {
    void loadPage('0', 'replace')
  }

  async function runCommand(): Promise<void> {
    if (!cmd.trim() || cmdRunning) return
    setCmdError(null)

    // 先让主进程分类：写命令只弹确认框，不直接执行
    try {
      const plan = await window.api.redis.analyze({ command: cmd })
      if (plan.mode === 'write') {
        setConfirmText('')
        setPendingWrite({ command: cmd, keys: plan.keys })
        return
      }
    } catch (err) {
      setCmdError(toMessage(err))
      return
    }

    await executeReadCommand()
  }

  async function executeReadCommand(): Promise<void> {
    if (!cmd.trim() || cmdRunning) return
    setCmdRunning(true)
    setCmdError(null)
    setCmdRows([])
    setCmdDuration(null)

    try {
      const result = await window.api.redis.command({ connectionId: tab.connectionId, db, command: cmd })
      setCmdRows(result.rows.length > 0 ? result.rows : ['(empty)'])
      setCmdDuration(result.durationMs)
    } catch (err) {
      setCmdError(toMessage(err))
    } finally {
      setCmdRunning(false)
    }
  }

  async function confirmRedisWrite(): Promise<void> {
    if (!pendingWrite || writeBusy) return
    setWriteBusy(true)
    setCmdError(null)

    try {
      const result = await window.api.redis.write({
        connectionId: tab.connectionId,
        db,
        command: pendingWrite.command,
        confirmText
      })
      setCmdRows(result.rows.length > 0 ? result.rows : ['(empty)'])
      setCmdDuration(result.durationMs)
      setPendingWrite(null)
      // 写后刷新当前库，保证键列表与详情与新状态一致
      void loadPage('0', 'replace')
    } catch (err) {
      setPendingWrite(null)
      setCmdError(toMessage(err))
    } finally {
      setWriteBusy(false)
    }
  }

  const confirmMatched = confirmText.trim() === tab.connectionName.trim()

  const totalDatabases = overview?.totalDatabases ?? 16
  const dbCount = new Map(overview?.databases.map((item) => [item.index, item.keys]) ?? [])
  const atLimit = keys.length >= MAX_KEYS

  return (
    <div className="relative flex h-full flex-col">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-line bg-panel px-3">
        <span className="conn-icon conn-icon-redis h-7 w-7">
          <Layers size={14} />
        </span>
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <span className="max-w-40 truncate text-[12px] font-medium text-ink">{tab.title}</span>
            <span className={`chip ${tab.readonly ? 'chip-success' : 'chip-warn'}`}>
              {tab.readonly ? '只读' : '可写'}
            </span>
          </div>
          <span className="block truncate text-[12px] text-muted">
            Redis{overview ? ` v${overview.version}` : ''} · {tab.connectionName}
          </span>
        </div>

        <select
          value={db}
          onChange={(e) => changeDb(Number(e.target.value))}
          className="field ml-1 h-7 w-[110px] shrink-0 text-[12px]"
          title="切换库"
        >
          {Array.from({ length: totalDatabases }, (_, index) => (
            <option key={index} value={index}>
              db{index}
              {dbCount.has(index) ? ` · ${dbCount.get(index)}` : ''}
            </option>
          ))}
        </select>

        <div className="relative w-52 shrink-0">
          <Search
            size={12}
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted"
          />
          <input
            value={pattern}
            onChange={(e) => setPattern(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') scanFirstPage()
            }}
            placeholder="键名匹配，如 user:*"
            className="field h-7 pl-7 font-mono text-[12px]"
          />
        </div>

        <button
          type="button"
          onClick={scanFirstPage}
          disabled={loading}
          className="btn btn-secondary h-7 shrink-0 px-2.5 text-[12px]"
        >
          {loading ? <Loader2 size={12} className="animate-spin" /> : null}
          扫描键
        </button>
        <button
          type="button"
          onClick={scanFirstPage}
          disabled={loading}
          title="重新扫描"
          className="icon-btn h-7 w-7"
        >
          <RefreshCw size={13} />
        </button>

        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => setConsoleOpen((open) => !open)}
            className={`btn h-7 px-2 text-[12px] ${
              consoleOpen
                ? 'border border-brand/30 bg-brand-soft text-brand'
                : 'btn-ghost'
            }`}
          >
            <Terminal size={12} />
            命令行
          </button>
        </div>
      </div>

      {error && (
        <p className="border-b border-danger/20 bg-danger/10 px-3 py-1.5 text-[12px] text-danger">{error}</p>
      )}

      <div className="flex min-h-0 flex-1 bg-panel">
        <div className="flex w-[280px] shrink-0 flex-col border-r border-line">
          <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
            {loading && keys.length === 0 && (
              <p className="px-3 py-4 text-[12px] text-muted">扫描中…</p>
            )}
            {!loading && keys.length === 0 && (
              <div className="px-3 py-10 text-center">
                <div className="mx-auto mb-3 grid h-9 w-9 place-items-center rounded-xl bg-panel-soft text-muted">
                  <KeyRound size={16} />
                </div>
                <p className="text-[12px] leading-5 text-muted">
                  没有匹配的键
                  <br />
                  调整键名匹配或切换数据库
                </p>
              </div>
            )}

            {keys.map((item) => {
              const active = selected === item.key
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => void openKey(item.key)}
                  className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors ${
                    active ? 'bg-brand-soft' : 'hover:bg-panel-soft'
                  }`}
                  title={item.key}
                >
                  <span
                    className={`min-w-0 flex-1 truncate font-mono text-[12px] ${
                      active ? 'text-brand' : 'text-muted'
                    }`}
                  >
                    {item.key}
                  </span>
                  <TypeBadge type={item.type} />
                  <span className="w-8 shrink-0 text-right text-[12px] text-muted">
                    {formatTtl(item.ttl)}
                  </span>
                </button>
              )
            })}
          </div>

          <div className="flex h-8 shrink-0 items-center justify-between border-t border-line px-2.5 text-[12px] text-muted">
            <span>
              {keys.length} 个键{loading ? ' · 加载中…' : ''}
            </span>
            {!done && !atLimit && (
              <button
                type="button"
                onClick={() => void loadPage(cursor, 'append')}
                disabled={loading}
                className="btn btn-ghost h-6 px-1.5 text-[12px] text-brand"
              >
                加载更多
              </button>
            )}
            {atLimit && <span className="text-warn">已到 {MAX_KEYS} 条上限</span>}
            {done && !atLimit && <span className="text-muted">已扫描完</span>}
          </div>
        </div>

        <div className="flex min-w-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 overflow-auto">
            {!selected && (
              <div className="flex h-full items-center justify-center">
                <div className="max-w-xs px-6 text-center">
                  <div className="mx-auto mb-3 grid h-10 w-10 place-items-center rounded-xl bg-panel-soft text-muted">
                    <KeyRound size={18} />
                  </div>
                  <p className="text-[12px] text-ink">选择左侧的键查看内容</p>
                  <p className="mt-1 text-[12px] leading-5 text-muted">
                    支持 string / hash / list / set / zset 预览，单次最多 200 个元素
                  </p>
                </div>
              </div>
            )}

            {selected && (
              <div className="flex h-full flex-col">
                <div className="shrink-0 border-b border-line px-4 py-2.5">
                  <div className="flex items-center gap-2">
                    <span
                      className="min-w-0 flex-1 truncate font-mono text-[12px] font-medium text-ink"
                      title={selected}
                    >
                      {selected}
                    </span>
                    {detail && <TypeBadge type={detail.type} />}
                    <button
                      type="button"
                      onClick={() => {
                        setSelected(null)
                        setDetail(null)
                        setDetailError(null)
                      }}
                      className="btn btn-ghost h-6 px-1.5 text-[12px]"
                    >
                      关闭
                    </button>
                  </div>
                  {detail && (
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                      <span className="chip">TTL {formatTtl(detail.ttl)}</span>
                      {detail.total !== null && <span className="chip">长度 {detail.total}</span>}
                      {detail.truncated && (
                        <span className="chip chip-warn">仅显示前 {detail.entries.length} 个元素</span>
                      )}
                    </div>
                  )}
                </div>

                {detailLoading && (
                  <p className="flex items-center gap-1.5 px-4 py-4 text-[12px] text-muted">
                    <Loader2 size={12} className="animate-spin" /> 加载中…
                  </p>
                )}
                {detailError && <p className="px-4 py-4 text-[12px] text-danger">{detailError}</p>}

                {detail && !detailLoading && !detailError && (
                  <div className="min-h-0 flex-1 overflow-auto">
                    {detail.type === 'stream' && (
                      <p className="px-4 py-4 text-[12px] text-muted">
                        当前版本暂不支持 Stream 内容预览，上方显示条目数（XLEN）。
                      </p>
                    )}

                    {detail.type === 'string' && detail.entries[0] && (
                      <pre className="m-3 whitespace-pre-wrap break-all rounded-xl border border-line bg-panel-soft p-3 font-mono text-[12px] leading-5 text-ink">
                        {detail.entries[0].value || '(空字符串)'}
                      </pre>
                    )}

                    {detail.type !== 'string' && detail.type !== 'stream' && (
                      <table className="min-w-full border-collapse text-[12px]">
                        <thead className="sticky top-0 z-10 bg-panel-soft">
                          <tr>
                            <th className="w-1/3 whitespace-nowrap border-b border-line px-3 py-2 text-left text-[12px] font-medium text-muted">
                              {detail.type === 'hash'
                                ? '字段'
                                : detail.type === 'list'
                                  ? '索引'
                                  : detail.type === 'zset'
                                    ? '成员'
                                    : detail.type === 'set'
                                      ? '成员'
                                      : '名称'}
                            </th>
                            <th className="whitespace-nowrap border-b border-line px-3 py-2 text-left text-[12px] font-medium text-muted">
                              {detail.type === 'zset' ? '分数' : '值'}
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {detail.entries.map((entry, index) => (
                            <tr
                              key={`${entry.name}-${index}`}
                              className="border-b border-line/50 hover:bg-panel-soft/60"
                            >
                              <td className="break-all px-3 py-1.5 font-mono text-ink">{entry.name}</td>
                              <td className="break-all px-3 py-1.5 font-mono text-muted">
                                {entry.value === '' ? '—' : entry.value}
                              </td>
                            </tr>
                          ))}
                          {detail.entries.length === 0 && (
                            <tr>
                              <td colSpan={2} className="px-3 py-6 text-center text-[12px] text-muted">
                                这个键没有内容
                              </td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          {consoleOpen && (
            <div className="flex h-60 shrink-0 flex-col border-t border-line bg-panel">
              <div className="flex shrink-0 items-center gap-2 border-b border-line/60 px-3 py-2">
                <Terminal size={12} className="text-muted" />
                <span className="text-[12px] font-medium text-ink">命令行</span>
                <span className="truncate text-[12px] text-muted">
                  db{db} · 仅白名单命令，如 GET user:1
                </span>
                <button
                  type="button"
                  onClick={() => setConsoleOpen(false)}
                  className="btn btn-ghost ml-auto h-6 px-1.5 text-[12px]"
                >
                  收起
                </button>
              </div>

              <div className="flex shrink-0 items-center gap-2 px-3 py-2">
                <input
                  value={cmd}
                  onChange={(e) => setCmd(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void runCommand()
                  }}
                  placeholder="GET user:1"
                  spellCheck={false}
                  className="field h-8 flex-1 font-mono"
                />
                <button
                  type="button"
                  onClick={() => void runCommand()}
                  disabled={cmdRunning || !cmd.trim()}
                  className="btn btn-primary h-8"
                >
                  {cmdRunning ? '执行中…' : '执行'}
                </button>
              </div>

              {cmdError && (
                <p className="shrink-0 border-y border-danger/20 bg-danger/10 px-3 py-1 text-[12px] text-danger">
                  {cmdError}
                </p>
              )}

              <div className="min-h-0 flex-1 overflow-auto bg-panel-soft/40 px-3 py-2">
                {cmdRows.length === 0 && !cmdError && (
                  <p className="text-[12px] text-muted">命令输出会显示在这里</p>
                )}
                {cmdRows.map((row, index) => (
                  <div
                    key={index}
                    className="whitespace-pre-wrap break-all font-mono text-[12px] leading-5 text-ink/90"
                  >
                    {row}
                  </div>
                ))}
              </div>

              {cmdDuration !== null && (
                <div className="shrink-0 border-t border-line px-3 py-1 text-[12px] text-muted">
                  {cmdRows.length} 行 · {cmdDuration}ms
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {pendingWrite && createPortal(
        <div className="dialog-backdrop">
          <div className="w-full max-w-lg overflow-hidden rounded-2xl border border-line bg-panel shadow-[var(--app-shadow-pop)]">
            <div className="flex items-start gap-3 border-b border-line px-4 py-3.5">
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-warn/10 text-warn">
                <ShieldAlert size={18} />
              </span>
              <div className="min-w-0">
                <p className="text-[12px] font-semibold text-ink">确认执行 Redis 写命令</p>
                <p className="mt-0.5 text-[12px] text-muted">
                  {tab.connectionName} · db{db} · 涉及 {pendingWrite.keys.length} 个键
                </p>
              </div>
            </div>

            <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all border-b border-line bg-panel-soft px-4 py-3 font-mono text-[12px] leading-5 text-ink">
              {pendingWrite.command}
              {pendingWrite.keys.length > 0 ? `\n\n涉及键：${pendingWrite.keys.join(', ')}` : ''}
            </pre>

            <div className="px-4 py-3">
              <p className="text-[12px] text-muted">
                输入连接名 <span className="font-medium text-ink">{tab.connectionName}</span> 以确认
              </p>
              <input
                value={confirmText}
                onChange={(event) => setConfirmText(event.target.value)}
                autoFocus
                spellCheck={false}
                placeholder={tab.connectionName}
                className="field mt-2 font-mono"
              />
              {tab.readonly && (
                <p className="mt-2 text-[12px] text-danger">该连接为只读，写操作会被拒绝。</p>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-line bg-panel-soft/40 px-4 py-2.5">
              <button
                type="button"
                onClick={() => setPendingWrite(null)}
                className="btn btn-ghost"
              >
                取消
              </button>
              <button
                type="button"
                disabled={!confirmMatched || writeBusy}
                onClick={() => void confirmRedisWrite()}
                className="btn btn-primary"
              >
                {writeBusy ? '执行中…' : '确认执行'}
              </button>
            </div>
          </div>
        </div>
      , document.body)}
    </div>
  )
}
