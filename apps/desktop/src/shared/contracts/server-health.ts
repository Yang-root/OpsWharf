import type { Environment } from './connections'

export const SERVER_HEALTH_SECTIONS = [
  'cpu',
  'gpu',
  'memory',
  'disk',
  'network',
  'process'
] as const

export type ServerHealthSection = (typeof SERVER_HEALTH_SECTIONS)[number]

export type ServerHealthLevel = 'healthy' | 'warning' | 'critical' | 'degraded' | 'unavailable'

export type ServerHealthGpuStatus =
  | 'available'
  | 'no_gpu'
  | 'driver_missing'
  | 'permission_denied'
  | 'error'

export type ServerHealthMissingCode =
  | 'missing_tool'
  | 'permission_denied'
  | 'unsupported'
  | 'timeout'
  | 'error'

export interface ServerHealthMissingItem {
  section: ServerHealthSection
  item: string
  code: ServerHealthMissingCode
  reason: string
}

export type ServerHealthAlertMetricHint = 'memoryPercent' | 'diskPercent' | 'load1' | 'loadPerCpu'

export interface ServerHealthAnomaly {
  id: string
  section: ServerHealthSection
  severity: 'warning' | 'critical'
  title: string
  detail: string
  /** 若可映射到一期既有 4 项 SSH 告警指标则提供提示；GPU/inode 等暂不支持指标不伪造映射。 */
  metricHint?: ServerHealthAlertMetricHint
  /** 建议告警阈值数值（仅 metricHint 存在时有效）。 */
  suggestedThreshold?: number
  /** GPU / inode 等暂不支持告警阈值时的诚实说明。 */
  alertUnsupportedHint?: string
}

export interface ServerHealthProcessItem {
  pid: number
  ppid: number
  user: string
  state: string
  cpuPercent: number | null
  memPercent: number | null
  rssBytes: number | null
  /** 仅进程短名 comm，严禁采集完整命令行参数 cmdline。 */
  comm: string
}

export interface ServerHealthTimeSync {
  synced: boolean | null
  source: string | null
  offsetMs: number | null
  serverTimeIso: string | null
  reason?: string
}

export interface ServerHealthCpu {
  modelName: string | null
  physicalCores: number | null
  logicalCores: number | null
  arch: string | null
  usagePercent: number | null
  userPercent: number | null
  systemPercent: number | null
  iowaitPercent: number | null
  idlePercent: number | null
  perCorePercent: number[]
  perCoreTruncated: boolean
  load1: number | null
  load5: number | null
  load15: number | null
  loadPerCpu: number | null
  uptimeSeconds: number | null
  osPrettyName: string | null
  kernelRelease: string | null
  hostname: string | null
  timeSync: ServerHealthTimeSync
  topCpuProcesses: ServerHealthProcessItem[]
}

export interface ServerHealthGpuEcc {
  volatileCorrected: number | null
  volatileUncorrected: number | null
  aggregateCorrected: number | null
  aggregateUncorrected: number | null
}

export interface ServerHealthGpuDevice {
  index: number
  uuid: string | null
  name: string
  utilizationGpuPercent: number | null
  utilizationMemoryPercent: number | null
  memoryUsedMiB: number | null
  memoryTotalMiB: number | null
  memoryUsedPercent: number | null
  temperatureC: number | null
  powerDrawW: number | null
  powerLimitW: number | null
  fanSpeedPercent: number | null
  pstate: string | null
  eccMode: string | null
  eccErrors: ServerHealthGpuEcc
  healthAlerts: string[]
}

export interface ServerHealthGpuProcess {
  gpuIndex: number | null
  pid: number
  processName: string
  usedMemoryMiB: number | null
}

export interface ServerHealthGpu {
  status: ServerHealthGpuStatus
  reason: string
  driverVersion: string | null
  cudaVersion: string | null
  count: number
  gpus: ServerHealthGpuDevice[]
  processes: ServerHealthGpuProcess[]
  suggestions: string[]
}

export interface ServerHealthMemory {
  totalBytes: number | null
  usedBytes: number | null
  availableBytes: number | null
  freeBytes: number | null
  cachedBytes: number | null
  buffersBytes: number | null
  usedPercent: number | null
  swapTotalBytes: number | null
  swapUsedBytes: number | null
  swapFreeBytes: number | null
  swapUsedPercent: number | null
  oomKillCount: number | null
  recentOomEvents: string[]
  oomLogUnavailableReason?: string
}

export interface ServerHealthMount {
  device: string
  mountPoint: string
  fsType: string
  totalBytes: number | null
  usedBytes: number | null
  availableBytes: number | null
  usedPercent: number | null
  inodeTotal: number | null
  inodeUsed: number | null
  inodeUsedPercent: number | null
  mountState: 'rw' | 'ro' | 'unknown'
}

export interface ServerHealthDiskIo {
  device: string
  readBytesPerSec: number | null
  writeBytesPerSec: number | null
  readIops: number | null
  writeIops: number | null
  avgAwaitMs: number | null
  utilPercent: number | null
}

export interface ServerHealthSmartDevice {
  device: string
  model: string | null
  health: 'PASSED' | 'FAILED' | 'UNKNOWN'
  tempC: number | null
  wearPercent: number | null
}

export interface ServerHealthRaidArray {
  name: string
  level: string | null
  state: string
  degraded: boolean
}

export interface ServerHealthLvmVg {
  name: string
  sizeBytes: number | null
  freeBytes: number | null
  pvCount: number | null
  lvCount: number | null
}

