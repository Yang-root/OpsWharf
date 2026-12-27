import type { Environment } from './connections'

export const HOST_PROFILE_SECTIONS = [
  'system',
  'compute',
  'storage',
  'network',
  'services',
  'containers',
  'databases',
  'scheduled',
  'certificates',
  'apps'
] as const

export type HostProfileSection = (typeof HOST_PROFILE_SECTIONS)[number]

export interface HostProfileInput {
  connectionId: string
  sections?: HostProfileSection[]
  refresh?: boolean
  expectedRevision?: string
}

export interface HostProfileFindInput {
  connectionId: string
  port?: number
  service?: string
  application?: string
  text?: string
  refresh?: boolean
  expectedRevision?: string
}

export interface HostProfileSystem {
  hostname: string
  osName: string
  osId: string
  osVersion: string
  kernel: string
  arch: string
  uptimeSec: number | null
  timezone: string
  shell: string
  packageManagers: string[]
  initSystem: string
}

export interface HostProfileGpuItem {
  name: string
  driverVersion: string
  memoryTotalMb: number | null
}

export interface HostProfileCompute {
  cpuModel: string
  cores: number | null
  loadAverage: number[]
  memory: {
    totalBytes: number | null
    availableBytes: number | null
    usedPercent: number | null
  }
  gpu: {
    available: boolean
    items: HostProfileGpuItem[]
    reason: string
  }
}

export interface HostProfileMount {
  device: string
  mountPoint: string
  fsType: string
  totalBytes: number | null
  usedBytes: number | null
  usedPercent: number | null
  inodeUsedPercent: number | null
  readonly: boolean
}

export interface HostProfileStorage {
  mounts: HostProfileMount[]
  totalCount: number
}

export interface HostProfileNetworkInterface {
  name: string
  state: string
  addresses: string[]
  mtu: number | null
}

export interface HostProfileListener {
  protocol: string
  address: string
  port: number
  process: string
  pid: number | null
}

export interface HostProfileNetwork {
  interfaces: HostProfileNetworkInterface[]
  listeners: HostProfileListener[]
  totalListenerCount: number
}

export interface HostProfileServiceItem {
  unit: string
  load: string
  active: string
  sub: string
  description: string
}

export interface HostProfileServices {
  available: boolean
  items: HostProfileServiceItem[]
  totalCount: number
  reason: string
}

export interface HostProfileContainer {
  name: string
  image: string
  status: string
  ports: string
}

export interface HostProfileContainers {
  available: boolean
  items: HostProfileContainer[]
  totalCount: number
  reason: string
}

export interface HostProfileDatabase {
  engine: string
  source: 'listener' | 'service' | 'container'
  name: string
  port: number | null
  process: string
  container: string
  service: string
}

export interface HostProfileDatabases {
  items: HostProfileDatabase[]
  totalCount: number
}

export interface HostProfileCronEntry {
  source: string
  user: string
  schedule: string
  command: string
}

export interface HostProfileTimer {
  unit: string
  next: string
  activates: string
}

export interface HostProfileScheduled {
  cron: HostProfileCronEntry[]
  timers: HostProfileTimer[]
  totalCount: number
}

export interface HostProfileCertificate {
  path: string
  subject: string
  issuer: string
  notAfter: string
  sha256: string
}

export interface HostProfileCertificates {
  scannedDirectories: string[]
  items: HostProfileCertificate[]
  totalCount: number
}

export interface HostProfileApp {
  name: string
  path: string
  kind: string
  markers: string[]
}

export interface HostProfileApps {
  roots: string[]
  items: HostProfileApp[]
  totalCount: number
}

export interface HostProfileData {
  system?: HostProfileSystem
  compute?: HostProfileCompute
  storage?: HostProfileStorage
  network?: HostProfileNetwork
  services?: HostProfileServices
  containers?: HostProfileContainers
  databases?: HostProfileDatabases
  scheduled?: HostProfileScheduled
  certificates?: HostProfileCertificates
  apps?: HostProfileApps
}

export interface HostProfileResult {
  version: 1
  connectionId: string
  connectionName: string
  env: Environment
  targetRevision: string
  source: 'live' | 'cache'
  collectedAt: string
  sections: HostProfileSection[]
  availableSections: HostProfileSection[]
  missingSections: HostProfileSection[]
  profile: HostProfileData
  warnings: string[]
  truncated: boolean
  untrusted: true
  evidenceRef: string
  note: string
}

export interface HostProfilePortMapping {
  port: number
  protocol: string
  address: string
  process: string
  pid: number | null
  service: string
  container: string
  database: string
}

export interface HostProfileFindQuery {
  port?: number
  service?: string
  application?: string
  text?: string
}

export interface HostProfileFindResult {
  connectionId: string
  connectionName: string
  env: Environment
  targetRevision: string
  source: 'live' | 'cache'
  collectedAt: string
  query: HostProfileFindQuery
  portMappings: HostProfilePortMapping[]
  matches: {
    ports: HostProfilePortMapping[]
    services: HostProfileServiceItem[]
    applications: HostProfileApp[]
    containers: HostProfileContainer[]
    databases: HostProfileDatabase[]
  }
  totalMatches: number
  summary: string
  warnings: string[]
  untrusted: true
  evidenceRef: string
  note: string
}
