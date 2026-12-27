import { randomUUID } from 'node:crypto'
import type {
  Environment,
  ServerHealthAnomaly,
  ServerHealthCpu,
  ServerHealthDisk,
  ServerHealthDiskIo,
  ServerHealthFailedUnit,
  ServerHealthGpu,
  ServerHealthGpuDevice,
  ServerHealthGpuProcess,
  ServerHealthGpuStatus,
  ServerHealthHistoryInput,
  ServerHealthLevel,
  ServerHealthListener,
  ServerHealthLvmVg,
  ServerHealthMemory,
  ServerHealthMissingCode,
  ServerHealthMissingItem,
  ServerHealthMount,
  ServerHealthNetwork,
  ServerHealthNic,
  ServerHealthProcess,
  ServerHealthProcessItem,
  ServerHealthRaidArray,
  ServerHealthSection,
  ServerHealthSmartDevice,
  ServerHealthSnapshot,
  ServerHealthSnapshotInput,
  ServerHealthTrendPoint,
  ServerHealthTrendStats,
  ServerHealthZombie,
  SshMetrics
} from '../../shared/api'
import { SERVER_HEALTH_SECTIONS } from '../../shared/contracts/server-health'
import { coreCount, displayPercent, hostIndicators, hostPercent, nonnegative } from '../../shared/host-metrics'
import { maskSensitive } from '../ai/mask'
import { sshEvidence } from './ssh-evidence'
import type { ServerHealthRawProbe } from '../connectors/server-health.connector'

const CONTROL_AND_BIDI_RE = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g
const VALID_SECTION_SET = new Set<string>(SERVER_HEALTH_SECTIONS)
const VALID_MINUTES = new Set<number>([5, 15, 30])

export interface NormalizedSnapshotInput {
  connectionId: string
  sections: ServerHealthSection[]
  topN: number
  expectedRevision?: string
}

export interface NormalizedHistoryInput {
  connectionId: string
  minutes: 5 | 15 | 30
}

function assertObject(input: unknown, label: string): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error(`${label}必须是对象`)
  }
  return input as Record<string, unknown>
}

export function validateSnapshotInput(input: unknown): NormalizedSnapshotInput {
  const obj = assertObject(input, '服务器监测参数')
  for (const key of Object.keys(obj)) {
    if (!['connectionId', 'sections', 'topN', 'expectedRevision'].includes(key)) {
      throw new Error(`服务器监测参数包含不支持的字段：${key}`)
    }
  }
  const connectionId = typeof obj.connectionId === 'string' ? obj.connectionId.trim() : ''
  if (!connectionId || connectionId.length > 128) {
    throw new Error('请选择有效的 SSH 连接')
  }

  let sections: ServerHealthSection[] = [...SERVER_HEALTH_SECTIONS]
  if (obj.sections !== undefined) {
    if (!Array.isArray(obj.sections) || obj.sections.length === 0 || obj.sections.length > SERVER_HEALTH_SECTIONS.length) {
      throw new Error('sections 必须为 1–6 项有效采集维度数组')
    }
    const seen = new Set<ServerHealthSection>()
    for (const item of obj.sections) {
      if (typeof item !== 'string' || !VALID_SECTION_SET.has(item)) {
        throw new Error(`不支持的采集维度：${String(item)}`)
      }
      const sec = item as ServerHealthSection
      if (seen.has(sec)) throw new Error(`采集维度重复：${sec}`)
      seen.add(sec)
    }
    sections = [...seen]
  }

  let topN = 10
  if (obj.topN !== undefined) {
    if (typeof obj.topN !== 'number' || !Number.isInteger(obj.topN) || obj.topN < 1 || obj.topN > 20) {
      throw new Error('topN 必须为 1–20 的整数')
    }
    topN = obj.topN
  }

  let expectedRevision: string | undefined
  if (obj.expectedRevision !== undefined) {
    if (typeof obj.expectedRevision !== 'string' || !obj.expectedRevision.trim()) {
      throw new Error('expectedRevision 必须为非空字符串')
    }
    expectedRevision = obj.expectedRevision.trim()
  }

  return { connectionId, sections, topN, ...(expectedRevision ? { expectedRevision } : {}) }
}

export function validateHistoryInput(input: unknown): NormalizedHistoryInput {
  const obj = assertObject(input, '趋势查询参数')
  for (const key of Object.keys(obj)) {
    if (!['connectionId', 'minutes'].includes(key)) {
      throw new Error(`趋势查询参数包含不支持的字段：${key}`)
    }
  }
  const connectionId = typeof obj.connectionId === 'string' ? obj.connectionId.trim() : ''
  if (!connectionId || connectionId.length > 128) {
    throw new Error('请选择有效的 SSH 连接')
  }
  let minutes: 5 | 15 | 30 = 30
  if (obj.minutes !== undefined) {
    if (typeof obj.minutes !== 'number' || !VALID_MINUTES.has(obj.minutes)) {
      throw new Error('minutes 仅支持 5、15 或 30')
    }
    minutes = obj.minutes as 5 | 15 | 30
  }
  return { connectionId, minutes }
}

export function validateCancelInput(input: unknown): { connectionId: string } {
  const obj = assertObject(input, '取消采集参数')
  for (const key of Object.keys(obj)) {
    if (key !== 'connectionId') {
      throw new Error(`取消采集参数包含不支持的字段：${key}`)
    }
  }
  const connectionId = typeof obj.connectionId === 'string' ? obj.connectionId.trim() : ''
  if (!connectionId || connectionId.length > 128) {
    throw new Error('请选择有效的 SSH 连接')
  }
  return { connectionId }
}

/**
 * 分层清洗（结构化标识）：
 * 仅剥离控制/双向隔离字符 + 长度截断 + maskSensitive()，绝不走 sshEvidence()，
 * 避免将 ops_admin / ops_worker.service / oauth2-proxy.service 等合法标识整行抹除。
 */
export function sanitizeIdentifier(value: unknown, maxLen = 128): string {
  if (typeof value !== 'string') return ''
  const cleaned = value.replace(CONTROL_AND_BIDI_RE, '').trim()
  if (!cleaned) return ''
  return maskSensitive(cleaned).slice(0, maxLen)
}

export function sanitizeIdentifierOrNull(value: unknown, maxLen = 128): string | null {
  const out = sanitizeIdentifier(value, maxLen)
  return out || null
}

/**
 * 分层清洗（远端自由文本）：
 * 统一经 sshEvidence() 做凭据脱敏与提示注入隔离，并汇总 suspicious 标记。
 */