export interface ServerHealthDisk {
  mounts: ServerHealthMount[]
  maxUsedPercent: number | null
  maxUsedMount: string | null
  maxInodeUsedPercent: number | null
  maxInodeMount: string | null
  io: ServerHealthDiskIo[]
  totalReadBytesPerSec: number | null
  totalWriteBytesPerSec: number | null
  storageHealth: {
    smart: {
      available: boolean
      reason?: string
      truncated?: boolean
      devices: ServerHealthSmartDevice[]
    }
    raid: {
      available: boolean
      summary?: string
      arrays: ServerHealthRaidArray[]
    }
    lvm: {
      available: boolean
      reason?: string
      vgs: ServerHealthLvmVg[]
    }
  }
}

export interface ServerHealthNic {
  name: string
  operState: 'up' | 'down' | 'unknown'
  speedMbps: number | null
  ipv4: string[]
  rxBytesPerSec: number | null
  txBytesPerSec: number | null
  rxTotalBytes: number | null
  txTotalBytes: number | null
  rxErrors: number | null
  txErrors: number | null
  rxDropped: number | null
  txDropped: number | null
}

export interface ServerHealthListener {
  proto: string
  bindAddress: string
  port: number
  processName: string | null
}

export interface ServerHealthNetwork {
  interfaces: ServerHealthNic[]
  totalRxBytesPerSec: number | null
  totalTxBytesPerSec: number | null
  connections: {
    established: number | null
    timeWait: number | null
    closeWait: number | null
    listen: number | null
    synRecv: number | null
    total: number | null
  }
  listeners: ServerHealthListener[]
  listenersTruncated: boolean
  tcpStats: {
    retransSegs: number | null
    inErrs: number | null
    outRsts: number | null
    retransRatePercent: number | null
  }
  /** 零公网外联：仅解析 /etc/resolv.conf 与本机 hostname/localhost 本地解析。 */
  dns: {
    ok: boolean | null
    resolverCount: number
    nameservers: string[]
    hostnameResolved: boolean | null
    localhostResolved: boolean | null
    latencyMs: number | null
    note?: string
  }
}

export interface ServerHealthZombie {
  pid: number
  ppid: number
  user: string
  comm: string
}

export interface ServerHealthFailedUnit {
  unit: string
  loadState: string
  activeState: string
  subState: string
  description: string
}

export interface ServerHealthProcess {
  totalProcesses: number | null
  runningProcesses: number | null
  sleepingProcesses: number | null
  threadCount: number | null
  zombieCount: number
  zombies: ServerHealthZombie[]
  topCpu: ServerHealthProcessItem[]
  topMemory: ServerHealthProcessItem[]
  fd: {
    allocated: number | null
    max: number | null
    usedPercent: number | null
  }
  failedUnits: {
    available: boolean
    reason?: string
    count: number
    units: ServerHealthFailedUnit[]
  }
}

export interface ServerHealthSnapshot {
  connectionId: string
  connectionName: string
  env: Environment
  /** 对外契约统一为 connection.updatedAt；内部缓存失效由主进程 targetFingerprint 独立校验。 */
  targetRevision: string
  collectedAt: number
  durationMs: number
  /** 至少 1 个请求维度取得真实观测结论为 true；全部维度错误/超时/降级不可覆盖为 false。 */
  ok: boolean
  degraded: boolean
  pythonAvailable: boolean
  overallStatus: ServerHealthLevel
  requestedSections: ServerHealthSection[]
  missing: ServerHealthMissingItem[]
  anomalies: ServerHealthAnomaly[]
  /** 格式为 health:<uuid> */
  evidenceRef: string
  untrusted: true
  suspicious: boolean
  summary: string
  cpu?: ServerHealthCpu
  gpu?: ServerHealthGpu
  memory?: ServerHealthMemory
  disk?: ServerHealthDisk
  network?: ServerHealthNetwork
  process?: ServerHealthProcess
}

export interface ServerHealthTrendPoint {
  at: number
  cpuUsagePercent: number | null
  load1: number | null
  memoryUsedPercent: number | null
  diskMaxUsedPercent: number | null
  diskMaxInodePercent: number | null
  diskReadBps: number | null
  diskWriteBps: number | null
  netRxBps: number | null
  netTxBps: number | null
  gpuMaxUtilPercent: number | null
  gpuVramUsedPercent: number | null
  gpuMaxTempC: number | null
}

export interface ServerHealthTrendStats {
  cpuAvg: number | null
  cpuMax: number | null
  load1Max: number | null
  memoryAvg: number | null
  memoryMax: number | null
  diskMaxUsedPercent: number | null
  diskMaxInodePercent: number | null
  netPeakRxBps: number | null
  netPeakTxBps: number | null
  gpuAvgUtilPercent: number | null
  gpuMaxVramPercent: number | null
  gpuMaxTempC: number | null
}

export interface ServerHealthSnapshotInput {
  connectionId: string
  sections?: ServerHealthSection[]
  topN?: number
  expectedRevision?: string
}

export interface ServerHealthHistoryInput {
  connectionId: string
  minutes?: 5 | 15 | 30
}

export interface ServerHealthHistoryResult {
  connectionId: string
  connectionName: string
  targetRevision: string
  windowMinutes: 5 | 15 | 30
  sampleCount: number
  updatedAt: number | null
  stale: boolean
  stats: ServerHealthTrendStats
  points: ServerHealthTrendPoint[]
  summary: string
  note?: string
}

export interface ServerHealthCancelInput {
  connectionId: string
}

export interface ServerHealthApi {
  snapshot: (input: ServerHealthSnapshotInput) => Promise<ServerHealthSnapshot>
  history: (input: ServerHealthHistoryInput) => Promise<ServerHealthHistoryResult>
  cancel: (input: ServerHealthCancelInput) => Promise<void>
}
