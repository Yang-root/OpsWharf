import { useEffect, useState } from 'react'
import type { SshMetrics } from '@shared/api'
import { useSshStatusStore } from '../../stores/ssh-status.store'

interface AppInfo {
  name: string
  version: string
  platform: string
}

function formatBytes(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let size = value
  let index = 0
  while (size >= 1024 && index < units.length - 1) {
    size /= 1024
    index += 1
  }
  return `${size >= 10 ? size.toFixed(0) : size.toFixed(1)}${units[index]}`
}

function formatPair(used: number | null, total: number | null): string {
  if (used === null || total === null) return '—'
  return `${formatBytes(used)} / ${formatBytes(total)}`
}

function formatLoad(metrics: SshMetrics | null): string {
  if (!metrics || metrics.load1 === null) return '—'
  return metrics.load1.toFixed(2)
}

function formatUptime(seconds: number | null): string {
  if (seconds === null) return '—'
  const days = Math.floor(seconds / 86400)
  const hours = Math.floor((seconds % 86400) / 3600)
  return days > 0 ? `${days}d ${hours}h` : `${hours}h`
}

export function StatusBar() {
  const [info, setInfo] = useState<AppInfo | null>(null)
  const host = useSshStatusStore((s) => s.host)
  const connected = useSshStatusStore((s) => s.connected)
  const metrics = useSshStatusStore((s) => s.metrics)

  useEffect(() => {
    let alive = true
    window.api.app
      .getInfo()
      .then((value) => {
        if (alive) setInfo(value)
      })
      .catch(() => {
        if (alive) setInfo(null)
      })
    return () => {
      alive = false
    }
  }, [])

  return (
    <footer className="flex h-6 shrink-0 items-center gap-3 border-t border-line bg-panel px-3 text-[12px] text-muted">
      {host ? (
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex min-w-0 items-center gap-1.5">
            <span
              className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                connected ? 'bg-success' : 'bg-muted/50'
              }`}
            />
            <span className="max-w-48 truncate font-medium text-ink">{host}</span>
            <span className="shrink-0">{connected ? '已连接' : '未连接'}</span>
          </span>
          <span className="h-3 w-px shrink-0 bg-line" />
          <span className="hidden shrink-0 sm:inline">负载 {formatLoad(metrics)}</span>
          <span className="hidden shrink-0 md:inline">
            内存 {formatPair(metrics?.memoryUsed ?? null, metrics?.memoryTotal ?? null)}
          </span>
          <span className="hidden shrink-0 lg:inline">
            磁盘 {formatPair(metrics?.diskUsed ?? null, metrics?.diskTotal ?? null)}
          </span>
          <span className="hidden shrink-0 xl:inline">运行 {formatUptime(metrics?.uptimeSeconds ?? null)}</span>
        </div>
      ) : (
        <span className="flex items-center gap-1.5">
          <span className="h-1.5 w-1.5 rounded-full bg-success" />
          应用就绪
          <span className="text-muted">· 本地直连</span>
        </span>
      )}

      <span className="ml-auto hidden shrink-0 items-center gap-1.5 lg:flex">
        <span className="kbd">Ctrl K</span>
        命令面板
      </span>
      <span className="h-3 w-px shrink-0 bg-line" />
      <span className="shrink-0 font-mono text-muted">
        {info ? `OpsWharf v${info.version} · ${info.platform}` : '—'}
      </span>
    </footer>
  )
}