export function sanitizeFreeText(
  value: unknown,
  maxLen = 400,
  flag?: { suspicious: boolean }
): string {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  if (!trimmed) return ''
  const result = sshEvidence(trimmed, maxLen)
  if (flag && result.suspicious) flag.suspicious = true
  return result.text
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function finiteInt(value: unknown): number | null {
  const n = finiteNumber(value)
  return n !== null ? Math.round(n) : null
}

function normalizeProcessList(raw: unknown, max: number): ServerHealthProcessItem[] {
  if (!Array.isArray(raw)) return []
  const items: ServerHealthProcessItem[] = []
  for (const row of raw.slice(0, max)) {
    const r = asRecord(row)
    if (!r) continue
    const pid = finiteInt(r.pid)
    const ppid = finiteInt(r.ppid)
    if (pid === null || ppid === null) continue
    items.push({
      pid,
      ppid,
      user: sanitizeIdentifier(r.user, 32) || 'unknown',
      state: sanitizeIdentifier(r.state, 8) || '?',
      cpuPercent: nonnegative(r.cpuPercent),
      memPercent: nonnegative(r.memPercent),
      rssBytes: nonnegative(r.rssBytes),
      comm: sanitizeIdentifier(r.comm, 64) || 'unknown'
    })
  }
  return items
}

function normalizeCpu(raw: unknown, flag: { suspicious: boolean }): ServerHealthCpu | undefined {
  const r = asRecord(raw)
  if (!r) return undefined
  const ts = asRecord(r.timeSync)
  const logicalCores = coreCount(r.logicalCores)
  const load1 = nonnegative(r.load1)
  const perCore = Array.isArray(r.perCorePercent)
    ? r.perCorePercent
        .slice(0, 128)
        .map((v) => nonnegative(v))
        .filter((v): v is number => v !== null)
    : []
  const tsReason = ts?.reason ? sanitizeFreeText(ts.reason, 200, flag) : undefined
  return {
    modelName: sanitizeIdentifierOrNull(r.modelName, 128),
    physicalCores: coreCount(r.physicalCores),
    logicalCores,
    arch: sanitizeIdentifierOrNull(r.arch, 32),
    usagePercent: nonnegative(r.usagePercent),
    userPercent: nonnegative(r.userPercent),
    systemPercent: nonnegative(r.systemPercent),
    iowaitPercent: nonnegative(r.iowaitPercent),
    idlePercent: nonnegative(r.idlePercent),
    perCorePercent: perCore,
    perCoreTruncated: r.perCoreTruncated === true,
    load1,
    load5: nonnegative(r.load5),
    load15: nonnegative(r.load15),
    loadPerCpu: load1 !== null && logicalCores ? Number((load1 / logicalCores).toFixed(3)) : null,
    uptimeSeconds: nonnegative(r.uptimeSeconds),
    osPrettyName: sanitizeIdentifierOrNull(r.osPrettyName, 128),
    kernelRelease: sanitizeIdentifierOrNull(r.kernelRelease, 96),
    hostname: sanitizeIdentifierOrNull(r.hostname, 128),
    timeSync: {
      synced: typeof ts?.synced === 'boolean' ? ts.synced : null,
      source: sanitizeIdentifierOrNull(ts?.source, 32),
      offsetMs: finiteNumber(ts?.offsetMs),
      serverTimeIso: sanitizeIdentifierOrNull(ts?.serverTimeIso, 64),
      ...(tsReason ? { reason: tsReason } : {})
    },
    topCpuProcesses: normalizeProcessList(r.topCpuProcesses, 10)
  }
}

const VALID_GPU_STATUS = new Set<ServerHealthGpuStatus>([
  'available',
  'no_gpu',
  'driver_missing',
  'permission_denied',
  'error'
])

function normalizeGpu(raw: unknown, flag: { suspicious: boolean }): ServerHealthGpu | undefined {
  const r = asRecord(raw)
  if (!r) return undefined
  const status: ServerHealthGpuStatus =
    typeof r.status === 'string' && VALID_GPU_STATUS.has(r.status as ServerHealthGpuStatus)
      ? (r.status as ServerHealthGpuStatus)
      : 'error'
  const gpus: ServerHealthGpuDevice[] = []
  if (Array.isArray(r.gpus)) {
    for (const item of r.gpus.slice(0, 16)) {
      const g = asRecord(item)
      if (!g) continue
      const ecc = asRecord(g.eccErrors)
      const memUsed = nonnegative(g.memoryUsedMiB)
      const memTotal = nonnegative(g.memoryTotalMiB)
      const alerts = Array.isArray(g.healthAlerts)
        ? g.healthAlerts
            .slice(0, 8)
            .map((a) => sanitizeFreeText(a, 160, flag))
            .filter(Boolean)
        : []
      gpus.push({
        index: finiteInt(g.index) ?? gpus.length,
        uuid: sanitizeIdentifierOrNull(g.uuid, 64),
        name: sanitizeIdentifier(g.name, 96) || 'NVIDIA GPU',
        utilizationGpuPercent: nonnegative(g.utilizationGpuPercent),
        utilizationMemoryPercent: nonnegative(g.utilizationMemoryPercent),
        memoryUsedMiB: memUsed,
        memoryTotalMiB: memTotal,
        memoryUsedPercent:
          memUsed !== null && memTotal && memTotal > 0
            ? Number(((memUsed / memTotal) * 100).toFixed(1))
            : nonnegative(g.memoryUsedPercent),
        temperatureC: finiteNumber(g.temperatureC),
        powerDrawW: nonnegative(g.powerDrawW),
        powerLimitW: nonnegative(g.powerLimitW),
        fanSpeedPercent: nonnegative(g.fanSpeedPercent),
        pstate: sanitizeIdentifierOrNull(g.pstate, 16),
        eccMode: sanitizeIdentifierOrNull(g.eccMode, 16),
        eccErrors: {
          volatileCorrected: nonnegative(ecc?.volatileCorrected),
          volatileUncorrected: nonnegative(ecc?.volatileUncorrected),
          aggregateCorrected: nonnegative(ecc?.aggregateCorrected),
          aggregateUncorrected: nonnegative(ecc?.aggregateUncorrected)
        },
        healthAlerts: alerts
      })
    }
  }
  const processes: ServerHealthGpuProcess[] = []
  if (Array.isArray(r.processes)) {
    for (const item of r.processes.slice(0, 32)) {
      const p = asRecord(item)
      if (!p) continue
      const pid = finiteInt(p.pid)
      if (pid === null) continue
      processes.push({
        gpuIndex: finiteInt(p.gpuIndex),
        pid,
        processName: sanitizeIdentifier(p.processName, 64) || 'unknown',
        usedMemoryMiB: nonnegative(p.usedMemoryMiB)
      })
    }
  }
  const suggestions = Array.isArray(r.suggestions)
    ? r.suggestions
        .slice(0, 5)
        .map((s) => sanitizeFreeText(s, 200, flag))
        .filter(Boolean)
    : []
  return {
    status,
    reason: sanitizeFreeText(r.reason, 240, flag) || '未获取 GPU 说明',
    driverVersion: sanitizeIdentifierOrNull(r.driverVersion, 32),
    cudaVersion: sanitizeIdentifierOrNull(r.cudaVersion, 32),
    count: gpus.length,
    gpus,
    processes,
    suggestions
  }
}

function normalizeMemory(raw: unknown, flag: { suspicious: boolean }): ServerHealthMemory | undefined {
  const r = asRecord(raw)
  if (!r) return undefined
  const totalBytes = nonnegative(r.totalBytes)
  const usedBytes = nonnegative(r.usedBytes)
  const swapTotalBytes = nonnegative(r.swapTotalBytes)
  const swapUsedBytes = nonnegative(r.swapUsedBytes)
  const recentOomEvents = Array.isArray(r.recentOomEvents)
    ? r.recentOomEvents
        .slice(0, 10)
        .map((line) => sanitizeFreeText(line, 240, flag))
        .filter(Boolean)
    : []
  const oomReason = r.oomLogUnavailableReason
    ? sanitizeFreeText(r.oomLogUnavailableReason, 200, flag)
    : undefined
  return {
    totalBytes,
    usedBytes,
    availableBytes: nonnegative(r.availableBytes),
    freeBytes: nonnegative(r.freeBytes),
    cachedBytes: nonnegative(r.cachedBytes),
    buffersBytes: nonnegative(r.buffersBytes),
    usedPercent: hostPercent(usedBytes, totalBytes),
    swapTotalBytes,
    swapUsedBytes,
    swapFreeBytes: nonnegative(r.swapFreeBytes),
    swapUsedPercent: hostPercent(swapUsedBytes, swapTotalBytes),
    oomKillCount: nonnegative(r.oomKillCount),
    recentOomEvents,
    ...(oomReason ? { oomLogUnavailableReason: oomReason } : {})
  }
}

function normalizeDisk(raw: unknown, flag: { suspicious: boolean }): ServerHealthDisk | undefined {
  const r = asRecord(raw)
  if (!r) return undefined
  const mounts: ServerHealthMount[] = []
  if (Array.isArray(r.mounts)) {
    for (const item of r.mounts.slice(0, 32)) {
      const m = asRecord(item)
      if (!m) continue
      const mountPoint = sanitizeIdentifier(m.mountPoint, 160)
      if (!mountPoint) continue
      const totalBytes = nonnegative(m.totalBytes)
      const usedBytes = nonnegative(m.usedBytes)
      const inodeTotal = nonnegative(m.inodeTotal)
      const inodeUsed = nonnegative(m.inodeUsed)
      const mountState =
        m.mountState === 'rw' || m.mountState === 'ro' ? m.mountState : 'unknown'
      mounts.push({
        device: sanitizeIdentifier(m.device, 96) || 'unknown',
        mountPoint,
        fsType: sanitizeIdentifier(m.fsType, 32) || 'unknown',
        totalBytes,
        usedBytes,
        availableBytes: nonnegative(m.availableBytes),
        usedPercent: hostPercent(usedBytes, totalBytes) ?? nonnegative(m.usedPercent),
        inodeTotal,
        inodeUsed,
        inodeUsedPercent: hostPercent(inodeUsed, inodeTotal) ?? nonnegative(m.inodeUsedPercent),
        mountState
      })
    }
  }
  const io: ServerHealthDiskIo[] = []
  if (Array.isArray(r.io)) {
    for (const item of r.io.slice(0, 16)) {
      const d = asRecord(item)
      if (!d) continue
      const device = sanitizeIdentifier(d.device, 64)
      if (!device) continue
      io.push({
        device,
        readBytesPerSec: nonnegative(d.readBytesPerSec),
        writeBytesPerSec: nonnegative(d.writeBytesPerSec),
        readIops: nonnegative(d.readIops),
        writeIops: nonnegative(d.writeIops),
        avgAwaitMs: nonnegative(d.avgAwaitMs),
        utilPercent: nonnegative(d.utilPercent)
      })
    }
  }

  let maxUsedPercent: number | null = null
  let maxUsedMount: string | null = null
  let maxInodeUsedPercent: number | null = null
  let maxInodeMount: string | null = null
  for (const m of mounts) {
    if (m.usedPercent !== null && (maxUsedPercent === null || m.usedPercent > maxUsedPercent)) {
      maxUsedPercent = Number(m.usedPercent.toFixed(1))
      maxUsedMount = m.mountPoint
    }
    if (
      m.inodeUsedPercent !== null &&
      (maxInodeUsedPercent === null || m.inodeUsedPercent > maxInodeUsedPercent)
    ) {
      maxInodeUsedPercent = Number(m.inodeUsedPercent.toFixed(1))
      maxInodeMount = m.mountPoint
    }
  }

  const sh = asRecord(r.storageHealth)
  const sm = asRecord(sh?.smart)
  const rd = asRecord(sh?.raid)
  const lv = asRecord(sh?.lvm)

  const smartDevices: ServerHealthSmartDevice[] = []
  if (Array.isArray(sm?.devices)) {
    for (const item of sm.devices.slice(0, 8)) {
      const s = asRecord(item)
      if (!s) continue
      const device = sanitizeIdentifier(s.device, 64)
      if (!device) continue
      const health =
        s.health === 'PASSED' || s.health === 'FAILED' ? s.health : 'UNKNOWN'
      smartDevices.push({
        device,
        model: sanitizeIdentifierOrNull(s.model, 96),
        health,
        tempC: finiteNumber(s.tempC),
        wearPercent: nonnegative(s.wearPercent)
      })
    }
  }
  const raidArrays: ServerHealthRaidArray[] = []
  if (Array.isArray(rd?.arrays)) {
    for (const item of rd.arrays.slice(0, 16)) {
      const a = asRecord(item)
      if (!a) continue
      const name = sanitizeIdentifier(a.name, 32)
      if (!name) continue
      raidArrays.push({
        name,
        level: sanitizeIdentifierOrNull(a.level, 32),
        state: sanitizeIdentifier(a.state, 32) || 'unknown',
        degraded: a.degraded === true
      })
    }
  }
  const lvmVgs: ServerHealthLvmVg[] = []
  if (Array.isArray(lv?.vgs)) {
    for (const item of lv.vgs.slice(0, 16)) {
      const v = asRecord(item)
      if (!v) continue
      const name = sanitizeIdentifier(v.name, 64)
      if (!name) continue
      lvmVgs.push({
        name,
        sizeBytes: nonnegative(v.sizeBytes),
        freeBytes: nonnegative(v.freeBytes),
        pvCount: nonnegative(v.pvCount),
        lvCount: nonnegative(v.lvCount)
      })
    }
  }

  const smartReason = sm?.reason ? sanitizeFreeText(sm.reason, 200, flag) : undefined
  const raidSummary = rd?.summary ? sanitizeFreeText(rd.summary, 200, flag) : undefined
  const lvmReason = lv?.reason ? sanitizeFreeText(lv.reason, 200, flag) : undefined

  return {
    mounts,
    maxUsedPercent,
    maxUsedMount,
    maxInodeUsedPercent,
    maxInodeMount,
    io,
    totalReadBytesPerSec: nonnegative(r.totalReadBytesPerSec),
    totalWriteBytesPerSec: nonnegative(r.totalWriteBytesPerSec),
    storageHealth: {
      smart: {
        available: sm?.available === true,
        ...(smartReason ? { reason: smartReason } : {}),
        ...(sm?.truncated === true ? { truncated: true } : {}),
        devices: smartDevices
      },
      raid: {
        available: rd?.available === true,
        ...(raidSummary ? { summary: raidSummary } : {}),
        arrays: raidArrays
      },
      lvm: {
        available: lv?.available === true,
        ...(lvmReason ? { reason: lvmReason } : {}),
        vgs: lvmVgs
      }
    }
  }
}

function normalizeNetwork(raw: unknown, flag: { suspicious: boolean }): ServerHealthNetwork | undefined {
  const r = asRecord(raw)
  if (!r) return undefined
  const interfaces: ServerHealthNic[] = []
  if (Array.isArray(r.interfaces)) {
    for (const item of r.interfaces.slice(0, 32)) {
      const n = asRecord(item)
      if (!n) continue
      const name = sanitizeIdentifier(n.name, 32)
      if (!name) continue
      const operState =
        n.operState === 'up' || n.operState === 'down' ? n.operState : 'unknown'
      const ipv4 = Array.isArray(n.ipv4)
        ? n.ipv4.slice(0, 4).map((ip) => sanitizeIdentifier(ip, 45)).filter(Boolean)
        : []
      interfaces.push({
        name,
        operState,
        speedMbps: nonnegative(n.speedMbps),
        ipv4,
        rxBytesPerSec: nonnegative(n.rxBytesPerSec),
        txBytesPerSec: nonnegative(n.txBytesPerSec),
        rxTotalBytes: nonnegative(n.rxTotalBytes),
        txTotalBytes: nonnegative(n.txTotalBytes),
        rxErrors: nonnegative(n.rxErrors),
        txErrors: nonnegative(n.txErrors),
        rxDropped: nonnegative(n.rxDropped),
        txDropped: nonnegative(n.txDropped)
      })
    }
  }
  const listeners: ServerHealthListener[] = []
  if (Array.isArray(r.listeners)) {
    for (const item of r.listeners.slice(0, 50)) {
      const l = asRecord(item)
      if (!l) continue
      const port = finiteInt(l.port)
      if (port === null || port < 1 || port > 65535) continue
      listeners.push({
        proto: sanitizeIdentifier(l.proto, 8) || 'tcp',
        bindAddress: sanitizeIdentifier(l.bindAddress, 64) || '*',
        port,
        processName: sanitizeIdentifierOrNull(l.processName, 64)
      })
    }
  }
  const c = asRecord(r.connections)
  const tcp = asRecord(r.tcpStats)
  const dns = asRecord(r.dns)
  const nameservers = Array.isArray(dns?.nameservers)
    ? dns.nameservers.slice(0, 8).map((s) => sanitizeIdentifier(s, 64)).filter(Boolean)
    : []
  const dnsNote = dns?.note ? sanitizeFreeText(dns.note, 200, flag) : undefined
  return {
    interfaces,
    totalRxBytesPerSec: nonnegative(r.totalRxBytesPerSec),
    totalTxBytesPerSec: nonnegative(r.totalTxBytesPerSec),
    connections: {
      established: nonnegative(c?.established),
      timeWait: nonnegative(c?.timeWait),
      closeWait: nonnegative(c?.closeWait),
      listen: nonnegative(c?.listen),
      synRecv: nonnegative(c?.synRecv),
      total: nonnegative(c?.total)
    },
    listeners,
    listenersTruncated: r.listenersTruncated === true,
    tcpStats: {
      retransSegs: nonnegative(tcp?.retransSegs),
      inErrs: nonnegative(tcp?.inErrs),
      outRsts: nonnegative(tcp?.outRsts),
      retransRatePercent: nonnegative(tcp?.retransRatePercent)
    },
    dns: {
      ok: typeof dns?.ok === 'boolean' ? dns.ok : null,
      resolverCount: nameservers.length,
      nameservers,
      hostnameResolved: typeof dns?.hostnameResolved === 'boolean' ? dns.hostnameResolved : null,
      localhostResolved: typeof dns?.localhostResolved === 'boolean' ? dns.localhostResolved : null,
      latencyMs: nonnegative(dns?.latencyMs),
      ...(dnsNote ? { note: dnsNote } : {})
    }
  }
}

function normalizeProcess(raw: unknown, topN: number, flag: { suspicious: boolean }): ServerHealthProcess | undefined {
  const r = asRecord(raw)
  if (!r) return undefined
  const zombies: ServerHealthZombie[] = []
  if (Array.isArray(r.zombies)) {
    for (const item of r.zombies.slice(0, 10)) {
      const z = asRecord(item)
      if (!z) continue
      const pid = finiteInt(z.pid)
      const ppid = finiteInt(z.ppid)
      if (pid === null || ppid === null) continue
      zombies.push({
        pid,
        ppid,
        user: sanitizeIdentifier(z.user, 32) || 'unknown',
        comm: sanitizeIdentifier(z.comm, 64) || 'unknown'
      })
    }
  }
  const fd = asRecord(r.fd)
  const fu = asRecord(r.failedUnits)
  const units: ServerHealthFailedUnit[] = []
  if (Array.isArray(fu?.units)) {
    for (const item of fu.units.slice(0, 20)) {
      const u = asRecord(item)
      if (!u) continue
      const unit = sanitizeIdentifier(u.unit, 96)
      if (!unit) continue
      units.push({
        unit,
        loadState: sanitizeIdentifier(u.loadState, 24) || 'loaded',
        activeState: sanitizeIdentifier(u.activeState, 24) || 'failed',
        subState: sanitizeIdentifier(u.subState, 24) || 'failed',
        description: sanitizeFreeText(u.description, 200, flag)
      })
    }
  }
  const fuReason = fu?.reason ? sanitizeFreeText(fu.reason, 200, flag) : undefined
  return {
    totalProcesses: nonnegative(r.totalProcesses),
    runningProcesses: nonnegative(r.runningProcesses),
    sleepingProcesses: nonnegative(r.sleepingProcesses),
    threadCount: nonnegative(r.threadCount),
    zombieCount: nonnegative(r.zombieCount) ?? zombies.length,
    zombies,
    topCpu: normalizeProcessList(r.topCpu, topN),
    topMemory: normalizeProcessList(r.topMemory, topN),
    fd: {
      allocated: nonnegative(fd?.allocated),
      max: nonnegative(fd?.max),
      usedPercent: nonnegative(fd?.usedPercent)
    },
    failedUnits: {
      available: fu?.available === true,
      ...(fuReason ? { reason: fuReason } : {}),
      count: nonnegative(fu?.count) ?? units.length,
      units
    }
  }
}

const VALID_MISSING_CODES = new Set<ServerHealthMissingCode>([
  'missing_tool',
  'permission_denied',
  'unsupported',
  'timeout',
  'error'
])

function normalizeMissing(raw: unknown, flag: { suspicious: boolean }): ServerHealthMissingItem[] {
  if (!Array.isArray(raw)) return []
  const items: ServerHealthMissingItem[] = []
  for (const row of raw.slice(0, 32)) {
    const m = asRecord(row)
    if (!m) continue
    const section =
      typeof m.section === 'string' && VALID_SECTION_SET.has(m.section)
        ? (m.section as ServerHealthSection)
        : 'cpu'
    const code: ServerHealthMissingCode =
      typeof m.code === 'string' && VALID_MISSING_CODES.has(m.code as ServerHealthMissingCode)
        ? (m.code as ServerHealthMissingCode)
        : 'error'
    items.push({
      section,
      item: sanitizeIdentifier(m.item, 64) || 'unknown',
      code,
      reason: sanitizeFreeText(m.reason, 220, flag) || '采集缺失'
    })
  }
  return items
}

/**
 * ok 真值表（对齐 acp-outcome.ts:67 与 context.ts failedProbe）：
 * 至少 1 个请求维度取得真实观测结论（含 gpu 明确 no_gpu / driver_missing / permission_denied）为 true；
 * 全部请求维度错误、超时或降级不可覆盖时为 false。
 */
export function hasSectionObservation(
  section: ServerHealthSection,
  parts: Pick<ServerHealthSnapshot, 'cpu' | 'gpu' | 'memory' | 'disk' | 'network' | 'process'>
): boolean {
  switch (section) {
    case 'cpu': {
      const c = parts.cpu
      return !!c && (c.usagePercent !== null || c.load1 !== null || c.logicalCores !== null || c.uptimeSeconds !== null)
    }
    case 'gpu': {
      const g = parts.gpu
      return !!g && g.status !== 'error'
    }
    case 'memory': {
      const m = parts.memory
      return !!m && (m.totalBytes !== null || m.usedBytes !== null || m.availableBytes !== null)
    }
    case 'disk': {
      const d = parts.disk
      return !!d && (d.mounts.length > 0 || d.io.length > 0)
    }
    case 'network': {
      const n = parts.network
      return !!n && (n.interfaces.length > 0 || n.connections.total !== null || n.dns.ok !== null)
    }
    case 'process': {
      const p = parts.process
      return !!p && (p.totalProcesses !== null || p.fd.allocated !== null || p.failedUnits.available)
    }
  }
}

export function detectServerHealthAnomalies(
  parts: Pick<ServerHealthSnapshot, 'cpu' | 'gpu' | 'memory' | 'disk' | 'network' | 'process'>
): ServerHealthAnomaly[] {
  const anomalies: ServerHealthAnomaly[] = []

  if (parts.cpu) {
    const { loadPerCpu, usagePercent, timeSync } = parts.cpu
    if (loadPerCpu !== null && loadPerCpu >= 1.2) {
      anomalies.push({
        id: 'cpu-load',
        section: 'cpu',
        severity: loadPerCpu >= 2.0 ? 'critical' : 'warning',
        title: `每核负载偏高（${loadPerCpu.toFixed(2)}）`,
        detail: `1 分钟负载 ${parts.cpu.load1 ?? '—'}，逻辑核数 ${parts.cpu.logicalCores ?? '—'}`,
        metricHint: 'loadPerCpu',
        suggestedThreshold: 1.5
      })
    }
    if (usagePercent !== null && usagePercent >= 85) {
      anomalies.push({
        id: 'cpu-usage',
        section: 'cpu',
        severity: usagePercent >= 95 ? 'critical' : 'warning',
        title: `CPU 总使用率偏高（${usagePercent.toFixed(1)}%）`,
        detail: `用户态 ${parts.cpu.userPercent ?? '—'}%，内核态 ${parts.cpu.systemPercent ?? '—'}%，iowait ${parts.cpu.iowaitPercent ?? '—'}%`,
        metricHint: 'loadPerCpu',
        suggestedThreshold: 1.5
      })
    }
    if (timeSync.synced === false) {
      anomalies.push({
        id: 'cpu-ntp',
        section: 'cpu',
        severity: 'warning',
        title: '系统时间未同步',
        detail: `时间源 ${timeSync.source ?? '未知'} 报告未处于 NTP 同步状态`
      })
    }
  }

  if (parts.gpu && parts.gpu.status === 'available') {
    for (const g of parts.gpu.gpus) {
      if (g.memoryUsedPercent !== null && g.memoryUsedPercent >= 90) {
        anomalies.push({
          id: `gpu-vram-${g.index}`,
          section: 'gpu',
          severity: g.memoryUsedPercent >= 95 ? 'critical' : 'warning',
          title: `GPU #${g.index} 显存占用偏高（${g.memoryUsedPercent.toFixed(1)}%）`,
          detail: `${g.name} 已用 ${g.memoryUsedMiB ?? '—'} / ${g.memoryTotalMiB ?? '—'} MiB`,
          alertUnsupportedHint: '一期告警规则仅支持 4 项基础主机指标，GPU 显存暂不支持告警阈值'
        })
      }
      if (g.temperatureC !== null && g.temperatureC >= 82) {
        anomalies.push({
          id: `gpu-temp-${g.index}`,
          section: 'gpu',
          severity: g.temperatureC >= 88 ? 'critical' : 'warning',
          title: `GPU #${g.index} 温度偏高（${g.temperatureC.toFixed(0)}℃）`,
          detail: `${g.name} 功耗 ${g.powerDrawW ?? '—'}W / 上限 ${g.powerLimitW ?? '—'}W`,
          alertUnsupportedHint: '一期告警规则仅支持 4 项基础主机指标，GPU 温度暂不支持告警阈值'
        })
      }
      const unc = (g.eccErrors.volatileUncorrected ?? 0) + (g.eccErrors.aggregateUncorrected ?? 0)
      if (unc > 0) {
        anomalies.push({
          id: `gpu-ecc-${g.index}`,
          section: 'gpu',
          severity: 'critical',
          title: `GPU #${g.index} 检测到不可纠 ECC 错误（${unc}）`,
          detail: `${g.name} 存在不可纠显存错误，请安排硬件排查`,
          alertUnsupportedHint: '一期告警规则仅支持 4 项基础主机指标，GPU ECC 暂不支持告警阈值'
        })
      }
    }
  }

  if (parts.memory) {
    if (parts.memory.usedPercent !== null && parts.memory.usedPercent >= 85) {
      anomalies.push({
        id: 'mem-usage',
        section: 'memory',
        severity: parts.memory.usedPercent >= 92 ? 'critical' : 'warning',
        title: `内存使用率偏高（${parts.memory.usedPercent.toFixed(1)}%）`,
        detail: `Swap 使用率 ${displayPercent(parts.memory.swapUsedPercent)}`,
        metricHint: 'memoryPercent',
        suggestedThreshold: 85
      })
    }
    if ((parts.memory.oomKillCount ?? 0) > 0 || parts.memory.recentOomEvents.length > 0) {
      anomalies.push({
        id: 'mem-oom',
        section: 'memory',
        severity: 'critical',
        title: `检测到 OOM 记录（计数 ${parts.memory.oomKillCount ?? parts.memory.recentOomEvents.length}）`,
        detail: '主机存在内存溢出杀进程记录，请核对近期 OOM 日志与高内存进程',
        metricHint: 'memoryPercent',
        suggestedThreshold: 85
      })
    }
  }

  if (parts.disk) {
    if (parts.disk.maxUsedPercent !== null && parts.disk.maxUsedPercent >= 85) {
      anomalies.push({
        id: 'disk-usage',
        section: 'disk',
        severity: parts.disk.maxUsedPercent >= 92 ? 'critical' : 'warning',
        title: `磁盘容量偏高（${parts.disk.maxUsedMount ?? '/'} ${parts.disk.maxUsedPercent.toFixed(1)}%）`,
        detail: '请检查日志与制品目录占用情况',
        metricHint: 'diskPercent',
        suggestedThreshold: 85
      })
    }
    if (parts.disk.maxInodeUsedPercent !== null && parts.disk.maxInodeUsedPercent >= 85) {
      anomalies.push({
        id: 'disk-inode',
        section: 'disk',
        severity: parts.disk.maxInodeUsedPercent >= 92 ? 'critical' : 'warning',
        title: `Inode 使用率偏高（${parts.disk.maxInodeMount ?? '/'} ${parts.disk.maxInodeUsedPercent.toFixed(1)}%）`,
        detail: '小文件数量接近上限，可能影响新文件创建',
        alertUnsupportedHint: '一期告警规则仅支持 4 项基础主机指标，inode 暂不支持告警阈值'
      })
    }
    for (const m of parts.disk.mounts) {
      if (m.mountState === 'ro') {
        anomalies.push({
          id: `disk-ro-${m.mountPoint}`,
          section: 'disk',
          severity: 'critical',
          title: `挂载点处于只读状态（${m.mountPoint}）`,
          detail: `设备 ${m.device} (${m.fsType}) 为 ro 只读挂载，可能存在文件系统错误`
        })
      }
    }
    for (const d of parts.disk.storageHealth.smart.devices) {
      if (d.health === 'FAILED') {
        anomalies.push({
          id: `disk-smart-${d.device}`,
          section: 'disk',
          severity: 'critical',
          title: `磁盘 SMART 健康检查失败（${d.device}）`,
          detail: '请尽快安排数据备份与磁盘更换'
        })
      }
    }
    for (const a of parts.disk.storageHealth.raid.arrays) {
      if (a.degraded) {
        anomalies.push({
          id: `disk-raid-${a.name}`,
          section: 'disk',
          severity: 'critical',
          title: `软 RAID 阵列降级（${a.name}）`,
          detail: `级别 ${a.level ?? '未知'}，当前状态 ${a.state}`
        })
      }
    }
  }

  if (parts.network) {
    if (parts.network.tcpStats.retransRatePercent !== null && parts.network.tcpStats.retransRatePercent >= 2) {
      anomalies.push({
        id: 'net-retrans',
        section: 'network',
        severity: parts.network.tcpStats.retransRatePercent >= 5 ? 'critical' : 'warning',
        title: `TCP 重传率偏高（${parts.network.tcpStats.retransRatePercent.toFixed(2)}%）`,
        detail: `累计重传段 ${parts.network.tcpStats.retransSegs ?? '—'}`
      })
    }
    if (parts.network.dns.ok === false) {
      anomalies.push({
        id: 'net-dns',
        section: 'network',
        severity: 'warning',
        title: '本地 DNS 配置或本机解析异常',
        detail: parts.network.dns.note ?? '请核对 /etc/resolv.conf 与 /etc/hosts'
      })
    }
  }

  if (parts.process) {
    if (parts.process.zombieCount > 0) {
      anomalies.push({
        id: 'proc-zombie',
        section: 'process',
        severity: parts.process.zombieCount >= 10 ? 'critical' : 'warning',
        title: `存在僵尸进程（${parts.process.zombieCount} 个）`,
        detail: '请核对父进程信号回收逻辑'
      })
    }
    if (parts.process.fd.usedPercent !== null && parts.process.fd.usedPercent >= 85) {
      anomalies.push({
        id: 'proc-fd',
        section: 'process',
        severity: parts.process.fd.usedPercent >= 95 ? 'critical' : 'warning',
        title: `系统文件句柄占比偏高（${parts.process.fd.usedPercent.toFixed(1)}%）`,
        detail: `已分配 ${parts.process.fd.allocated ?? '—'} / 上限 ${parts.process.fd.max ?? '—'}`
      })
    }
    if (parts.process.failedUnits.available && parts.process.failedUnits.count > 0) {
      anomalies.push({
        id: 'proc-systemd',
        section: 'process',
        severity: 'warning',
        title: `存在 ${parts.process.failedUnits.count} 个失败 systemd 单元`,
        detail: parts.process.failedUnits.units
          .slice(0, 3)
          .map((u) => u.unit)
          .join('、')
      })
    }
  }

  return anomalies
}

function summarizeSnapshot(
  parts: Pick<ServerHealthSnapshot, 'cpu' | 'gpu' | 'memory' | 'disk' | 'network' | 'process'>,
  ok: boolean,
  degraded: boolean,
  anomalies: ServerHealthAnomaly[]
): string {
  if (!ok) return '所请求维度均未能取得有效观测结论，请核对主机状态与权限'
  const segs: string[] = []
  if (parts.cpu) {
    const cpuTxt =
      parts.cpu.usagePercent !== null
        ? `CPU ${parts.cpu.usagePercent.toFixed(1)}%`
        : `负载 ${parts.cpu.load1 ?? '—'}`
    segs.push(cpuTxt)
  }
  if (parts.memory) {
    segs.push(`内存 ${displayPercent(parts.memory.usedPercent, 0)}`)
  }
  if (parts.disk && parts.disk.maxUsedPercent !== null) {
    const inodePart =
      parts.disk.maxInodeUsedPercent !== null
        ? `/inode ${parts.disk.maxInodeUsedPercent.toFixed(0)}%`
        : ''
    segs.push(`磁盘峰值 ${parts.disk.maxUsedPercent.toFixed(0)}%${inodePart}`)
  }
  if (parts.gpu) {
    if (parts.gpu.status === 'available' && parts.gpu.count > 0) {
      const maxUtil = Math.max(
        ...parts.gpu.gpus.map((g) => g.utilizationGpuPercent ?? -1)
      )
      segs.push(`GPU ${parts.gpu.count}卡${maxUtil >= 0 ? `/${maxUtil.toFixed(0)}%` : ''}`)
    } else if (parts.gpu.status === 'no_gpu') {
      segs.push('无独立 GPU')
    } else if (parts.gpu.status === 'driver_missing') {
      segs.push('GPU 缺驱动')
    } else if (parts.gpu.status === 'permission_denied') {
      segs.push('GPU 权限受限')
    }
  }
  if (anomalies.length > 0) {
    segs.push(`异常 ${anomalies.length} 项`)
  }
  if (degraded) segs.push('部分降级')
  return segs.join('，') || '已完成只读状态采集'
}

function resolveOverallStatus(
  ok: boolean,
  degraded: boolean,
  anomalies: ServerHealthAnomaly[]
): ServerHealthLevel {
  if (!ok) return 'unavailable'
  if (anomalies.some((a) => a.severity === 'critical')) return 'critical'
  if (anomalies.some((a) => a.severity === 'warning')) return 'warning'
  if (degraded) return 'degraded'
  return 'healthy'
}

function buildFallbackParts(
  metrics: SshMetrics,
  sections: readonly ServerHealthSection[],
  reason: string
): {
  parts: Pick<ServerHealthSnapshot, 'cpu' | 'gpu' | 'memory' | 'disk' | 'network' | 'process'>
  missing: ServerHealthMissingItem[]
} {
  const ind = hostIndicators(metrics)
  const parts: Pick<ServerHealthSnapshot, 'cpu' | 'gpu' | 'memory' | 'disk' | 'network' | 'process'> = {}
  const missing: ServerHealthMissingItem[] = []

  for (const sec of sections) {
    if (sec === 'cpu') {
      if (ind.load1 !== null || coreCount(metrics.cpuCount) !== null || ind.hostUptimeSeconds !== null) {
        parts.cpu = {
          modelName: null,
          physicalCores: null,
          logicalCores: coreCount(metrics.cpuCount),
          arch: null,
          usagePercent: null,
          userPercent: null,
          systemPercent: null,
          iowaitPercent: null,
          idlePercent: null,
          perCorePercent: [],
          perCoreTruncated: false,
          load1: ind.load1,
          load5: nonnegative(metrics.load5),
          load15: nonnegative(metrics.load15),
          loadPerCpu: ind.loadPerCpu !== null ? Number(ind.loadPerCpu.toFixed(3)) : null,
          uptimeSeconds: ind.hostUptimeSeconds,
          osPrettyName: null,
          kernelRelease: null,
          hostname: null,
          timeSync: { synced: null, source: null, offsetMs: null, serverTimeIso: null, reason },
          topCpuProcesses: []
        }
      }
      missing.push({ section: 'cpu', item: 'python3', code: 'missing_tool', reason })
    } else if (sec === 'memory') {
      if (metrics.memoryTotal !== null || metrics.memoryUsed !== null) {
        parts.memory = {
          totalBytes: nonnegative(metrics.memoryTotal),
          usedBytes: nonnegative(metrics.memoryUsed),
          availableBytes: nonnegative(metrics.memoryAvailable),
          freeBytes: null,
          cachedBytes: null,
          buffersBytes: null,
          usedPercent: ind.memoryPercent !== null ? Number(ind.memoryPercent.toFixed(1)) : null,
          swapTotalBytes: null,
          swapUsedBytes: null,
          swapFreeBytes: null,
          swapUsedPercent: null,
          oomKillCount: null,
          recentOomEvents: [],
          oomLogUnavailableReason: reason
        }
      }
      missing.push({ section: 'memory', item: 'swap/oom', code: 'missing_tool', reason })
    } else if (sec === 'disk') {
      const hasDisk = metrics.diskTotal !== null && metrics.diskUsed !== null
      if (hasDisk) {
        const usedPct = ind.diskPercent !== null ? Number(ind.diskPercent.toFixed(1)) : null
        parts.disk = {
          mounts: [
            {
              device: 'root',
              mountPoint: '/',
              fsType: 'unknown',
              totalBytes: nonnegative(metrics.diskTotal),
              usedBytes: nonnegative(metrics.diskUsed),
              availableBytes:
                metrics.diskTotal !== null && metrics.diskUsed !== null
                  ? Math.max(0, metrics.diskTotal - metrics.diskUsed)
                  : null,
              usedPercent: usedPct,
              inodeTotal: null,
              inodeUsed: null,
              inodeUsedPercent: null,
              mountState: 'unknown'
            }
          ],
          maxUsedPercent: usedPct,
          maxUsedMount: '/',
          maxInodeUsedPercent: null,
          maxInodeMount: null,
          io: [],
          totalReadBytesPerSec: null,
          totalWriteBytesPerSec: null,
          storageHealth: {
            smart: { available: false, reason, devices: [] },
            raid: { available: false, summary: reason, arrays: [] },
            lvm: { available: false, reason, vgs: [] }
          }
        }
      }
      missing.push({ section: 'disk', item: 'inode/io/storageHealth', code: 'missing_tool', reason })
    } else if (sec === 'network') {
      if (metrics.netRxBytes !== null || metrics.netTxBytes !== null) {
        parts.network = {
          interfaces: [
            {
              name: 'aggregate',
              operState: 'unknown',
              speedMbps: null,
              ipv4: [],
              rxBytesPerSec: null,
              txBytesPerSec: null,
              rxTotalBytes: nonnegative(metrics.netRxBytes),
              txTotalBytes: nonnegative(metrics.netTxBytes),
              rxErrors: null,
              txErrors: null,
              rxDropped: null,
              txDropped: null
            }
          ],
          totalRxBytesPerSec: null,
          totalTxBytesPerSec: null,
          connections: {
            established: null,
            timeWait: null,
            closeWait: null,
            listen: null,
            synRecv: null,
            total: null
          },
          listeners: [],
          listenersTruncated: false,
          tcpStats: { retransSegs: null, inErrs: null, outRsts: null, retransRatePercent: null },
          dns: {
            ok: null,
            resolverCount: 0,
            nameservers: [],
            hostnameResolved: null,
            localhostResolved: null,
            latencyMs: null,
            note: reason
          }
        }
      }
      missing.push({ section: 'network', item: 'listeners/tcp/dns', code: 'missing_tool', reason })
    } else if (sec === 'gpu') {
      missing.push({ section: 'gpu', item: 'gpu', code: 'missing_tool', reason })
    } else if (sec === 'process') {
      missing.push({ section: 'process', item: 'process', code: 'missing_tool', reason })
    }
  }

  return { parts, missing }
}

export function buildServerHealthSnapshot(params: {
  connectionId: string
  connectionName: string
  env: Environment
  targetRevision: string
  requestedSections: ServerHealthSection[]
  topN: number
  collectedAt: number
  durationMs: number
  raw: ServerHealthRawProbe
}): ServerHealthSnapshot {
  const flag = { suspicious: false }
  let parts: Pick<ServerHealthSnapshot, 'cpu' | 'gpu' | 'memory' | 'disk' | 'network' | 'process'>
  let missing: ServerHealthMissingItem[]
  let pythonAvailable: boolean

  if (params.raw.kind === 'python') {
    pythonAvailable = true
    const data = params.raw.data
    parts = {
      ...(params.requestedSections.includes('cpu') ? { cpu: normalizeCpu(data.cpu, flag) } : {}),
      ...(params.requestedSections.includes('gpu') ? { gpu: normalizeGpu(data.gpu, flag) } : {}),
      ...(params.requestedSections.includes('memory') ? { memory: normalizeMemory(data.memory, flag) } : {}),
      ...(params.requestedSections.includes('disk') ? { disk: normalizeDisk(data.disk, flag) } : {}),
      ...(params.requestedSections.includes('network') ? { network: normalizeNetwork(data.network, flag) } : {}),
      ...(params.requestedSections.includes('process')
        ? { process: normalizeProcess(data.process, params.topN, flag) }
        : {})
    }
    missing = normalizeMissing(data.missing, flag)
  } else {
    pythonAvailable = false
    const fb = buildFallbackParts(params.raw.metrics, params.requestedSections, params.raw.reason)
    parts = fb.parts
    missing = fb.missing
  }

  const observedCount = params.requestedSections.filter((sec) => hasSectionObservation(sec, parts)).length
  const ok = observedCount > 0
  const degraded =
    !pythonAvailable ||
    missing.length > 0 ||
    observedCount < params.requestedSections.length ||
    (parts.gpu?.status === 'error')
  const anomalies = detectServerHealthAnomalies(parts)
  const overallStatus = resolveOverallStatus(ok, degraded, anomalies)
  const summary = summarizeSnapshot(parts, ok, degraded, anomalies)

  return {
    connectionId: params.connectionId,
    connectionName: sanitizeIdentifier(params.connectionName, 80) || params.connectionId,
    env: params.env,
    targetRevision: params.targetRevision,
    collectedAt: params.collectedAt,
    durationMs: Math.max(0, Math.round(params.durationMs)),
    ok,
    degraded,
    pythonAvailable,
    overallStatus,
    requestedSections: [...params.requestedSections],
    missing,
    anomalies,
    evidenceRef: `health:${randomUUID()}`,
    untrusted: true,
    suspicious: flag.suspicious,
    summary,
    ...parts
  }
}

export function extractTrendPoint(snapshot: ServerHealthSnapshot): ServerHealthTrendPoint {
  let gpuMaxUtilPercent: number | null = null
  let gpuVramUsedPercent: number | null = null
  let gpuMaxTempC: number | null = null
  if (snapshot.gpu && snapshot.gpu.status === 'available' && snapshot.gpu.gpus.length > 0) {
    const utils = snapshot.gpu.gpus
      .map((g) => g.utilizationGpuPercent)
      .filter((v): v is number => v !== null)
    const vrams = snapshot.gpu.gpus
      .map((g) => g.memoryUsedPercent)
      .filter((v): v is number => v !== null)
    const temps = snapshot.gpu.gpus
      .map((g) => g.temperatureC)
      .filter((v): v is number => v !== null)
    if (utils.length) gpuMaxUtilPercent = Math.max(...utils)
    if (vrams.length) gpuVramUsedPercent = Math.max(...vrams)
    if (temps.length) gpuMaxTempC = Math.max(...temps)
  }

  return {
    at: snapshot.collectedAt,
    cpuUsagePercent: snapshot.cpu?.usagePercent ?? null,
    load1: snapshot.cpu?.load1 ?? null,
    memoryUsedPercent: snapshot.memory?.usedPercent ?? null,
    diskMaxUsedPercent: snapshot.disk?.maxUsedPercent ?? null,
    diskMaxInodePercent: snapshot.disk?.maxInodeUsedPercent ?? null,
    diskReadBps: snapshot.disk?.totalReadBytesPerSec ?? null,
    diskWriteBps: snapshot.disk?.totalWriteBytesPerSec ?? null,
    netRxBps: snapshot.network?.totalRxBytesPerSec ?? null,
    netTxBps: snapshot.network?.totalTxBytesPerSec ?? null,
    gpuMaxUtilPercent,
    gpuVramUsedPercent,
    gpuMaxTempC
  }
}

function avgOf(values: (number | null)[]): number | null {
  const nums = values.filter((v): v is number => v !== null)
  if (!nums.length) return null
  return Number((nums.reduce((a, b) => a + b, 0) / nums.length).toFixed(1))
}

function maxOf(values: (number | null)[]): number | null {
  const nums = values.filter((v): v is number => v !== null)
  if (!nums.length) return null
  return Number(Math.max(...nums).toFixed(1))
}

export function computeTrendStats(points: readonly ServerHealthTrendPoint[]): ServerHealthTrendStats {
  return {
    cpuAvg: avgOf(points.map((p) => p.cpuUsagePercent)),
    cpuMax: maxOf(points.map((p) => p.cpuUsagePercent)),
    load1Max: maxOf(points.map((p) => p.load1)),
    memoryAvg: avgOf(points.map((p) => p.memoryUsedPercent)),
    memoryMax: maxOf(points.map((p) => p.memoryUsedPercent)),
    diskMaxUsedPercent: maxOf(points.map((p) => p.diskMaxUsedPercent)),
    diskMaxInodePercent: maxOf(points.map((p) => p.diskMaxInodePercent)),
    netPeakRxBps: maxOf(points.map((p) => p.netRxBps)),
    netPeakTxBps: maxOf(points.map((p) => p.netTxBps)),
    gpuAvgUtilPercent: avgOf(points.map((p) => p.gpuMaxUtilPercent)),
    gpuMaxVramPercent: maxOf(points.map((p) => p.gpuVramUsedPercent)),
    gpuMaxTempC: maxOf(points.map((p) => p.gpuMaxTempC))
  }
}

export function downsampleTrendPoints(
  points: readonly ServerHealthTrendPoint[],
  maxPoints = 36
): ServerHealthTrendPoint[] {
  if (points.length <= maxPoints) return [...points]
  const out: ServerHealthTrendPoint[] = []
  const step = (points.length - 1) / (maxPoints - 1)
  for (let i = 0; i < maxPoints; i += 1) {
    out.push(points[Math.round(i * step)])
  }
  return out
}

export function summarizeTrend(
  windowMinutes: 5 | 15 | 30,
  sampleCount: number,
  stats: ServerHealthTrendStats
): string {
  if (sampleCount === 0) {
    return `近 ${windowMinutes} 分钟当前会话尚无内存趋势采样，可先采集实时状态`
  }
  const parts: string[] = [`近 ${windowMinutes} 分钟共 ${sampleCount} 个采样点`]
  if (stats.cpuAvg !== null || stats.cpuMax !== null) {
    parts.push(`CPU 均值 ${stats.cpuAvg ?? '—'}% / 峰值 ${stats.cpuMax ?? '—'}%`)
  } else if (stats.load1Max !== null) {
    parts.push(`1m 负载峰值 ${stats.load1Max}`)
  }
  if (stats.memoryMax !== null) {
    parts.push(`内存峰值 ${stats.memoryMax}%`)
  }
  if (stats.diskMaxUsedPercent !== null) {
    parts.push(`磁盘峰值 ${stats.diskMaxUsedPercent}%`)
  }
  if (stats.gpuMaxVramPercent !== null || stats.gpuMaxTempC !== null) {
    parts.push(
      `GPU 显存峰值 ${stats.gpuMaxVramPercent ?? '—'}% / 最高温 ${stats.gpuMaxTempC ?? '—'}℃`
    )
  }
  return parts.join('，')
}

export function createTrendEvidenceRef(): string {
  return `health_trend:${randomUUID()}`
}

export type { ServerHealthSnapshotInput, ServerHealthHistoryInput }
