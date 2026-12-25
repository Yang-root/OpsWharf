import { Cpu, HardDrive, MemoryStick, Monitor, Network } from 'lucide-react'
import type {
  ServerHealthSection,
  ServerHealthSnapshot,
  ServerHealthTrendPoint
} from '@shared/api'
import { formatBps, formatBytes, formatMiB, formatPercent } from './format'

function MiniSparkline({
  values,
  color,
  label
}: {
  values: (number | null)[]
  color: string
  label: string
}) {
  const width = 140
  const height = 28
  const numeric = values.filter((v): v is number => v !== null && Number.isFinite(v))
  if (numeric.length < 2) {
    return (
      <div className="mt-2 flex h-7 items-center text-[11px] text-muted/70">
        采样不足 2 点，暂无迷你趋势
      </div>
    )
  }

  const ceiling = Math.max(1, ...numeric)
  const step = width / Math.max(1, values.length - 1)
  // 空值处断开，绝不伪造 0 值连线
  const segments: string[] = []
  let current: string[] = []
  values.forEach((v, idx) => {
    if (v === null || !Number.isFinite(v)) {
      if (current.length >= 2) segments.push(current.join(' '))
      current = []
      return
    }
    const x = idx * step
    const y = height - (Math.min(v, ceiling) / ceiling) * (height - 4) - 2
    current.push(`${x.toFixed(1)},${y.toFixed(1)}`)
  })
  if (current.length >= 2) segments.push(current.join(' '))

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="mt-2 h-7 w-full"
      role="img"
      aria-label={`${label} 迷你趋势`}
      preserveAspectRatio="none"
    >
      {segments.map((pts, i) => (
        <polyline
          key={i}
          points={pts}
          fill="none"
          stroke={color}
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
      ))}
    </svg>
  )
}

interface OverviewCardProps {
  title: string
  primary: string
  secondary: string
  badge?: { text: string; className: string }
  icon: React.ReactNode
  toneClass: string
  sparkValues: (number | null)[]
  sparkColor: string
  section: ServerHealthSection
  onDrillDown: (section: ServerHealthSection) => void
}

function OverviewCard({
  title,
  primary,
  secondary,
  badge,
  icon,
  toneClass,
  sparkValues,
  sparkColor,
  section,
  onDrillDown
}: OverviewCardProps) {
  return (
    <button
      type="button"
      onClick={() => onDrillDown(section)}
      data-overview-card={section}
      className="card surface-hover group flex min-w-0 cursor-pointer flex-col p-4 text-left outline-none focus-visible:ring-2 focus-visible:ring-brand/60"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className={`grid h-8 w-8 shrink-0 place-items-center rounded-xl ${toneClass}`}>
            {icon}
          </span>
          <span className="truncate text-[13px] font-medium text-muted">{title}</span>
        </div>
        {badge && <span className={`chip shrink-0 ${badge.className}`}>{badge.text}</span>}
      </div>

      <div className="mt-3 truncate font-mono text-[22px] font-semibold tracking-tight text-ink tabular-nums">
        {primary}
      </div>
      <div className="mt-1 truncate text-[12px] text-muted">{secondary}</div>

      <MiniSparkline values={sparkValues} color={sparkColor} label={title} />
    </button>
  )
}

