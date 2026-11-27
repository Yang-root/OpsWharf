import { Layers, RefreshCw, Search, Terminal } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { RedisKeyDetail, RedisKeyInfo, RedisOverview } from '@shared/api'
import type { RedisTab } from '../../stores/workspace.store'

const MAX_KEYS = 500

const TYPE_STYLE: Record<string, string> = {
  string: 'border-brand/30 bg-brand/10 text-brand',
  hash: 'border-warn/30 bg-warn/10 text-warn',
  list: 'border-[#7aa2f7]/30 bg-[#7aa2f7]/10 text-[#7aa2f7]',
  set: 'border-[#bb9af7]/30 bg-[#bb9af7]/10 text-[#bb9af7]',
  zset: 'border-[#e0af68]/30 bg-[#e0af68]/10 text-[#e0af68]',
  stream: 'border-line bg-panel-soft text-muted'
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
    <span
      className={`shrink-0 rounded border px-1 text-[9px] uppercase leading-4 ${
        TYPE_STYLE[type] ?? 'border-line bg-panel-soft text-muted'
      }`}
    >
      {type}
    </span>
  )
}

interface RedisWorkspaceProps {
  tab: RedisTab
}

export function RedisWorkspace({ tab }: RedisWorkspaceProps) {
  const [overview, setOverview] = useState<RedisOverview | null>(null)
  const [db, setDb] = useState(tab.db)
  const [pattern, setPattern] = useState('')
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

  useEffect(() => {
    let alive = true
    window.api.redis
      .overview({ connectionId: tab.connectionId })
      .then((value) => {
        if (!alive) return
        setOverview(value)
        // 连接里保存的库索引可能超出服务端配置，回退到 0
        setDb((current) => (current < value.totalDatabases ? current : 0))
      })
      .catch((err) => {
        if (alive) setError(toMessage(err))
      })
    return () => {
      alive = false
    }
  }, [tab.connectionId])

  async function loadPage(nextCursor: string, mode: 'replace' | 'append'): Promise<void> {
    const seq = ++scanSeq.current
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
        db,
        cursor: nextCursor,
        pattern: pattern.trim() || undefined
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

  // db 变化时清空并重新扫描；挂载时也会执行一次
  useEffect(() => {
    void loadPage('0', 'replace')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [db])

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
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-line bg-panel px-3">
        <Layers size={13} className="text-muted" />
        <span className="max-w-40 truncate text-[12px] text-ink">{tab.title}</span>
        <span
          className={`rounded border px-1.5 text-[10px] ${
            tab.readonly
              ? 'border-brand/25 bg-brand/10 text-brand'
              : 'border-warn/30 bg-warn/10 text-warn'
          }`}
        >
          {tab.readonly ? '只读' : '可写'}
        </span>

        <select
          value={db}
          onChange={(e) => changeDb(Number(e.target.value))}
          className="ml-1 h-6 rounded border border-line bg-canvas px-1.5 text-[11px] text-muted focus:border-brand/50 focus:outline-none"
          title="切换库"
        >
          {Array.from({ length: totalDatabases }, (_, index) => (
            <option key={index} value={index}>
              db{index}
              {dbCount.has(index) ? ` · ${dbCount.get(index)}` : ''}
            </option>
          ))}
        </select>

        <div className="relative">
          <Search size={11} className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-muted/60" />
          <input
            value={pattern}
            onChange={(e) => setPattern(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') scanFirstPage()
            }}
            placeholder="pattern，如 user:*"
            className="h-6 w-48 rounded border border-line bg-canvas pl-6 pr-2 text-[11px] text-ink placeholder:text-muted/50 focus:border-brand/50 focus:outline-none"
          />
        </div>

        <button
          type="button"
          onClick={scanFirstPage}
          disabled={loading}
          className="rounded-md border border-line px-2 py-1 text-[11px] text-muted transition-colors hover:border-brand/40 hover:text-ink disabled:opacity-40"
        >
          扫描
        </button>
        <button
          type="button"
          onClick={scanFirstPage}
          disabled={loading}
          title="重新扫描"
          className="grid h-6 w-6 place-items-center rounded border border-line text-muted transition-colors hover:border-brand/40 hover:text-ink disabled:opacity-40"
        >
          <RefreshCw size={12} />
        </button>

        <div className="ml-auto flex items-center gap-2">
          {overview && <span className="text-[10px] text-muted/60">v{overview.version}</span>}
          <button
            type="button"
            onClick={() => setConsoleOpen((open) => !open)}
            className={`flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] transition-colors ${
              consoleOpen
                ? 'border-brand/40 bg-brand/10 text-brand'
                : 'border-line text-muted hover:border-brand/40 hover:text-ink'
            }`}
          >
            <Terminal size={12} />
            命令
          </button>
        </div>
      </div>

      {error && (
        <p className="border-b border-danger/20 bg-danger/10 px-3 py-1.5 text-[11px] text-danger">{error}</p>
      )}

      <div className="flex min-h-0 flex-1">
        <div className="flex w-[280px] shrink-0 flex-col border-r border-line">
          <div className="min-h-0 flex-1 overflow-y-auto py-1">
            {loading && keys.length === 0 && <p className="px-3 py-4 text-[11px] text-muted">扫描中…</p>}
            {!loading && keys.length === 0 && (
              <p className="px-3 py-6 text-center text-[11px] leading-5 text-muted/70">
                没有匹配的键
                <br />
                调整 pattern 或切换库
              </p>
            )}

            {keys.map((item) => (
              <button
                key={item.key}
                type="button"
                onClick={() => void openKey(item.key)}
                className={`flex w-full items-center gap-2 px-3 py-1.5 text-left transition-colors ${
                  selected === item.key ? 'bg-panel-soft' : 'hover:bg-panel-soft/60'
                }`}
                title={item.key}
              >
                <span className={`min-w-0 flex-1 truncate font-mono text-[11px] ${
                  selected === item.key ? 'text-ink' : 'text-muted'
                }`}>
                  {item.key}
                </span>
                <TypeBadge type={item.type} />
                <span className="w-8 shrink-0 text-right text-[10px] text-muted/60">{formatTtl(item.ttl)}</span>
              </button>
            ))}
          </div>

          <div className="flex h-8 shrink-0 items-center justify-between border-t border-line px-2 text-[10px] text-muted">
            <span>
              {keys.length} 个键{loading ? ' · 加载中…' : ''}
            </span>
            {!done && !atLimit && (
              <button
                type="button"
                onClick={() => void loadPage(cursor, 'append')}
                disabled={loading}
                className="rounded px-1.5 py-0.5 text-brand transition-colors hover:bg-panel-soft disabled:opacity-40"
              >
                加载更多
              </button>
            )}
            {atLimit && <span className="text-warn">已到 {MAX_KEYS} 条上限</span>}
            {done && !atLimit && <span className="text-muted/50">已扫描完</span>}
          </div>
        </div>

        <div className="flex min-w-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 overflow-auto">
            {!selected && (
              <div className="flex h-full items-center justify-center">
                <div className="max-w-xs px-6 text-center">
                  <p className="text-[12px] text-ink">选择左侧的键查看内容</p>
                  <p className="mt-1 text-[11px] leading-5 text-muted/70">
                    支持 string / hash / list / set / zset 预览，单次最多 200 个元素
                  </p>
                </div>
              </div>
            )}

            {selected && (
              <div className="flex h-full flex-col">
                <div className="shrink-0 border-b border-line px-4 py-2">
                  <div className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-ink" title={selected}>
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
                      className="shrink-0 rounded px-1 text-[11px] text-muted transition-colors hover:text-ink"
                    >
                      关闭
                    </button>
                  </div>
                  {detail && (
                    <div className="mt-1 flex items-center gap-4 text-[11px] text-muted">
                      <span>TTL：{formatTtl(detail.ttl)}</span>
                      {detail.total !== null && <span>长度：{detail.total}</span>}
                      {detail.truncated && (
                        <span className="text-warn">仅显示前 {detail.entries.length} 个元素</span>
                      )}
                    </div>
                  )}
                </div>

                {detailLoading && <p className="px-4 py-4 text-[11px] text-muted">加载中…</p>}
                {detailError && <p className="px-4 py-4 text-[11px] text-danger">{detailError}</p>}

                {detail && !detailLoading && !detailError && (
                  <div className="min-h-0 flex-1 overflow-auto">
                    {detail.type === 'stream' && (
                      <p className="px-4 py-4 text-[11px] text-muted">
                        当前版本暂不支持 Stream 内容预览，上方显示条目数（XLEN）。
                      </p>
                    )}

                    {detail.type === 'string' && detail.entries[0] && (
                      <pre className="m-0 whitespace-pre-wrap break-all px-4 py-3 font-mono text-[12px] leading-5 text-ink">
                        {detail.entries[0].value || '(空字符串)'}
                      </pre>
                    )}

                    {detail.type !== 'string' && detail.type !== 'stream' && (
                      <table className="min-w-full border-collapse text-[12px]">
                        <thead className="sticky top-0 z-10 bg-panel-soft">
                          <tr>
                            <th className="w-1/3 whitespace-nowrap border-b border-line px-3 py-1.5 text-left font-medium text-muted">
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
                            <th className="whitespace-nowrap border-b border-line px-3 py-1.5 text-left font-medium text-muted">
                              {detail.type === 'zset' ? '分数' : '值'}
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {detail.entries.map((entry, index) => (
                            <tr key={`${entry.name}-${index}`} className="border-b border-line/40 hover:bg-panel-soft/40">
                              <td className="break-all px-3 py-1 font-mono text-ink">{entry.name}</td>
                              <td className="break-all px-3 py-1 font-mono text-muted">
                                {entry.value === '' ? '—' : entry.value}
                              </td>
                            </tr>
                          ))}
                          {detail.entries.length === 0 && (
                            <tr>
                              <td colSpan={2} className="px-3 py-4 text-center text-[11px] text-muted/60">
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
            <div className="flex h-56 shrink-0 flex-col border-t border-line bg-panel">
              <div className="flex shrink-0 items-center gap-2 px-3 py-1.5">
                <Terminal size={12} className="text-muted" />
                <span className="text-[11px] text-muted">只读命令</span>
                <span className="text-[10px] text-muted/50">db{db} · 仅白名单命令，如 GET user:1</span>
                <button
                  type="button"
                  onClick={() => setConsoleOpen(false)}
                  className="ml-auto text-[11px] text-muted transition-colors hover:text-ink"
                >
                  收起
                </button>
              </div>

              <div className="flex shrink-0 items-center gap-2 px-3 pb-1.5">
                <input
                  value={cmd}
                  onChange={(e) => setCmd(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void runCommand()
                  }}
                  placeholder="GET user:1"
                  spellCheck={false}
                  className="h-7 flex-1 rounded border border-line bg-canvas px-2 font-mono text-[11px] text-ink placeholder:text-muted/50 focus:border-brand/50 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => void runCommand()}
                  disabled={cmdRunning || !cmd.trim()}
                  className="rounded-md bg-brand px-3 py-1 text-[11px] font-medium text-[#04331c] transition-opacity hover:opacity-90 disabled:opacity-40"
                >
                  {cmdRunning ? '执行中…' : '执行'}
                </button>
              </div>

              {cmdError && (
                <p className="shrink-0 border-y border-danger/20 bg-danger/10 px-3 py-1 text-[11px] text-danger">
                  {cmdError}
                </p>
              )}

              <div className="min-h-0 flex-1 overflow-auto px-3 py-1">
                {cmdRows.length === 0 && !cmdError && (
                  <p className="text-[11px] text-muted/50">命令输出会显示在这里</p>
                )}
                {cmdRows.map((row, index) => (
                  <div key={index} className="whitespace-pre-wrap break-all font-mono text-[11px] leading-5 text-muted">
                    {row}
                  </div>
                ))}
              </div>

              {cmdDuration !== null && (
                <div className="shrink-0 border-t border-line px-3 py-1 text-[10px] text-muted/60">
                  {cmdRows.length} 行 · {cmdDuration}ms
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {pendingWrite && (
        <div className="absolute inset-0 z-30 flex items-center justify-center bg-black/60 p-6">
          <div className="w-full max-w-lg rounded-lg border border-line bg-panel shadow-2xl">
            <div className="border-b border-line px-4 py-2.5">
              <p className="text-[13px] text-ink">确认执行 Redis 写命令</p>
              <p className="mt-0.5 text-[11px] text-muted">
                {tab.connectionName} · db{db} · 涉及 {pendingWrite.keys.length} 个键
              </p>
            </div>

            <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all border-b border-line bg-canvas px-4 py-3 font-mono text-[11px] leading-5 text-ink">
              {pendingWrite.command}
              {pendingWrite.keys.length > 0 ? `\n\n涉及键：${pendingWrite.keys.join(', ')}` : ''}
            </pre>

            <div className="px-4 py-3">
              <p className="text-[11px] text-muted">
                输入连接名 <span className="text-ink">{tab.connectionName}</span> 以确认
              </p>
              <input
                value={confirmText}
                onChange={(event) => setConfirmText(event.target.value)}
                autoFocus
                spellCheck={false}
                placeholder={tab.connectionName}
                className="mt-1.5 w-full rounded border border-line bg-canvas px-2 py-1.5 font-mono text-[12px] text-ink placeholder:text-muted/40 focus:border-brand/50 focus:outline-none"
              />
              {tab.readonly && (
                <p className="mt-2 text-[11px] text-danger">该连接为只读，写操作会被拒绝。</p>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-line px-4 py-2">
              <button
                type="button"
                onClick={() => setPendingWrite(null)}
                className="rounded px-2.5 py-1 text-[11px] text-muted transition-colors hover:text-ink"
              >
                取消
              </button>
              <button
                type="button"
                disabled={!confirmMatched || writeBusy}
                onClick={() => void confirmRedisWrite()}
                className="rounded bg-brand px-3 py-1 text-[11px] font-medium text-[#04331c] transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {writeBusy ? '执行中…' : '确认执行'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
