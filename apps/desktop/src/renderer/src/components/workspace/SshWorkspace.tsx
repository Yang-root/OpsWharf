import {
  ArrowUp,
  Download,
  FileText,
  Folder,
  FolderPlus,
  Gauge,
  Network,
  RefreshCw,
  Server,
  Upload
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { SshDirEntry, SshTunnelInfo } from '@shared/api'
import { useSshStatusStore } from '../../stores/ssh-status.store'
import type { SshTab } from '../../stores/workspace.store'
import { SshMonitor } from './SshMonitor'
import { SshTerminal, type SshTerminalHandle } from './SshTerminal'

interface SshWorkspaceProps {
  tab: SshTab
  active: boolean
}

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : '操作失败'
}

function createToken(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('')
}

function formatSize(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return ''
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let size = value
  let index = 0
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024
    index += 1
  }
  return `${size >= 10 ? size.toFixed(0) : size.toFixed(1)}${units[index]}`
}

export function SshWorkspace({ tab, active }: SshWorkspaceProps) {
  const [token] = useState(createToken)
  const [connected, setConnected] = useState(false)
  const [connecting, setConnecting] = useState(false)
  const [connectError, setConnectError] = useState<string | null>(null)
  const [closeReason, setCloseReason] = useState<string | null>(null)
  const [sessionId, setSessionId] = useState<string | null>(null)

  const [sftpAvailable, setSftpAvailable] = useState(true)
  const [dirOpen, setDirOpen] = useState(false)
  const [dirPath, setDirPath] = useState('')
  const [pathInput, setPathInput] = useState('')
  const [parentPath, setParentPath] = useState('/')
  const [entries, setEntries] = useState<SshDirEntry[]>([])
  const [dirLoading, setDirLoading] = useState(false)
  const [dirError, setDirError] = useState<string | null>(null)
  const [dirNotice, setDirNotice] = useState<string | null>(null)
  const [selectedName, setSelectedName] = useState<string | null>(null)
  const [transferBusy, setTransferBusy] = useState(false)
  const [mkdirOpen, setMkdirOpen] = useState(false)
  const [mkdirName, setMkdirName] = useState('')
  const [monitorOpen, setMonitorOpen] = useState(false)

  const [tunnelOpen, setTunnelOpen] = useState(false)
  const [tunnels, setTunnels] = useState<SshTunnelInfo[]>([])
  const [tunnelError, setTunnelError] = useState<string | null>(null)
  const [tunnelBusy, setTunnelBusy] = useState(false)
  const [tunnelHost, setTunnelHost] = useState('127.0.0.1')
  const [tunnelRemotePort, setTunnelRemotePort] = useState('3306')
  const [tunnelLocalPort, setTunnelLocalPort] = useState('0')

  const terminalRef = useRef<SshTerminalHandle | null>(null)
  const sessionRef = useRef<string | null>(null)
  const connectSeq = useRef(0)

  const setSshStatus = useSshStatusStore((s) => s.setStatus)
  const resetSshStatus = useSshStatusStore((s) => s.reset)

  const loadDir = useCallback(async (path: string) => {
    const id = sessionRef.current
    if (!id) return

    setDirLoading(true)
    setDirError(null)
    setSelectedName(null)
    try {
      const result = await window.api.ssh.listDir({ sessionId: id, path })
      setDirPath(result.path)
      setPathInput(result.path)
      setParentPath(result.parent)
      setEntries(result.entries)
    } catch (error) {
      setDirError(toMessage(error))
    } finally {
      setDirLoading(false)
    }
  }, [])

  const connectSession = useCallback(async () => {
    const seq = ++connectSeq.current
    setConnecting(true)
    setConnectError(null)
    setCloseReason(null)

    const size = terminalRef.current?.getSize() ?? { cols: 80, rows: 24 }

    try {
      const result = await window.api.ssh.connect({
        connectionId: tab.connectionId,
        cols: size.cols,
        rows: size.rows,
        token
      })

      if (seq !== connectSeq.current) {
        void window.api.ssh.disconnect({ sessionId: result.sessionId })
        return
      }

      sessionRef.current = result.sessionId
      setSessionId(result.sessionId)
      setConnected(true)
      setConnecting(false)
      setSftpAvailable(result.sftpAvailable)
      setSshStatus({ connected: true, metrics: null })
      terminalRef.current?.fit()

      if (result.sftpAvailable && result.homePath) {
        void loadDir(result.homePath)
      }
    } catch (error) {
      if (seq !== connectSeq.current) return
      const message = toMessage(error)
      setConnecting(false)
      setConnected(false)
      setConnectError(message)
      terminalRef.current?.write(`\r\n\x1b[31m[连接失败] ${message}\x1b[0m\r\n`)
    }
  }, [loadDir, setSshStatus, tab.connectionId, token])

  // 先订阅关闭事件，避免会话建立后立即断开时丢失通知
  useEffect(() => {
    const off = window.api.ssh.onClose((event) => {
      if (event.token !== token) return
      sessionRef.current = null
      setSessionId(null)
      setConnected(false)
      setConnecting(false)
      setCloseReason(event.reason)
      setSshStatus({ connected: false, metrics: null })
      terminalRef.current?.write(`\r\n\x1b[33m[${event.reason}]\x1b[0m\r\n`)
    })
    return off
  }, [token, setSshStatus])

  useEffect(() => {
    if (!active) return
    setSshStatus({ host: tab.title, connected, metrics: null })
    return () => resetSshStatus()
  }, [active, connected, tab.title, setSshStatus, resetSshStatus])

  useEffect(() => {
    void connectSession()
    return () => {
      connectSeq.current += 1
      const id = sessionRef.current
      sessionRef.current = null
      if (id) void window.api.ssh.disconnect({ sessionId: id })
      resetSshStatus()
    }
  }, [connectSession, resetSshStatus])

  useEffect(() => {
    if (!sessionId || !active) return

    let alive = true
    const pull = async (): Promise<void> => {
      try {
        const value = await window.api.ssh.metrics({ sessionId })
        if (alive) setSshStatus({ connected: true, metrics: value })
      } catch {
        if (alive) setSshStatus({ connected: true, metrics: null })
      }
    }

    void pull()
    const timer = window.setInterval(() => void pull(), 5000)
    return () => {
      alive = false
      window.clearInterval(timer)
    }
  }, [sessionId, active, setSshStatus])

  function handleInput(data: string): void {
    const id = sessionRef.current
    if (!id) return
    void window.api.ssh.write({ sessionId: id, data }).catch(() => {})
  }

  function handleResize(cols: number, rows: number): void {
    const id = sessionRef.current
    if (!id) return
    void window.api.ssh.resize({ sessionId: id, cols, rows }).catch(() => {})
  }

  function handleDisconnect(): void {
    const id = sessionRef.current
    if (!id) return
    sessionRef.current = null
    void window.api.ssh.disconnect({ sessionId: id })
  }

  function handleReconnect(): void {
    terminalRef.current?.write('\r\n\x1b[90m[正在重新连接…]\x1b[0m\r\n')
    void connectSession()
  }

  function openEntry(entry: SshDirEntry): void {
    if (entry.type !== 'dir') {
      setSelectedName(entry.name)
      return
    }
    const base = dirPath === '/' ? '' : dirPath
    void loadDir(`${base}/${entry.name}`)
  }

  function joinPath(dir: string, name: string): string {
    return dir === '/' ? `/${name}` : `${dir}/${name}`
  }

  async function handleUpload(): Promise<void> {
    const id = sessionRef.current
    if (!id || transferBusy) return
    setTransferBusy(true)
    setDirError(null)
    try {
      const result = await window.api.ssh.upload({ sessionId: id, remoteDir: dirPath })
      if (result.saved) {
        await loadDir(dirPath)
        const size = result.size ? `（${formatSize(result.size)}）` : ''
        setDirNotice(`已上传 ${result.name ?? ''}${size}`)
      }
    } catch (error) {
      setDirError(toMessage(error))
    } finally {
      setTransferBusy(false)
    }
  }

  async function handleDownload(): Promise<void> {
    const id = sessionRef.current
    const entry = entries.find((item) => item.name === selectedName)
    if (!id || !entry || entry.type === 'dir' || transferBusy) return

    setTransferBusy(true)
    setDirError(null)
    try {
      const result = await window.api.ssh.download({
        sessionId: id,
        remotePath: joinPath(dirPath, entry.name),
        name: entry.name
      })
      if (result.saved) setDirNotice(`已下载到 ${result.path ?? ''}`)
    } catch (error) {
      setDirError(toMessage(error))
    } finally {
      setTransferBusy(false)
    }
  }

  async function handleMkdir(): Promise<void> {
    const id = sessionRef.current
    const name = mkdirName.trim()
    if (!id || !name || transferBusy) return

    setTransferBusy(true)
    setDirError(null)
    try {
      const result = await window.api.ssh.mkdir({ sessionId: id, remoteDir: dirPath, name })
      setMkdirOpen(false)
      setMkdirName('')
      await loadDir(dirPath)
      setDirNotice(`已创建目录 ${result.path}`)
    } catch (error) {
      setDirError(toMessage(error))
    } finally {
      setTransferBusy(false)
    }
  }

  async function refreshTunnels(): Promise<void> {
    try {
      setTunnels(await window.api.ssh.listTunnels())
    } catch (error) {
      setTunnelError(toMessage(error))
    }
  }

  async function openTunnelPanel(): Promise<void> {
    setTunnelOpen(true)
    setTunnelError(null)
    await refreshTunnels()
  }

  async function handleCreateTunnel(): Promise<void> {
    if (tunnelBusy) return
    const remotePort = Number.parseInt(tunnelRemotePort, 10)
    const localPort = Number.parseInt(tunnelLocalPort, 10)
    if (!Number.isInteger(remotePort) || !Number.isInteger(localPort)) {
      setTunnelError('端口必须是整数')
      return
    }

    setTunnelBusy(true)
    setTunnelError(null)
    try {
      await window.api.ssh.openTunnel({
        connectionId: tab.connectionId,
        remoteHost: tunnelHost.trim(),
        remotePort,
        localPort
      })
      await refreshTunnels()
    } catch (error) {
      setTunnelError(toMessage(error))
    } finally {
      setTunnelBusy(false)
    }
  }

  async function handleCloseTunnel(id: string): Promise<void> {
    try {
      await window.api.ssh.closeTunnel({ id })
      await refreshTunnels()
    } catch (error) {
      setTunnelError(toMessage(error))
    }
  }

  const selectedEntry = entries.find((entry) => entry.name === selectedName) ?? null
  const connectionTunnels = tunnels.filter((tunnel) => tunnel.connectionId === tab.connectionId)

  return (
    <div className="relative flex h-full flex-col">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-line bg-panel px-3">
        <Server size={13} className="text-muted" />
        <span className="max-w-40 truncate text-[12px] text-ink">{tab.title}</span>
        <span className="rounded border border-warn/25 bg-warn/10 px-1.5 text-[10px] text-warn">交互终端</span>

        <span
          className={`ml-1 h-1.5 w-1.5 rounded-full ${
            connected ? 'bg-brand' : connecting ? 'bg-warn' : 'bg-muted/40'
          }`}
        />
        <span className="text-[11px] text-muted">
          {connected ? '已连接' : connecting ? '连接中…' : '未连接'}
        </span>

        <div className="ml-auto flex items-center gap-1">
          <button
            type="button"
            onClick={() => setMonitorOpen((open) => !open)}
            disabled={!connected}
            title="主机监控"
            aria-label="主机监控"
            className={`grid h-7 w-7 place-items-center rounded-md border transition-colors disabled:opacity-40 ${
              monitorOpen
                ? 'border-brand/40 bg-brand/10 text-brand'
                : 'border-line text-muted hover:border-brand/40 hover:text-ink'
            }`}
          >
            <Gauge size={12} />
          </button>

          <button
            type="button"
            onClick={() => void openTunnelPanel()}
            title="本地端口转发"
            aria-label="本地端口转发"
            className={`grid h-7 w-7 place-items-center rounded-md border transition-colors ${
              tunnelOpen
                ? 'border-brand/40 bg-brand/10 text-brand'
                : 'border-line text-muted hover:border-brand/40 hover:text-ink'
            }`}
          >
            <Network size={12} />
          </button>

          <button
            type="button"
            onClick={() => setDirOpen((open) => !open)}
            className={`flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] transition-colors ${
              dirOpen
                ? 'border-brand/40 bg-brand/10 text-brand'
                : 'border-line text-muted hover:border-brand/40 hover:text-ink'
            }`}
          >
            <Folder size={12} />
            目录
          </button>

          {connected && (
            <button
              type="button"
              onClick={handleDisconnect}
              className="rounded-md border border-line px-2 py-1 text-[11px] text-muted transition-colors hover:border-danger/40 hover:text-danger"
            >
              断开
            </button>
          )}

          {!connected && (
            <button
              type="button"
              onClick={handleReconnect}
              disabled={connecting}
              className="rounded-md bg-brand px-3 py-1 text-[11px] font-medium text-[#04331c] transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              {connecting ? '连接中…' : '重连'}
            </button>
          )}
        </div>
      </div>

      {connectError && (
        <p className="border-b border-danger/20 bg-danger/10 px-3 py-1.5 text-[11px] text-danger">{connectError}</p>
      )}
      {!connected && closeReason && !connectError && (
        <p className="border-b border-warn/20 bg-warn/10 px-3 py-1.5 text-[11px] text-warn">
          连接已断开（{closeReason}），终端内容已保留，点击「重连」继续。
        </p>
      )}

      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="min-h-0 flex-1">
            <SshTerminal
              token={token}
              onReady={(handle) => {
                terminalRef.current = handle
              }}
              onInput={handleInput}
              onResize={handleResize}
            />
          </div>
          {monitorOpen && sessionId && <SshMonitor sessionId={sessionId} active={active && connected} />}
        </div>

        {dirOpen && (
          <aside className="flex w-[280px] shrink-0 flex-col border-l border-line bg-panel">
            <div className="flex h-8 shrink-0 items-center gap-1 border-b border-line px-2">
              <button
                type="button"
                onClick={() => void loadDir(parentPath)}
                disabled={!sftpAvailable || dirLoading}
                title="上级目录"
                className="grid h-6 w-6 place-items-center rounded border border-line text-muted transition-colors hover:text-ink disabled:opacity-40"
              >
                <ArrowUp size={12} />
              </button>
              <button
                type="button"
                onClick={() => void loadDir(dirPath || '/')}
                disabled={!sftpAvailable || dirLoading}
                title="刷新"
                className="grid h-6 w-6 place-items-center rounded border border-line text-muted transition-colors hover:text-ink disabled:opacity-40"
              >
                <RefreshCw size={12} />
              </button>
              <input
                value={pathInput}
                onChange={(e) => setPathInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void loadDir(pathInput)
                }}
                disabled={!sftpAvailable}
                spellCheck={false}
                placeholder="/var/log"
                className="h-6 min-w-0 flex-1 rounded border border-line bg-canvas px-2 font-mono text-[11px] text-ink placeholder:text-muted/50 focus:border-brand/50 focus:outline-none disabled:opacity-50"
              />
            </div>

            <div className="flex h-8 shrink-0 items-center gap-1 border-b border-line px-2">
              <button
                type="button"
                onClick={() => void handleUpload()}
                disabled={!sftpAvailable || !connected || transferBusy}
                className="flex items-center gap-1 rounded border border-line px-1.5 py-0.5 text-[10px] text-muted transition-colors hover:border-brand/40 hover:text-ink disabled:opacity-40"
              >
                <Upload size={11} />
                {transferBusy ? '传输中…' : '上传'}
              </button>
              <button
                type="button"
                onClick={() => void handleDownload()}
                disabled={!selectedEntry || selectedEntry.type === 'dir' || transferBusy}
                className="flex items-center gap-1 rounded border border-line px-1.5 py-0.5 text-[10px] text-muted transition-colors hover:border-brand/40 hover:text-ink disabled:opacity-40"
              >
                <Download size={11} />
                下载
              </button>
              <button
                type="button"
                onClick={() => setMkdirOpen((open) => !open)}
                disabled={!sftpAvailable || !connected || transferBusy}
                className="flex items-center gap-1 rounded border border-line px-1.5 py-0.5 text-[10px] text-muted transition-colors hover:border-brand/40 hover:text-ink disabled:opacity-40"
              >
                <FolderPlus size={11} />
                新建
              </button>
            </div>

            {mkdirOpen && (
              <div className="flex shrink-0 items-center gap-1 border-b border-line px-2 py-1">
                <input
                  value={mkdirName}
                  onChange={(event) => setMkdirName(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') void handleMkdir()
                    if (event.key === 'Escape') {
                      setMkdirOpen(false)
                      setMkdirName('')
                    }
                  }}
                  autoFocus
                  spellCheck={false}
                  placeholder="目录名"
                  className="h-6 min-w-0 flex-1 rounded border border-line bg-canvas px-1.5 font-mono text-[11px] text-ink placeholder:text-muted/50 focus:border-brand/50 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => void handleMkdir()}
                  disabled={!mkdirName.trim() || transferBusy}
                  className="rounded bg-brand px-1.5 py-0.5 text-[10px] font-medium text-[#04331c] disabled:opacity-40"
                >
                  确定
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMkdirOpen(false)
                    setMkdirName('')
                  }}
                  className="rounded px-1 py-0.5 text-[10px] text-muted hover:text-ink"
                >
                  取消
                </button>
              </div>
            )}

            {!sftpAvailable ? (
              <p className="px-3 py-4 text-[11px] leading-5 text-muted/70">
                SFTP 不可用，仅终端模式。
                <br />
                目录浏览需要目标机开启 sftp subsystem。
              </p>
            ) : (
              <div className="min-h-0 flex-1 overflow-y-auto py-1">
                {dirLoading && entries.length === 0 && <p className="px-3 py-3 text-[11px] text-muted">加载中…</p>}
                {dirError && <p className="px-3 py-3 text-[11px] text-danger">{dirError}</p>}

                {entries.map((entry) => (
                  <button
                    key={entry.name}
                    type="button"
                    onClick={() => openEntry(entry)}
                    title={entry.name}
                    className={`flex w-full items-center gap-2 px-2 py-1 text-left transition-colors hover:bg-panel-soft ${
                      entry.name === selectedName ? 'bg-brand/10' : ''
                    }`}
                  >
                    {entry.type === 'dir' ? (
                      <Folder size={13} className="shrink-0 text-warn" />
                    ) : (
                      <FileText size={13} className="shrink-0 text-muted/70" />
                    )}
                    <span className="min-w-0 flex-1 truncate text-[11px] text-muted">{entry.name}</span>
                    {entry.type !== 'dir' && (
                      <span className="shrink-0 text-[10px] text-muted/40">{formatSize(entry.size)}</span>
                    )}
                  </button>
                ))}

                {!dirLoading && !dirError && entries.length === 0 && (
                  <p className="px-3 py-6 text-center text-[11px] text-muted/60">空目录</p>
                )}
              </div>
            )}

            <div className="shrink-0 border-t border-line px-2 py-1 text-[10px] text-muted/50">
              {dirNotice ? (
                <span className="text-brand">{dirNotice}</span>
              ) : (
                '上传、下载与新建仅限 home 目录内'
              )}
            </div>
          </aside>
        )}
      </div>

      {tunnelOpen && (
        <div className="absolute inset-0 z-30 flex items-center justify-center bg-black/60 p-6">
          <div className="w-full max-w-lg rounded-lg border border-line bg-panel shadow-2xl">
            <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
              <div>
                <p className="text-[13px] text-ink">本地端口转发</p>
                <p className="mt-0.5 text-[11px] text-muted">{tab.title} · 仅监听 127.0.0.1</p>
              </div>
              <button
                type="button"
                onClick={() => setTunnelOpen(false)}
                className="rounded px-2 py-1 text-[11px] text-muted hover:text-ink"
              >
                关闭
              </button>
            </div>

            <div className="grid grid-cols-[1fr_90px_90px_auto] items-end gap-2 border-b border-line px-4 py-3">
              <label className="block">
                <span className="text-[10px] text-muted">远程主机</span>
                <input
                  value={tunnelHost}
                  onChange={(event) => setTunnelHost(event.target.value)}
                  spellCheck={false}
                  className="mt-1 w-full rounded border border-line bg-canvas px-2 py-1 font-mono text-[11px] text-ink focus:border-brand/50 focus:outline-none"
                />
              </label>
              <label className="block">
                <span className="text-[10px] text-muted">远程端口</span>
                <input
                  value={tunnelRemotePort}
                  onChange={(event) => setTunnelRemotePort(event.target.value)}
                  inputMode="numeric"
                  className="mt-1 w-full rounded border border-line bg-canvas px-2 py-1 font-mono text-[11px] text-ink focus:border-brand/50 focus:outline-none"
                />
              </label>
              <label className="block">
                <span className="text-[10px] text-muted">本地端口</span>
                <input
                  value={tunnelLocalPort}
                  onChange={(event) => setTunnelLocalPort(event.target.value)}
                  inputMode="numeric"
                  className="mt-1 w-full rounded border border-line bg-canvas px-2 py-1 font-mono text-[11px] text-ink focus:border-brand/50 focus:outline-none"
                />
              </label>
              <button
                type="button"
                onClick={() => void handleCreateTunnel()}
                disabled={tunnelBusy}
                className="rounded bg-brand px-3 py-1 text-[11px] font-medium text-[#04331c] disabled:opacity-40"
              >
                {tunnelBusy ? '建立中…' : '建立'}
              </button>
            </div>

            <div className="max-h-56 overflow-y-auto px-4 py-2">
              {tunnelError && <p className="pb-2 text-[11px] text-danger">{tunnelError}</p>}
              {connectionTunnels.length === 0 ? (
                <p className="py-4 text-center text-[11px] text-muted/60">当前连接暂无隧道</p>
              ) : (
                connectionTunnels.map((tunnel) => (
                  <div
                    key={tunnel.id}
                    className="flex items-center justify-between gap-2 border-b border-line/60 py-1.5 last:border-b-0"
                  >
                    <span className="min-w-0 truncate font-mono text-[11px] text-ink">
                      127.0.0.1:{tunnel.localPort} → {tunnel.remoteHost}:{tunnel.remotePort}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleCloseTunnel(tunnel.id)}
                      className="shrink-0 rounded px-2 py-0.5 text-[10px] text-muted hover:text-danger"
                    >
                      断开
                    </button>
                  </div>
                ))
              )}
            </div>

            <p className="border-t border-line px-4 py-2 text-[10px] text-muted/60">
              本地端口填 0 由系统自动分配；应用退出或窗口关闭时隧道自动释放。
            </p>
          </div>
        </div>
      )}
    </div>
  )
}
