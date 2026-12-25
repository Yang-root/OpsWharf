import { useState, type RefObject } from 'react'
import {
  AlertTriangle,
  Cpu,
  HardDrive,
  ListTree,
  MemoryStick,
  Monitor,
  Network
} from 'lucide-react'
import type {
  ServerHealthProcessItem,
  ServerHealthSection,
  ServerHealthSnapshot
} from '@shared/api'
import { SegmentedControl, type SegmentedOption } from '../ui/SegmentedControl'
import { formatBps, formatBytes, formatMiB, formatPercent, formatUptime } from './format'

const SECTION_OPTIONS: SegmentedOption[] = [
  { id: 'all', label: '全部' },
  { id: 'cpu', label: 'CPU' },
  { id: 'gpu', label: 'GPU' },
  { id: 'memory', label: '内存' },
  { id: 'disk', label: '磁盘' },
  { id: 'network', label: '网络' },
  { id: 'process', label: '进程' }
]

const PROC_SORT_OPTIONS: SegmentedOption[] = [
  { id: 'cpu', label: 'CPU Top' },
  { id: 'mem', label: '内存 Top' }
]

function MeterBar({
  percent,
  dangerAt = 90,
  warnAt = 80
}: {
  percent: number | null | undefined
  dangerAt?: number
  warnAt?: number
}) {
  const val = percent !== null && percent !== undefined && Number.isFinite(percent)
    ? Math.max(0, Math.min(100, percent))
    : 0
  const barColor =
    val >= dangerAt
      ? 'bg-danger'
      : val >= warnAt
        ? 'bg-warn'
        : 'bg-brand'
  return (
    <div className="h-2 w-full overflow-hidden rounded-full bg-panel-soft">
      <div
        className={`h-full rounded-full transition-[width] duration-300 ${barColor}`}
        style={{ width: `${val}%` }}
      />
    </div>
  )
}

function MetaTile({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-2xl bg-panel-soft/75 px-3 py-2">
      <div className="text-[11px] text-muted">{label}</div>
      <div className="mt-0.5 truncate font-mono text-[12.5px] font-medium text-ink" title={value}>
        {value}
      </div>
    </div>
  )
}

