import type { SshMetrics } from './api'

export function nonnegative(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

export function hostPercent(used: unknown, total: unknown): number | null {
  const n = nonnegative(used)
  const d = nonnegative(total)
  if (n === null || !d || n > d) return null
  return (n / d) * 100
}

export function coreCount(value: unknown): number | null {
  const n = nonnegative(value)
  return n && Number.isSafeInteger(n) ? n : null
}

/** 只在展示时舍入。告警、诊断和清单均使用原始比值判断阈值。 */
export function hostIndicators(metrics: Partial<SshMetrics>) {
  const load1 = nonnegative(metrics.load1)
  const cores = coreCount(metrics.cpuCount)
  return {
    load1,
    loadPerCpu: load1 !== null && cores ? load1 / cores : null,
    memoryPercent: hostPercent(metrics.memoryUsed, metrics.memoryTotal),
    diskPercent: hostPercent(metrics.diskUsed, metrics.diskTotal),
    hostUptimeSeconds: nonnegative(metrics.uptimeSeconds)
  }
}

export function missingHostIndicators(metrics: Partial<SshMetrics>): string | undefined {
  const data = hostIndicators(metrics)
  const missing = []
  if (data.loadPerCpu === null) missing.push('每核负载')
  if (data.memoryPercent === null) missing.push('内存使用率')
  if (data.diskPercent === null) missing.push('磁盘使用率')
  return missing.length ? '缺少有效指标：' + missing.join('、') : undefined
}

export function displayPercent(value: number | null, digits = 1): string {
  return value === null ? '—' : value.toFixed(digits) + '%'
}

export function hostSummary(metrics: Partial<SshMetrics>): string {
  const data = hostIndicators(metrics)
  return '负载 ' + (data.load1 ?? '—') + '，内存 ' + displayPercent(data.memoryPercent, 0)
}

function formatBytes(value: number | null): string {
  if (value === null || nonnegative(value) === null) return '—'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let size = value
  let unit = 0
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024
    unit += 1
  }
  return `${size.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`
}

function formatDuration(seconds: number | null): string {
  if (seconds === null || seconds < 0) return '—'
  const days = Math.floor(seconds / 86400)
  const hours = Math.floor((seconds % 86400) / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  if (days > 0) return `${days} 天 ${hours} 小时`
  if (hours > 0) return `${hours} 小时 ${minutes} 分钟`
  return `${minutes} 分钟`
}

export function hostMetricRows(metrics: SshMetrics): string[][] {
  const values = hostIndicators(metrics)
  const bytes = (used: number | null, total: number | null, percent: number | null) =>
    formatBytes(used) + ' / ' + formatBytes(total) + '（' + displayPercent(percent) + '）'
  return [
    ['负载 (1/5/15m)', [metrics.load1, metrics.load5, metrics.load15].map(n => nonnegative(n) ?? '—').join(' / ')],
    ['CPU 核数', String(coreCount(metrics.cpuCount) ?? '—')],
    ['每核负载', values.loadPerCpu?.toFixed(2) ?? '—'],
    ['内存', bytes(metrics.memoryUsed, metrics.memoryTotal, values.memoryPercent)],
    ['磁盘', bytes(metrics.diskUsed, metrics.diskTotal, values.diskPercent)],
    ['运行时长', formatDuration(values.hostUptimeSeconds)],
    ['累计流量', '接收 ' + formatBytes(metrics.netRxBytes) + ' · 发送 ' + formatBytes(metrics.netTxBytes)]
  ]
}
