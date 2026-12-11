import { FileText, Loader2, Play, RefreshCw, RotateCw, Server, Square } from 'lucide-react'
import { useState } from 'react'
import type {
  ServiceAction,
  ServiceActionPreview,
  ServiceActionResult,
  ServiceBackend,
  ServiceLogsResult,
  ServiceStatus
} from '@shared/api'

interface SshServicesPanelProps {
  connectionId: string
  connectionName: string
  active: boolean
}

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : '操作失败'
}

const ACTION_LABELS: Record<ServiceAction, string> = {
  start: '启动',
  stop: '停止',
  restart: '重启',
  reload: '重载'
}

const ACTION_ICONS: Record<ServiceAction, typeof Play> = {
  start: Play,
  stop: Square,
  restart: RotateCw,
  reload: RefreshCw
}

export function SshServicesPanel({
  connectionId,
  connectionName,
  active
}: SshServicesPanelProps) {
  const [backend, setBackend] = useState<ServiceBackend>('systemd')
  const [unit, setUnit] = useState('sshd.service')
  const [pattern, setPattern] = useState('sshd')
  const [port, setPort] = useState('22')
  const [logFile, setLogFile] = useState('')
  const [status, setStatus] = useState<ServiceStatus | null>(null)
  const [logs, setLogs] = useState<ServiceLogsResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [preview, setPreview] = useState<ServiceActionPreview | null>(null)
  const [confirmedName, setConfirmedName] = useState('')
  const [result, setResult] = useState<ServiceActionResult | null>(null)

  if (!active) return null

  const query = async () => {
    setBusy(true)
    setError(null)
    setResult(null)
    try {
      const next = await window.api.service.status({
        connectionId,
        unit: unit.trim(),
        backend,
        ...(backend === 'process'
          ? { pattern: pattern.trim() || undefined, port: port ? Number(port) : undefined }
          : {})
      })
      setStatus(next)
    } catch (queryError) {
      setError(toMessage(queryError))
    } finally {
      setBusy(false)
    }
  }

  const loadLogs = async () => {
    setBusy(true)
    setError(null)
    try {
      setLogs(
        await window.api.service.logs({
          connectionId,
          unit: unit.trim(),
          lines: 200,
          ...(logFile.trim() ? { file: logFile.trim() } : {})
        })
      )
    } catch (logError) {
      setError(toMessage(logError))
    } finally {
      setBusy(false)
    }
  }

  const prepare = async (action: ServiceAction) => {
    setBusy(true)
    setError(null)
    setResult(null)
    setConfirmedName('')
    try {
      setPreview(await window.api.service.prepareAction({ connectionId, unit: unit.trim(), action }))
    } catch (prepareError) {
      setError(toMessage(prepareError))
    } finally {
      setBusy(false)
    }
  }

  const execute = async () => {
    if (!preview) return
    setBusy(true)
    setError(null)
    try {
      const next = await window.api.service.executeAction({
        previewId: preview.previewId,
        ...(preview.env === 'prod' ? { confirmedName } : {})
      })
      setResult(next)
      if (next.status) setStatus(next.status)
      setPreview(null)
    } catch (executeError) {
      setError(toMessage(executeError))
    } finally {
      setBusy(false)
    }
  }

  const stateClass =
    status?.state === 'active'
      ? 'text-success'
      : status?.state === 'failed'
        ? 'text-danger'
        : 'text-muted'

  return (
    <div className="min-h-0 flex-1 overflow-auto bg-panel p-3 text-[12px]">
      <div className="mb-2 flex items-center gap-2">
        <Server size={14} className="text-brand" />
        <span className="font-medium text-main">服务状态</span>
        <span className="text-muted">{connectionName}</span>
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <select
          value={backend}
          onChange={(event) => setBackend(event.target.value as ServiceBackend)}
          className="h-7 rounded border border-line bg-panel px-2 text-[12px]"
          aria-label="服务后端"
        >
          <option value="systemd">systemd</option>
          <option value="process">进程/端口</option>
        </select>
        <input
          value={unit}
          onChange={(event) => setUnit(event.target.value)}
          placeholder="服务单元，如 sshd.service"
          className="h-7 w-56 rounded border border-line bg-panel px-2 text-[12px]"
          aria-label="服务单元"
        />
        {backend === 'process' && (
          <>
            <input
              value={pattern}
              onChange={(event) => setPattern(event.target.value)}
              placeholder="进程匹配串"
              className="h-7 w-36 rounded border border-line bg-panel px-2 text-[12px]"
              aria-label="进程匹配串"
            />
            <input
              value={port}
              onChange={(event) => setPort(event.target.value)}
              placeholder="端口"
              className="h-7 w-20 rounded border border-line bg-panel px-2 text-[12px]"
              aria-label="端口"
            />
          </>
        )}
        <button
          type="button"
          onClick={() => void query()}
          disabled={busy}
          className="btn btn-primary h-7 px-2.5 text-[12px]"
        >
          {busy ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
          查询
        </button>
        <button
          type="button"
          onClick={() => void loadLogs()}
          disabled={busy}
          className="btn btn-ghost h-7 px-2.5 text-[12px]"
        >
          <FileText size={12} />
          日志
        </button>
        <input
          value={logFile}
          onChange={(event) => setLogFile(event.target.value)}
          placeholder="可选日志文件：/var/log/..."
          className="h-7 w-52 rounded border border-line bg-panel px-2 text-[12px]"
          aria-label="日志文件"
        />
      </div>

      {error && (
        <p className="mb-2 rounded border border-danger/20 bg-danger/10 px-2 py-1.5 text-danger">
          {error}
        </p>
      )}
      {result && (
        <p
          className={`mb-2 rounded border px-2 py-1.5 ${
            result.ok
              ? 'border-success/20 bg-success/10 text-success'
              : 'border-warn/20 bg-warn/10 text-warn'
          }`}
        >
          {result.message}
        </p>
      )}

      {status && (
        <div className="mb-3 rounded border border-line bg-canvas p-2.5">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <span>
              状态：<span className={stateClass}>{status.state}</span>
              {status.subState ? ` / ${status.subState}` : ''}
            </span>
            <span>PID：{status.mainPid ?? '—'}</span>
            <span>端口：{status.ports.length > 0 ? status.ports.join(', ') : '—'}</span>
            <span>单元文件：{status.unitFileState || '—'}</span>
            <span className="text-muted">{new Date(status.checkedAt).toLocaleTimeString()}</span>
          </div>
          {status.processes.length > 0 && (
            <div className="mt-2 max-h-32 overflow-auto rounded border border-line">
              <table className="w-full text-left">
                <thead className="bg-panel text-muted">
                  <tr>
                    <th className="px-2 py-1 font-normal">PID</th>
                    <th className="px-2 py-1 font-normal">用户</th>
                    <th className="px-2 py-1 font-normal">命令</th>
                  </tr>
                </thead>
                <tbody>
                  {status.processes.map((item) => (
                    <tr key={item.pid} className="border-t border-line">
                      <td className="px-2 py-1">{item.pid}</td>
                      <td className="px-2 py-1">{item.user}</td>
                      <td className="max-w-[520px] truncate px-2 py-1" title={item.command}>
                        {item.command}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {status.detail && (
            <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap rounded bg-panel p-2 text-[11px] text-muted">
              {status.detail}
            </pre>
          )}
        </div>
      )}

      <div className="mb-3 flex flex-wrap items-center gap-2">
        {(Object.keys(ACTION_LABELS) as ServiceAction[]).map((action) => {
          const Icon = ACTION_ICONS[action]
          return (
            <button
              key={action}
              type="button"
              onClick={() => void prepare(action)}
              disabled={busy || backend === 'process' || !unit.trim()}
              title={backend === 'process' ? '进程后端暂不支持启停' : `预览${ACTION_LABELS[action]}`}
              className="btn btn-ghost h-7 px-2.5 text-[12px]"
            >
              <Icon size={12} />
              {ACTION_LABELS[action]}
            </button>
          )
        })}
        {backend === 'process' && (
          <span className="text-muted">进程/端口后端首期只读，不支持启停。</span>
        )}
      </div>

      {preview && (
        <div className="mb-3 rounded border border-brand/30 bg-brand-soft/40 p-2.5">
          <p className="font-medium text-main">
            确认{ACTION_LABELS[preview.action]}：{preview.unit}
          </p>
          <p className="mt-1 text-muted">
            目标 {preview.connectionName} · 当前状态 {preview.currentState} · 预览 60 秒内有效
          </p>
          {preview.env === 'prod' && (
            <input
              value={confirmedName}
              onChange={(event) => setConfirmedName(event.target.value)}
              placeholder={`生产连接需输入连接名：${preview.connectionName}`}
              className="mt-2 h-7 w-full rounded border border-line bg-panel px-2 text-[12px]"
              aria-label="生产连接名确认"
            />
          )}
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              onClick={() => void execute()}
              disabled={busy || (preview.env === 'prod' && confirmedName !== preview.connectionName)}
              className="btn btn-primary h-7 px-2.5 text-[12px]"
            >
              {busy ? <Loader2 size={12} className="animate-spin" /> : null}
              确认执行
            </button>
            <button
              type="button"
              onClick={() => setPreview(null)}
              className="btn btn-ghost h-7 px-2.5 text-[12px]"
            >
              取消
            </button>
          </div>
        </div>
      )}

      {logs && (
        <div className="rounded border border-line bg-canvas">
          <div className="flex items-center gap-2 border-b border-line px-2 py-1.5 text-muted">
            <FileText size={12} />
            日志（{logs.source}）{logs.truncated ? ' · 已截断' : ''}
          </div>
          <pre className="max-h-64 overflow-auto whitespace-pre-wrap p-2 text-[11px]">
            {logs.text || '（无日志）'}
          </pre>
        </div>
      )}
    </div>
  )
}