export function ServerHealthOverviewCards({
  snapshot,
  points,
  onDrillDown
}: {
  snapshot: ServerHealthSnapshot
  points: ServerHealthTrendPoint[]
  onDrillDown: (section: ServerHealthSection) => void
}) {
  const cpu = snapshot.cpu
  const gpu = snapshot.gpu
  const mem = snapshot.memory
  const disk = snapshot.disk
  const net = snapshot.network

  const cpuPrimary =
    cpu?.usagePercent !== null && cpu?.usagePercent !== undefined
      ? formatPercent(cpu.usagePercent, 1)
      : cpu?.load1 !== null && cpu?.load1 !== undefined
        ? `负载 ${cpu.load1.toFixed(2)}`
        : '—'
  const cpuSecondary = `负载 ${cpu?.load1 ?? '—'} / ${cpu?.load5 ?? '—'} / ${cpu?.load15 ?? '—'} · ${cpu?.logicalCores ?? '—'} 核`

  let gpuPrimary = '—'
  let gpuSecondary = gpu?.reason ?? '未采集'
  let gpuBadge: { text: string; className: string } | undefined
  if (gpu) {
    if (gpu.status === 'available' && gpu.count > 0) {
      const maxUtil = Math.max(...gpu.gpus.map((g) => g.utilizationGpuPercent ?? -1))
      const maxTemp = Math.max(...gpu.gpus.map((g) => g.temperatureC ?? -1))
      const totalUsed = gpu.gpus.reduce((sum, g) => sum + (g.memoryUsedMiB ?? 0), 0)
      const totalCap = gpu.gpus.reduce((sum, g) => sum + (g.memoryTotalMiB ?? 0), 0)
      gpuPrimary = maxUtil >= 0 ? formatPercent(maxUtil, 0) : `${gpu.count} 卡`
      gpuSecondary = `显存 ${formatMiB(totalUsed)} / ${formatMiB(totalCap)}${maxTemp >= 0 ? ` · ${maxTemp.toFixed(0)}℃` : ''}`
      gpuBadge = { text: `${gpu.count} 卡`, className: maxTemp >= 82 ? 'chip-warn' : 'chip-success' }
    } else if (gpu.status === 'no_gpu') {
      gpuPrimary = '无独立 GPU'
      gpuBadge = { text: '无卡', className: '' }
    } else if (gpu.status === 'driver_missing') {
      gpuPrimary = '缺少驱动'
      gpuBadge = { text: '待处理', className: 'chip-warn' }
    } else if (gpu.status === 'permission_denied') {
      gpuPrimary = '权限不足'
      gpuBadge = { text: '受限', className: 'chip-warn' }
    } else {
      gpuPrimary = '探测失败'
      gpuBadge = { text: '失败', className: 'chip-danger' }
    }
  }

  const memPrimary = formatPercent(mem?.usedPercent, 1)
  const memSecondary = `${formatBytes(mem?.usedBytes)} / ${formatBytes(mem?.totalBytes)} · Swap ${formatPercent(mem?.swapUsedPercent, 0)}`
  const oomCount = mem?.oomKillCount ?? 0

  const diskPrimary =
    disk?.maxUsedPercent !== null && disk?.maxUsedPercent !== undefined
      ? formatPercent(disk.maxUsedPercent, 1)
      : '—'
  const inodeText =
    disk?.maxInodeUsedPercent !== null && disk?.maxInodeUsedPercent !== undefined
      ? `Inode 峰值 ${formatPercent(disk.maxInodeUsedPercent, 0)} (${disk.maxInodeMount ?? '/'})`
      : 'Inode —'
  const diskSecondary = `${disk?.maxUsedMount ?? '挂载点 —'} · ${inodeText}`
  const hasRo = disk?.mounts.some((m) => m.mountState === 'ro') ?? false

  const netTotal =
    net && (net.totalRxBytesPerSec !== null || net.totalTxBytesPerSec !== null)
      ? (net.totalRxBytesPerSec ?? 0) + (net.totalTxBytesPerSec ?? 0)
      : null
  const netPrimary = netTotal !== null ? formatBps(netTotal) : '—'
  const netSecondary = `↓ ${formatBps(net?.totalRxBytesPerSec)} · ↑ ${formatBps(net?.totalTxBytesPerSec)} · ESTAB ${net?.connections.established ?? '—'}`

  return (
    <section
      aria-label="服务器状态总览卡片"
      className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-5"
    >
      <OverviewCard
        title="CPU & 负载"
        primary={cpuPrimary}
        secondary={cpuSecondary}
        badge={
          cpu?.loadPerCpu !== null && cpu?.loadPerCpu !== undefined && cpu.loadPerCpu >= 1.2
            ? { text: `每核 ${cpu.loadPerCpu.toFixed(2)}`, className: cpu.loadPerCpu >= 2 ? 'chip-danger' : 'chip-warn' }
            : undefined
        }
        icon={<Cpu size={15} />}
        toneClass="tone-blue"
        sparkValues={points.map((p) => p.cpuUsagePercent ?? p.load1)}
        sparkColor="var(--app-brand)"
        section="cpu"
        onDrillDown={onDrillDown}
      />

      <OverviewCard
        title="GPU 状态"
        primary={gpuPrimary}
        secondary={gpuSecondary}
        badge={gpuBadge}
        icon={<Monitor size={15} />}
        toneClass="tone-violet"
        sparkValues={gpu?.status === 'available' ? points.map((p) => p.gpuMaxUtilPercent) : []}
        sparkColor="var(--app-info)"
        section="gpu"
        onDrillDown={onDrillDown}
      />

      <OverviewCard
        title="内存 & Swap"
        primary={memPrimary}
        secondary={memSecondary}
        badge={
          oomCount > 0
            ? { text: `OOM ${oomCount}`, className: 'chip-danger' }
            : (mem?.usedPercent ?? 0) >= 85
              ? { text: '偏高', className: 'chip-warn' }
              : undefined
        }
        icon={<MemoryStick size={15} />}
        toneClass="tone-amber"
        sparkValues={points.map((p) => p.memoryUsedPercent)}
        sparkColor="var(--app-warn)"
        section="memory"
        onDrillDown={onDrillDown}
      />

      <OverviewCard
        title="磁盘 & Inode"
        primary={diskPrimary}
        secondary={diskSecondary}
        badge={
          hasRo
            ? { text: 'RO 挂载', className: 'chip-danger' }
            : (disk?.maxInodeUsedPercent ?? 0) >= 85
              ? { text: `Inode ${formatPercent(disk?.maxInodeUsedPercent, 0)}`, className: 'chip-warn' }
              : (disk?.maxUsedPercent ?? 0) >= 85
                ? { text: '容量偏高', className: 'chip-warn' }
                : undefined
        }
        icon={<HardDrive size={15} />}
        toneClass="tone-rose"
        sparkValues={points.map((p) => p.diskMaxUsedPercent)}
        sparkColor="var(--app-danger)"
        section="disk"
        onDrillDown={onDrillDown}
      />

      <OverviewCard
        title="网络流量"
        primary={netPrimary}
        secondary={netSecondary}
        badge={
          (net?.tcpStats.retransRatePercent ?? 0) >= 2
            ? { text: `重传 ${net?.tcpStats.retransRatePercent?.toFixed(1)}%`, className: 'chip-warn' }
            : undefined
        }
        icon={<Network size={15} />}
        toneClass="tone-teal"
        sparkValues={points.map((p) =>
          p.netRxBps === null && p.netTxBps === null ? null : (p.netRxBps ?? 0) + (p.netTxBps ?? 0)
        )}
        sparkColor="var(--app-success)"
        section="network"
        onDrillDown={onDrillDown}
      />
    </section>
  )
}