function ProcessTable({ rows }: { rows: ServerHealthProcessItem[] }) {
  if (rows.length === 0) {
    return <p className="py-3 text-[12px] text-muted">暂无进程数据</p>
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[460px] text-left text-[12px]">
        <thead className="border-b border-line text-[11px] text-muted">
          <tr>
            <th className="py-2 pr-2 font-medium">PID</th>
            <th className="py-2 pr-2 font-medium">用户</th>
            <th className="py-2 pr-2 font-medium">状态</th>
            <th className="py-2 pr-2 font-medium">CPU</th>
            <th className="py-2 pr-2 font-medium">内存</th>
            <th className="py-2 pr-2 font-medium">RSS</th>
            <th className="py-2 font-medium">进程名（comm）</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line/60 font-mono tabular-nums">
          {rows.map((p) => (
            <tr key={`${p.pid}-${p.comm}`}>
              <td className="py-1.5 pr-2 text-muted">{p.pid}</td>
              <td className="py-1.5 pr-2 text-ink/85">{p.user}</td>
              <td className="py-1.5 pr-2 text-muted">{p.state}</td>
              <td className="py-1.5 pr-2 text-ink">{formatPercent(p.cpuPercent, 1)}</td>
              <td className="py-1.5 pr-2 text-ink">{formatPercent(p.memPercent, 1)}</td>
              <td className="py-1.5 pr-2 text-ink/85">{formatBytes(p.rssBytes)}</td>
              <td className="py-1.5 font-sans text-ink">{p.comm}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function ServerHealthDetailSections({
  snapshot,
  activeSection,
  onSectionChange,
  sectionRefs
}: {
  snapshot: ServerHealthSnapshot
  activeSection: 'all' | ServerHealthSection
  onSectionChange: (section: 'all' | ServerHealthSection) => void
  sectionRefs: Record<ServerHealthSection, RefObject<HTMLElement | null>>
}) {
  const [expandCores, setExpandCores] = useState(false)
  const [procSort, setProcSort] = useState<'cpu' | 'mem'>('cpu')

  const show = (sec: ServerHealthSection) => activeSection === 'all' || activeSection === sec
  const cpu = snapshot.cpu
  const gpu = snapshot.gpu
  const mem = snapshot.memory
  const disk = snapshot.disk
  const net = snapshot.network
  const proc = snapshot.process

  return (
    <div className="min-w-0 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-[15px] font-semibold text-ink">分项详情</h2>
        <div className="max-w-full overflow-x-auto">
          <SegmentedControl
            aria-label="分项详情筛选"
            size="sm"
            value={activeSection}
            onChange={(v) => onSectionChange(v as 'all' | ServerHealthSection)}
            options={SECTION_OPTIONS}
          />
        </div>
      </div>

      {show('cpu') && (
        <section
          ref={sectionRefs.cpu}
          data-section="cpu"
          aria-label="CPU 与系统详情"
          className="card min-w-0 overflow-hidden p-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="tone-blue grid h-8 w-8 place-items-center rounded-xl">
                <Cpu size={15} />
              </span>
              <div>
                <h3 className="text-[14px] font-semibold text-ink">CPU / 系统</h3>
                <p className="text-[12px] text-muted">
                  {cpu?.modelName ?? '型号未知'} · {cpu?.osPrettyName ?? 'Linux'}
                </p>
              </div>
            </div>
            {cpu?.timeSync.synced !== null && cpu?.timeSync.synced !== undefined && (
              <span className={`chip ${cpu.timeSync.synced ? 'chip-success' : 'chip-warn'}`}>
                NTP {cpu.timeSync.synced ? '已同步' : '未同步'}
              </span>
            )}
          </div>

          {cpu ? (
            <div className="mt-4 space-y-4">
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                <MetaTile label="物理 / 逻辑核" value={`${cpu.physicalCores ?? '—'} / ${cpu.logicalCores ?? '—'}`} />
                <MetaTile label="总使用率" value={formatPercent(cpu.usagePercent, 1)} />
                <MetaTile label="负载 (1/5/15m)" value={`${cpu.load1 ?? '—'} / ${cpu.load5 ?? '—'} / ${cpu.load15 ?? '—'}`} />
                <MetaTile label="运行时长" value={formatUptime(cpu.uptimeSeconds)} />
                <MetaTile label="内核 / 架构" value={`${cpu.kernelRelease ?? '—'} (${cpu.arch ?? '—'})`} />
                <MetaTile label="主机名" value={cpu.hostname ?? '—'} />
                <MetaTile
                  label="使用率拆分"
                  value={`usr ${formatPercent(cpu.userPercent, 0)} · sys ${formatPercent(cpu.systemPercent, 0)} · io ${formatPercent(cpu.iowaitPercent, 0)}`}
                />
                <MetaTile
                  label="时间同步"
                  value={
                    cpu.timeSync.source
                      ? `${cpu.timeSync.source}${cpu.timeSync.offsetMs !== null ? ` (${cpu.timeSync.offsetMs}ms)` : ''}`
                      : cpu.timeSync.reason ?? '未知'
                  }
                />
              </div>

              {cpu.perCorePercent.length > 0 && (
                <div>
                  <div className="mb-2 flex items-center justify-between">
                    <span className="text-[12px] font-medium text-muted">
                      单核使用率（{cpu.perCorePercent.length} 核{cpu.perCoreTruncated ? '，已截断展示' : ''}）
                    </span>
                    {cpu.perCorePercent.length > 16 && (
                      <button
                        type="button"
                        onClick={() => setExpandCores((v) => !v)}
                        className="btn btn-ghost h-6 px-2 text-[11.5px] text-brand"
                      >
                        {expandCores ? '收起' : `展开全部 ${cpu.perCorePercent.length} 核`}
                      </button>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-8">
                    {(expandCores ? cpu.perCorePercent : cpu.perCorePercent.slice(0, 16)).map(
                      (pct, idx) => (
                        <div key={idx} className="rounded-xl bg-panel-soft/75 px-2.5 py-1.5">
                          <div className="flex justify-between font-mono text-[11px]">
                            <span className="text-muted">C{idx}</span>
                            <span className="text-ink">{pct.toFixed(0)}%</span>
                          </div>
                          <div className="mt-1">
                            <MeterBar percent={pct} />
                          </div>
                        </div>
                      )
                    )}
                  </div>
                </div>
              )}

              {cpu.topCpuProcesses.length > 0 && (
                <div>
                  <h4 className="mb-1.5 text-[12px] font-medium text-muted">CPU Top 进程</h4>
                  <ProcessTable rows={cpu.topCpuProcesses} />
                </div>
              )}
            </div>
          ) : (
            <p className="mt-3 text-[12px] text-muted">未采集 CPU 与系统数据。</p>
          )}
        </section>
      )}

      {show('gpu') && (
        <section
          ref={sectionRefs.gpu}
          data-section="gpu"
          aria-label="GPU 状态详情"
          className="card min-w-0 overflow-hidden p-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="tone-violet grid h-8 w-8 place-items-center rounded-xl">
                <Monitor size={15} />
              </span>
              <div>
                <h3 className="text-[14px] font-semibold text-ink">GPU / 加速器</h3>
                <p className="text-[12px] text-muted">
                  {gpu?.status === 'available'
                    ? `驱动 ${gpu.driverVersion ?? '—'} · CUDA ${gpu.cudaVersion ?? '—'} · 共 ${gpu.count} 卡`
                    : gpu?.reason ?? '未采集 GPU 状态'}
                </p>
              </div>
            </div>
            {gpu && (
              <span
                className={`chip ${
                  gpu.status === 'available'
                    ? 'chip-success'
                    : gpu.status === 'no_gpu'
                      ? ''
                      : gpu.status === 'error'
                        ? 'chip-danger'
                        : 'chip-warn'
                }`}
              >
                {gpu.status === 'available'
                  ? '已就绪'
                  : gpu.status === 'no_gpu'
                    ? '无独立 GPU'
                    : gpu.status === 'driver_missing'
                      ? '缺少驱动'
                      : gpu.status === 'permission_denied'
                        ? '权限受限'
                        : '探测失败'}
              </span>
            )}
          </div>

          {gpu?.status === 'available' && gpu.gpus.length > 0 ? (
            <div className="mt-4 space-y-4">
              <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                {gpu.gpus.map((card) => (
                  <div
                    key={card.index}
                    className="rounded-2xl border border-line bg-panel-soft/55 p-3.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-[13px] font-semibold text-ink">
                        GPU #{card.index} · {card.name}
                      </span>
                      <span className="chip font-mono">{card.pstate ?? 'P—'}</span>
                    </div>
                    <div className="mt-3 space-y-2 text-[12px]">
                      <div>
                        <div className="mb-1 flex justify-between text-muted">
                          <span>计算利用率</span>
                          <span className="font-mono text-ink">
                            {formatPercent(card.utilizationGpuPercent, 0)}
                          </span>
                        </div>
                        <MeterBar percent={card.utilizationGpuPercent} />
                      </div>
                      <div>
                        <div className="mb-1 flex justify-between text-muted">
                          <span>显存占用</span>
                          <span className="font-mono text-ink">
                            {formatMiB(card.memoryUsedMiB)} / {formatMiB(card.memoryTotalMiB)} (
                            {formatPercent(card.memoryUsedPercent, 1)})
                          </span>
                        </div>
                        <MeterBar percent={card.memoryUsedPercent} warnAt={85} dangerAt={92} />
                      </div>
                      <div className="grid grid-cols-3 gap-2 pt-1 font-mono text-[11.5px]">
                        <div className="rounded-xl bg-panel px-2.5 py-1.5">
                          <span className="block text-[10.5px] text-muted">温度</span>
                          <span className="text-ink">
                            {card.temperatureC !== null ? `${card.temperatureC.toFixed(0)}℃` : '—'}
                          </span>
                        </div>
                        <div className="rounded-xl bg-panel px-2.5 py-1.5">
                          <span className="block text-[10.5px] text-muted">功耗</span>
                          <span className="text-ink">
                            {card.powerDrawW !== null
                              ? `${card.powerDrawW.toFixed(0)}/${card.powerLimitW?.toFixed(0) ?? '—'}W`
                              : '—'}
                          </span>
                        </div>
                        <div className="rounded-xl bg-panel px-2.5 py-1.5">
                          <span className="block text-[10.5px] text-muted">风扇 / ECC</span>
                          <span className="text-ink">
                            {card.fanSpeedPercent !== null ? `${card.fanSpeedPercent.toFixed(0)}%` : '—'} ·{' '}
                            {card.eccMode ?? '—'}
                          </span>
                        </div>
                      </div>
                      {card.healthAlerts.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 pt-1">
                          {card.healthAlerts.map((alert) => (
                            <span key={alert} className="chip chip-danger">
                              {alert}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>

              {gpu.processes.length > 0 && (
                <div>
                  <h4 className="mb-1.5 text-[12px] font-medium text-muted">GPU 计算占用进程</h4>
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[360px] text-left text-[12px]">
                      <thead className="border-b border-line text-[11px] text-muted">
                        <tr>
                          <th className="py-1.5 pr-2 font-medium">GPU</th>
                          <th className="py-1.5 pr-2 font-medium">PID</th>
                          <th className="py-1.5 pr-2 font-medium">显存占用</th>
                          <th className="py-1.5 font-medium">进程名</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-line/60 font-mono tabular-nums">
                        {gpu.processes.map((gp, idx) => (
                          <tr key={`${gp.pid}-${idx}`}>
                            <td className="py-1.5 pr-2 text-muted">
                              {gp.gpuIndex !== null ? `#${gp.gpuIndex}` : '—'}
                            </td>
                            <td className="py-1.5 pr-2 text-ink">{gp.pid}</td>
                            <td className="py-1.5 pr-2 text-ink">{formatMiB(gp.usedMemoryMiB)}</td>
                            <td className="py-1.5 font-sans text-ink">{gp.processName}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="mt-3 rounded-2xl bg-panel-soft/75 p-4 text-[12px]">
              <p className="font-medium text-ink">{gpu?.reason ?? '本次未采集 GPU 数据'}</p>
              {gpu && gpu.suggestions.length > 0 && (
                <ul className="mt-2 space-y-1 text-muted">
                  {gpu.suggestions.map((tip, idx) => (
                    <li key={idx}>· {tip}</li>
                  ))}
                </ul>
              )}
              <p className="mt-2 text-[11.5px] text-muted">
                注：监测面板保持全只读且不编造数据；如需安装驱动或修复环境，请通过「让 Agent 分析」走受控审批或人工处理。
              </p>
            </div>
          )}
        </section>
      )}

      {show('memory') && (
        <section
          ref={sectionRefs.memory}
          data-section="memory"
          aria-label="内存与 Swap 详情"
          className="card min-w-0 overflow-hidden p-5"
        >
          <div className="flex items-center gap-2">
            <span className="tone-amber grid h-8 w-8 place-items-center rounded-xl">
              <MemoryStick size={15} />
            </span>
            <div>
              <h3 className="text-[14px] font-semibold text-ink">内存 / Swap</h3>
              <p className="text-[12px] text-muted">
                物理内存与交换分区使用、缓存/缓冲与近期内核 OOM 记录
              </p>
            </div>
          </div>

          {mem ? (
            <div className="mt-4 space-y-4">
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <div className="rounded-2xl bg-panel-soft/75 p-3.5">
                  <div className="mb-1.5 flex justify-between text-[12px]">
                    <span className="text-muted">物理内存</span>
                    <span className="font-mono text-ink">
                      {formatBytes(mem.usedBytes)} / {formatBytes(mem.totalBytes)} (
                      {formatPercent(mem.usedPercent, 1)})
                    </span>
                  </div>
                  <MeterBar percent={mem.usedPercent} warnAt={85} dangerAt={92} />
                  <div className="mt-2 flex flex-wrap gap-3 text-[11.5px] text-muted">
                    <span>可用 {formatBytes(mem.availableBytes)}</span>
                    <span>缓存 {formatBytes(mem.cachedBytes)}</span>
                    <span>缓冲 {formatBytes(mem.buffersBytes)}</span>
                  </div>
                </div>

                <div className="rounded-2xl bg-panel-soft/75 p-3.5">
                  <div className="mb-1.5 flex justify-between text-[12px]">
                    <span className="text-muted">Swap 交换分区</span>
                    <span className="font-mono text-ink">
                      {formatBytes(mem.swapUsedBytes)} / {formatBytes(mem.swapTotalBytes)} (
                      {formatPercent(mem.swapUsedPercent, 1)})
                    </span>
                  </div>
                  <MeterBar percent={mem.swapUsedPercent} warnAt={50} dangerAt={80} />
                  <div className="mt-2 flex flex-wrap gap-3 text-[11.5px] text-muted">
                    <span>OOM 累计计数：{mem.oomKillCount ?? '—'}</span>
                    <span>近期 OOM 条目：{mem.recentOomEvents.length}</span>
                  </div>
                </div>
              </div>

              {mem.oomLogUnavailableReason && (
                <p className="rounded-xl bg-warn-bg/60 px-3 py-2 text-[12px] text-warn">
                  {mem.oomLogUnavailableReason}
                </p>
              )}

              {mem.recentOomEvents.length > 0 && (
                <details className="rounded-2xl bg-panel-soft/70 p-3">
                  <summary className="cursor-pointer text-[12px] font-medium text-danger">
                    近期内核 OOM 记录（{mem.recentOomEvents.length} 条，已脱敏隔离）
                  </summary>
                  <ul className="mt-2 space-y-1 font-mono text-[11.5px] text-ink/85">
                    {mem.recentOomEvents.map((line, i) => (
                      <li key={i} className="break-all">
                        {line}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          ) : (
            <p className="mt-3 text-[12px] text-muted">未采集内存数据。</p>
          )}
        </section>
      )}

      {show('disk') && (
        <section
          ref={sectionRefs.disk}
          data-section="disk"
          aria-label="磁盘与存储详情"
          className="card min-w-0 overflow-hidden p-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="tone-rose grid h-8 w-8 place-items-center rounded-xl">
                <HardDrive size={15} />
              </span>
              <div>
                <h3 className="text-[14px] font-semibold text-ink">磁盘 / 存储</h3>
                <p className="text-[12px] text-muted">
                  本地挂载点容量与 inode（已排除 NFS/CIFS/FUSE 与伪文件系统）、块设备 I/O 及 SMART/RAID/LVM 摘要
                </p>
              </div>
            </div>
            <span className="font-mono text-[12px] text-muted">
              读 {formatBps(disk?.totalReadBytesPerSec)} · 写 {formatBps(disk?.totalWriteBytesPerSec)}
            </span>
          </div>

          {disk ? (
            <div className="mt-4 space-y-4">
              {disk.mounts.length > 0 && (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[540px] text-left text-[12px]">
                    <thead className="border-b border-line text-[11px] text-muted">
                      <tr>
                        <th className="py-2 pr-2 font-medium">挂载点</th>
                        <th className="py-2 pr-2 font-medium">文件系统</th>
                        <th className="py-2 pr-2 font-medium">状态</th>
                        <th className="py-2 pr-2 font-medium">容量</th>
                        <th className="py-2 pr-2 font-medium">容量占比</th>
                        <th className="py-2 font-medium">Inode 占比</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line/60 font-mono tabular-nums">
                      {disk.mounts.map((m) => (
                        <tr key={`${m.device}-${m.mountPoint}`}>
                          <td className="py-1.5 pr-2 text-ink" title={m.device}>
                            {m.mountPoint}
                          </td>
                          <td className="py-1.5 pr-2 text-muted">{m.fsType}</td>
                          <td className="py-1.5 pr-2">
                            <span
                              className={`chip ${
                                m.mountState === 'ro'
                                  ? 'chip-danger'
                                  : m.mountState === 'rw'
                                    ? 'chip-success'
                                    : ''
                              }`}
                            >
                              {m.mountState}
                            </span>
                          </td>
                          <td className="py-1.5 pr-2 text-ink/85">
                            {formatBytes(m.usedBytes)} / {formatBytes(m.totalBytes)}
                          </td>
                          <td className="py-1.5 pr-2 text-ink">{formatPercent(m.usedPercent, 1)}</td>
                          <td className="py-1.5 text-ink">{formatPercent(m.inodeUsedPercent, 1)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {disk.io.length > 0 && (
                <div className="overflow-x-auto">
                  <h4 className="mb-1.5 text-[12px] font-medium text-muted">物理块设备 I/O</h4>
                  <table className="w-full min-w-[460px] text-left text-[12px]">
                    <thead className="border-b border-line text-[11px] text-muted">
                      <tr>
                        <th className="py-1.5 pr-2 font-medium">设备</th>
                        <th className="py-1.5 pr-2 font-medium">读速率</th>
                        <th className="py-1.5 pr-2 font-medium">写速率</th>
                        <th className="py-1.5 pr-2 font-medium">读/写 IOPS</th>
                        <th className="py-1.5 pr-2 font-medium">平均延迟</th>
                        <th className="py-1.5 font-medium">IO 利用率</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line/60 font-mono tabular-nums">
                      {disk.io.map((d) => (
                        <tr key={d.device}>
                          <td className="py-1.5 pr-2 text-ink">{d.device}</td>
                          <td className="py-1.5 pr-2 text-ink">{formatBps(d.readBytesPerSec)}</td>
                          <td className="py-1.5 pr-2 text-ink">{formatBps(d.writeBytesPerSec)}</td>
                          <td className="py-1.5 pr-2 text-muted">
                            {d.readIops ?? '—'} / {d.writeIops ?? '—'}
                          </td>
                          <td className="py-1.5 pr-2 text-ink">
                            {d.avgAwaitMs !== null ? `${d.avgAwaitMs} ms` : '—'}
                          </td>
                          <td className="py-1.5 text-ink">{formatPercent(d.utilPercent, 1)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3">
                <div className="rounded-2xl bg-panel-soft/75 p-3 text-[12px]">
                  <div className="font-medium text-ink">SMART 健康</div>
                  {disk.storageHealth.smart.available ? (
                    <ul className="mt-1.5 space-y-1 font-mono text-[11.5px]">
                      {disk.storageHealth.smart.devices.map((s) => (
                        <li key={s.device} className="flex justify-between gap-2">
                          <span className="truncate">{s.device}</span>
                          <span className={s.health === 'FAILED' ? 'text-danger' : 'text-success'}>
                            {s.health}
                            {s.tempC !== null ? ` · ${s.tempC}℃` : ''}
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="mt-1 text-muted">{disk.storageHealth.smart.reason ?? '不可用'}</p>
                  )}
                </div>

                <div className="rounded-2xl bg-panel-soft/75 p-3 text-[12px]">
                  <div className="font-medium text-ink">软 RAID（mdstat）</div>
                  {disk.storageHealth.raid.available && disk.storageHealth.raid.arrays.length > 0 ? (
                    <ul className="mt-1.5 space-y-1 font-mono text-[11.5px]">
                      {disk.storageHealth.raid.arrays.map((a) => (
                        <li key={a.name} className="flex justify-between gap-2">
                          <span>
                            {a.name} ({a.level ?? '—'})
                          </span>
                          <span className={a.degraded ? 'text-danger' : 'text-success'}>
                            {a.state}
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="mt-1 text-muted">
                      {disk.storageHealth.raid.summary ?? '未检测到软 RAID'}
                    </p>
                  )}
                </div>

                <div className="rounded-2xl bg-panel-soft/75 p-3 text-[12px]">
                  <div className="font-medium text-ink">LVM 卷组</div>
                  {disk.storageHealth.lvm.available && disk.storageHealth.lvm.vgs.length > 0 ? (
                    <ul className="mt-1.5 space-y-1 font-mono text-[11.5px]">
                      {disk.storageHealth.lvm.vgs.map((vg) => (
                        <li key={vg.name} className="flex justify-between gap-2">
                          <span className="truncate">{vg.name}</span>
                          <span className="text-muted">
                            空闲 {formatBytes(vg.freeBytes)} / {formatBytes(vg.sizeBytes)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="mt-1 text-muted">{disk.storageHealth.lvm.reason ?? '未检测到 LVM'}</p>
                  )}
                </div>
              </div>
            </div>
          ) : (
            <p className="mt-3 text-[12px] text-muted">未采集磁盘数据。</p>
          )}
        </section>
      )}

      {show('network') && (
        <section
          ref={sectionRefs.network}
          data-section="network"
          aria-label="网络状态详情"
          className="card min-w-0 overflow-hidden p-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="tone-teal grid h-8 w-8 place-items-center rounded-xl">
                <Network size={15} />
              </span>
              <div>
                <h3 className="text-[14px] font-semibold text-ink">网络</h3>
                <p className="text-[12px] text-muted">
                  网卡速率与错误/丢包、TCP 连接与重传、监听端口及零公网外联本地 DNS 检查
                </p>
              </div>
            </div>
            <span className="text-[12px] text-muted">
              DNS 本地检查：
              <span
                className={
                  net?.dns.ok === true
                    ? 'text-success'
                    : net?.dns.ok === false
                      ? 'text-warn'
                      : 'text-muted'
                }
              >
                {net?.dns.ok === true ? '正常' : net?.dns.ok === false ? '异常' : '未知'}
              </span>
            </span>
          </div>

          {net ? (
            <div className="mt-4 space-y-4">
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                <MetaTile label="ESTABLISHED" value={String(net.connections.established ?? '—')} />
                <MetaTile label="TIME_WAIT" value={String(net.connections.timeWait ?? '—')} />
                <MetaTile label="LISTEN 端口数" value={String(net.connections.listen ?? net.listeners.length)} />
                <MetaTile
                  label="TCP 重传率"
                  value={
                    net.tcpStats.retransRatePercent !== null
                      ? `${net.tcpStats.retransRatePercent.toFixed(3)}% (${net.tcpStats.retransSegs ?? 0})`
                      : '—'
                  }
                />
              </div>

              {net.interfaces.length > 0 && (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[540px] text-left text-[12px]">
                    <thead className="border-b border-line text-[11px] text-muted">
                      <tr>
                        <th className="py-1.5 pr-2 font-medium">网卡</th>
                        <th className="py-1.5 pr-2 font-medium">状态 / 速率</th>
                        <th className="py-1.5 pr-2 font-medium">IPv4</th>
                        <th className="py-1.5 pr-2 font-medium">下行 / 上行</th>
                        <th className="py-1.5 font-medium">错包 / 丢包</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line/60 font-mono tabular-nums">
                      {net.interfaces.map((nic) => (
                        <tr key={nic.name}>
                          <td className="py-1.5 pr-2 text-ink">{nic.name}</td>
                          <td className="py-1.5 pr-2 text-muted">
                            {nic.operState}
                            {nic.speedMbps ? ` · ${nic.speedMbps} Mbps` : ''}
                          </td>
                          <td className="py-1.5 pr-2 text-ink/85">{nic.ipv4.join(', ') || '—'}</td>
                          <td className="py-1.5 pr-2 text-ink">
                            ↓ {formatBps(nic.rxBytesPerSec)} / ↑ {formatBps(nic.txBytesPerSec)}
                          </td>
                          <td className="py-1.5 text-muted">
                            {(nic.rxErrors ?? 0) + (nic.txErrors ?? 0)} /{' '}
                            {(nic.rxDropped ?? 0) + (nic.txDropped ?? 0)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                <div className="rounded-2xl bg-panel-soft/75 p-3 text-[12px]">
                  <div className="font-medium text-ink">本地 DNS 配置与本机解析（零公网外联）</div>
                  <p className="mt-1 text-muted">{net.dns.note ?? '—'}</p>
                  <p className="mt-1 font-mono text-[11.5px] text-ink/85">
                    Nameservers ({net.dns.resolverCount})：{net.dns.nameservers.join(', ') || '无'} ·
                    localhost {net.dns.localhostResolved ? 'OK' : '—'} · hostname{' '}
                    {net.dns.hostnameResolved ? 'OK' : '—'}
                  </p>
                </div>

                <div className="rounded-2xl bg-panel-soft/75 p-3 text-[12px]">
                  <div className="font-medium text-ink">
                    监听端口（{net.listeners.length}
                    {net.listenersTruncated ? '+ 已截断' : ''}）
                  </div>
                  {net.listeners.length > 0 ? (
                    <div className="mt-1.5 flex max-h-28 flex-wrap gap-1.5 overflow-y-auto">
                      {net.listeners.slice(0, 24).map((l, idx) => (
                        <span key={`${l.proto}-${l.bindAddress}-${l.port}-${idx}`} className="chip font-mono">
                          {l.proto} {l.bindAddress}:{l.port}
                          {l.processName ? ` (${l.processName})` : ''}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <p className="mt-1 text-muted">未采集到监听端口</p>
                  )}
                </div>
              </div>
            </div>
          ) : (
            <p className="mt-3 text-[12px] text-muted">未采集网络数据。</p>
          )}
        </section>
      )}

      {show('process') && (
        <section
          ref={sectionRefs.process}
          data-section="process"
          aria-label="进程与资源详情"
          className="card min-w-0 overflow-hidden p-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="tone-blue grid h-8 w-8 place-items-center rounded-xl">
                <ListTree size={15} />
              </span>
              <div>
                <h3 className="text-[14px] font-semibold text-ink">进程 / 资源</h3>
                <p className="text-[12px] text-muted">
                  Top 进程（仅进程短名 comm，零命令行敏感参数）、线程数、僵尸进程、文件句柄与失败 systemd 单元
                </p>
              </div>
            </div>
            <SegmentedControl
              aria-label="进程排序方式"
              size="sm"
              value={procSort}
              onChange={(v) => setProcSort(v as 'cpu' | 'mem')}
              options={PROC_SORT_OPTIONS}
            />
          </div>

          {proc ? (
            <div className="mt-4 space-y-4">
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-5">
                <MetaTile label="总进程数" value={String(proc.totalProcesses ?? '—')} />
                <MetaTile label="运行 / 休眠" value={`${proc.runningProcesses ?? '—'} / ${proc.sleepingProcesses ?? '—'}`} />
                <MetaTile label="总线程数" value={String(proc.threadCount ?? '—')} />
                <MetaTile label="僵尸进程" value={String(proc.zombieCount)} />
                <MetaTile
                  label="文件句柄 FD"
                  value={
                    proc.fd.allocated !== null
                      ? `${proc.fd.allocated} / ${proc.fd.max ?? '—'} (${formatPercent(proc.fd.usedPercent, 1)})`
                      : '—'
                  }
                />
              </div>

              <ProcessTable rows={procSort === 'cpu' ? proc.topCpu : proc.topMemory} />

              <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                <div className="rounded-2xl bg-panel-soft/75 p-3 text-[12px]">
                  <div className="font-medium text-ink">僵尸进程（{proc.zombieCount}）</div>
                  {proc.zombies.length > 0 ? (
                    <ul className="mt-1.5 space-y-1 font-mono text-[11.5px] text-warn">
                      {proc.zombies.map((z) => (
                        <li key={z.pid}>
                          PID {z.pid} (PPID {z.ppid}) · {z.user} · {z.comm}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="mt-1 text-muted">无僵尸进程</p>
                  )}
                </div>

                <div className="rounded-2xl bg-panel-soft/75 p-3 text-[12px]">
                  <div className="flex items-center gap-1.5 font-medium text-ink">
                    {proc.failedUnits.count > 0 && <AlertTriangle size={12} className="text-warn" />}
                    失败 systemd 单元（{proc.failedUnits.count}）
                  </div>
                  {!proc.failedUnits.available ? (
                    <p className="mt-1 text-muted">{proc.failedUnits.reason ?? 'systemctl 不可用'}</p>
                  ) : proc.failedUnits.units.length > 0 ? (
                    <ul className="mt-1.5 space-y-1 text-[11.5px]">
                      {proc.failedUnits.units.map((u) => (
                        <li key={u.unit} className="truncate font-mono text-danger" title={u.description}>
                          {u.unit} ({u.subState}) {u.description ? `· ${u.description}` : ''}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="mt-1 text-success">无失败的 systemd 服务单元</p>
                  )}
                </div>
              </div>
            </div>
          ) : (
            <p className="mt-3 text-[12px] text-muted">未采集进程与资源数据。</p>
          )}
        </section>
      )}
    </div>
  )
}
