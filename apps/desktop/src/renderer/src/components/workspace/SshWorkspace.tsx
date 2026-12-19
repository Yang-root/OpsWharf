import { createPortal } from 'react-dom'
import {
  Boxes,
  Code2,
  Folder,
  Gauge,
  Loader2,
  Network,
  Server,
  X
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { SshTunnelInfo } from '@shared/api'
import { useSshStatusStore } from '../../stores/ssh-status.store'
import type { SshTab } from '../../stores/workspace.store'
import { DockerWorkspace } from './DockerWorkspace'
import { SshMonitor } from './SshMonitor'
import { SshScriptsPanel } from './SshScriptsPanel'
import { SshServicesPanel } from './SshServicesPanel'
import { SshSftpPanel } from './SshSftpPanel'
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

export function SshWorkspace({ tab, active }: SshWorkspaceProps) {
  const [token] = useState(createToken)
  const [connected, setConnected] = useState(false)
  const [connecting, setConnecting] = useState(true)
  const [connectError, setConnectError] = useState<string | null>(null)
  const [closeReason, setCloseReason] = useState<string | null>(null)
  const [sessionId, setSessionId] = useState<string | null>(null)

  const [sftpAvailable, setSftpAvailable] = useState(true)
  const [homePath, setHomePath] = useState<string | null>(null)
  const [dirOpen, setDirOpen] = useState(false)
  const [monitorOpen, setMonitorOpen] = useState(false)
  const [scriptsOpen, setScriptsOpen] = useState(false)
  const [servicesOpen, setServicesOpen] = useState(false)
  const [dockerOpen, setDockerOpen] = useState(false)
  // Docker 面板首次打开后保持挂载，切回终端不丢失部署向导与日志状态
  const [dockerMounted, setDockerMounted] = useState(false)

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

  // 后台标签也要反映会话关闭，不能用当前活动标签的指标推断在线状态。
  const report = useSshStatusStore(s => s.report)
  useEffect(() => {
    report(tab.id, connected ? '已连接' : connecting ? '连接中' : connectError ? '连接失败' : '已断开')
  }, [tab.id, connected, connecting, connectError, report])
  useEffect(() => () => report(tab.id), [tab.id, report])

  const setSshStatus = useSshStatusStore((s) => s.setStatus)
  const resetSshStatus = useSshStatusStore((s) => s.reset)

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
      setHomePath(result.homePath)
      setSshStatus({ connected: true, metrics: null })
      terminalRef.current?.fit()
    } catch (error) {
      if (seq !== connectSeq.current) return
      const message = toMessage(error)
      setConnecting(false)
      setConnected(false)
      setConnectError(message)
      terminalRef.current?.write(`\r\n\x1b[31m[连接失败] ${message}\x1b[0m\r\n`)
    }
  }, [setSshStatus, tab.connectionId, token])

  // 先订阅关闭事件，避免会话建立后立即断开时丢失通知
  useEffect(() => {
    const off = window.api.ssh.onClose((event) => {
      if (event.token !== token) return
      connectSeq.current += 1
      sessionRef.current = null
      setSessionId(null)
      setHomePath(null)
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

  const connectionTunnels = tunnels.filter((tunnel) => tunnel.connectionId === tab.connectionId)

  return (
    <div className="relative flex h-full flex-col">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-line bg-panel px-3">
        <span className="conn-icon conn-icon-ssh h-7 w-7">
          <Server size={14} />
        </span>
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <span className="max-w-40 truncate text-[12px] font-medium text-ink">{tab.title}</span>
            <span className="chip chip-warn">交互终端</span>
          </div>
          <span className="flex items-center gap-1.5 text-[12px] text-muted">
            {connected ? '已连接' : connecting ? '连接中…' : '未连接'}
            <span className="text-muted">· SSH</span>
          </span>
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => setMonitorOpen((open) => !open)}
            disabled={!connected}
            title="主机监控"
            aria-label="主机监控"
            className={`icon-btn h-7 w-7 ${monitorOpen ? 'is-active' : ''}`}
          >
            <Gauge size={13} />
          </button>

          <button
            type="button"
            onClick={() => void openTunnelPanel()}
            title="本地端口转发"
            aria-label="本地端口转发"
            className={`icon-btn h-7 w-7 ${tunnelOpen ? 'is-active' : ''}`}
          >
            <Network size={13} />
          </button>

          <button
            type="button"
            onClick={() => {
              setServicesOpen((open) => !open)
              setScriptsOpen(false)
              setDockerOpen(false)
              setDirOpen(false)
            }}
            className={`btn h-7 px-2 text-[12px] ${
              servicesOpen ? 'border border-brand/30 bg-brand-soft text-brand' : 'btn-ghost'
            }`}
          >
            <Server size={12} />
            服务
          </button>

          <button
            type="button"
            onClick={() => {
              setScriptsOpen((open) => !open)
              setServicesOpen(false)
              setDockerOpen(false)
              setDirOpen(false)
            }}
            className={`btn h-7 px-2 text-[12px] ${
              scriptsOpen ? 'border border-brand/30 bg-brand-soft text-brand' : 'btn-ghost'
            }`}
          >
            <Code2 size={12} />
            脚本
          </button>

          <button
            type="button"
            onClick={() => {
              setDockerMounted(true)
              setDockerOpen((open) => !open)
              setScriptsOpen(false)
              setServicesOpen(false)
              setDirOpen(false)
            }}
            className={`btn h-7 px-2 text-[12px] ${
              dockerOpen ? 'border border-brand/30 bg-brand-soft text-brand' : 'btn-ghost'
            }`}
          >
            <Boxes size={12} />
            Docker
          </button>

          <button
            type="button"
            onClick={() => {
              setDirOpen((open) => !open)
              setScriptsOpen(false)
              setServicesOpen(false)
              setDockerOpen(false)
            }}
            title="SFTP 文件管理"
            aria-label="SFTP 文件管理"
            className={`btn h-7 w-7 p-0 ${
              dirOpen ? 'border border-brand/30 bg-brand-soft text-brand' : 'btn-ghost'
            }`}
          >
            <Folder size={12} />
          </button>

          {connected && (
            <button
              type="button"
              onClick={handleDisconnect}
              className="btn btn-ghost h-7 px-2 text-[12px] hover:text-danger"
            >
              断开
            </button>
          )}

          {!connected && (
            <button
              type="button"
              onClick={handleReconnect}
              disabled={connecting}
              className="btn btn-primary h-7 px-2.5 text-[12px]"
            >
              {connecting ? <Loader2 size={12} className="animate-spin" /> : null}
              {connecting ? '连接中…' : '重连'}
            </button>
          )}
        </div>
      </div>

      {connectError && (
        <p className="border-b border-danger/20 bg-danger/10 px-3 py-1.5 text-[12px] text-danger">
          {connectError}
        </p>
      )}
      {!connected && closeReason && !connectError && (
        <p className="border-b border-warn/20 bg-warn/10 px-3 py-1.5 text-[12px] text-warn">
          连接已断开（{closeReason}），终端内容已保留，点击「重连」继续。
        </p>
      )}

      <div className="flex min-h-0 min-w-0 flex-1 overflow-x-auto bg-panel">
        <div className="flex min-w-[160px] flex-1 flex-col">
          <div className={`min-h-0 flex-1 ${scriptsOpen || dockerOpen || servicesOpen ? 'hidden' : ''}`}>
            <SshTerminal
              token={token}
              onReady={(handle) => {
                terminalRef.current = handle
              }}
              onInput={handleInput}
              onResize={handleResize}
            />
          </div>
          <div className={`min-h-0 flex-1 ${scriptsOpen ? '' : 'hidden'}`}>
            <SshScriptsPanel connectionId={tab.connectionId} active={active} />
          </div>
          {servicesOpen && (
            <SshServicesPanel
              connectionId={tab.connectionId}
              connectionName={tab.connectionName}
              active={active && servicesOpen}
            />
          )}
          {dockerMounted && (
            <div className={`min-h-0 flex-1 ${dockerOpen ? '' : 'hidden'}`}>
              <DockerWorkspace
                connectionId={tab.connectionId}
                connectionName={tab.connectionName}
                active={active && dockerOpen}
              />
            </div>
          )}
          {!scriptsOpen && !dockerOpen && !servicesOpen && monitorOpen && sessionId && (
            <SshMonitor sessionId={sessionId} active={active && connected} />
          )}
        </div>

        {dirOpen && !scriptsOpen && !dockerOpen && !servicesOpen && (
          <SshSftpPanel
            sessionId={sessionId}
            homePath={homePath}
            connected={connected}
            sftpAvailable={sftpAvailable}
            onInsertTerminal={(text) => {
              if (!sessionId) return
              window.api.ssh.write({ sessionId, data: text }).catch(() => {})
              terminalRef.current?.focus()
            }}
          />
        )}
      </div>

      {tunnelOpen && createPortal(
        <div className="dialog-backdrop">
          <div className="w-full max-w-[560px] overflow-hidden rounded-2xl border border-line bg-panel shadow-[var(--app-shadow-pop)]">
            <div className="flex items-start justify-between gap-3 border-b border-line px-4 py-3.5">
              <div className="flex items-start gap-3">
                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-brand-soft text-brand">
                  <Network size={17} />
                </span>
                <div>
                  <p className="text-[12px] font-semibold text-ink">本地端口转发</p>
                  <p className="mt-0.5 text-[12px] text-muted">{tab.title} · 仅监听 127.0.0.1</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setTunnelOpen(false)}
                aria-label="关闭"
                className="icon-btn -mr-1 -mt-1 h-7 w-7"
              >
                <X size={14} />
              </button>
            </div>

            <div className="grid grid-cols-[1fr_90px_90px_auto] items-end gap-2 border-b border-line px-4 py-3">
              <label className="block">
                <span className="text-[12px] text-muted">远程主机</span>
                <input
                  value={tunnelHost}
                  onChange={(event) => setTunnelHost(event.target.value)}
                  spellCheck={false}
                  className="field mt-1 h-8 font-mono text-[12px]"
                />
              </label>
              <label className="block">
                <span className="text-[12px] text-muted">远程端口</span>
                <input
                  value={tunnelRemotePort}
                  onChange={(event) => setTunnelRemotePort(event.target.value)}
                  inputMode="numeric"
                  className="field mt-1 h-8 font-mono text-[12px]"
                />
              </label>
              <label className="block">
                <span className="text-[12px] text-muted">本地端口</span>
                <input
                  value={tunnelLocalPort}
                  onChange={(event) => setTunnelLocalPort(event.target.value)}
                  inputMode="numeric"
                  className="field mt-1 h-8 font-mono text-[12px]"
                />
              </label>
              <button
                type="button"
                onClick={() => void handleCreateTunnel()}
                disabled={tunnelBusy}
                className="btn btn-primary h-8"
              >
                {tunnelBusy ? '建立中…' : '建立'}
              </button>
            </div>

            <div className="max-h-56 overflow-y-auto px-4 py-2">
              {tunnelError && <p className="pb-2 text-[12px] text-danger">{tunnelError}</p>}
              {connectionTunnels.length === 0 ? (
                <p className="py-6 text-center text-[12px] text-muted">当前连接暂无隧道</p>
              ) : (
                connectionTunnels.map((tunnel) => (
                  <div
                    key={tunnel.id}
                    className="flex items-center justify-between gap-2 border-b border-line/60 py-2 last:border-b-0"
                  >
                    <span className="min-w-0 truncate font-mono text-[12px] text-ink">
                      127.0.0.1:{tunnel.localPort} → {tunnel.remoteHost}:{tunnel.remotePort}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleCloseTunnel(tunnel.id)}
                      className="btn btn-ghost h-6 shrink-0 px-1.5 text-[12px] hover:text-danger"
                    >
                      断开
                    </button>
                  </div>
                ))
              )}
            </div>

            <p className="border-t border-line bg-panel-soft/40 px-4 py-2 text-[12px] text-muted">
              本地端口填 0 由系统自动分配；应用退出或窗口关闭时隧道自动释放。
            </p>
          </div>
        </div>
      , document.body)}
    </div>
  )
}
