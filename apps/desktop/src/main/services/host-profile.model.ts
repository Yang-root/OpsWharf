import { randomUUID } from 'node:crypto'
import type {
  HostProfileApp,
  HostProfileApps,
  HostProfileCertificate,
  HostProfileCertificates,
  HostProfileCompute,
  HostProfileContainer,
  HostProfileContainers,
  HostProfileCronEntry,
  HostProfileData,
  HostProfileDatabase,
  HostProfileDatabases,
  HostProfileFindQuery,
  HostProfileFindResult,
  HostProfileGpuItem,
  HostProfileListener,
  HostProfileMount,
  HostProfileNetwork,
  HostProfileNetworkInterface,
  HostProfilePortMapping,
  HostProfileScheduled,
  HostProfileSection,
  HostProfileServiceItem,
  HostProfileServices,
  HostProfileStorage,
  HostProfileSystem,
  HostProfileTimer
} from '../../shared/api'
import { HOST_PROFILE_SECTIONS } from '../../shared/contracts/host-profile'
import { sshEvidence } from './ssh-evidence'

const SECTION_SET = new Set<string>(HOST_PROFILE_SECTIONS)
const CONTROL_RE = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g

export const HOST_PROFILE_LIMITS = {
  mounts: 30,
  interfaces: 20,
  listeners: 50,
  services: 50,
  containers: 40,
  databases: 20,
  cron: 30,
  timers: 20,
  certificates: 10,
  apps: 30,
  mappings: 60,
  findMatches: 20
} as const

export interface NormalizedHostProfileInput {
  connectionId: string
  sections: HostProfileSection[]
  refresh: boolean
  expectedRevision?: string
}

export interface NormalizedHostProfileFindInput {
  connectionId: string
  port?: number
  service?: string
  application?: string
  text?: string
  refresh: boolean
  expectedRevision?: string
}

export interface NormalizedHostProfilePayload {
  data: HostProfileData
  warnings: string[]
  truncated: boolean
}

function assertObject(input: unknown, label: string): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error(`${label}必须是对象`)
  }
  return input as Record<string, unknown>
}

function cleanText(value: unknown, maxLength: number): string {
  if (value === undefined || value === null) return ''
  const text = typeof value === 'string' ? value : String(value)
  let safe = text
  try {
    safe = sshEvidence(text, maxLength * 2).text
  } catch {
    safe = text
  }
  safe = safe.replace(CONTROL_RE, ' ').replace(/\s+/g, ' ').trim()
  return safe.slice(0, maxLength)
}

function cleanString(value: unknown, maxLength: number): string {
  return cleanText(value, maxLength)
}

function finiteNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  return null
}

function finiteInt(value: unknown): number | null {
  const number = finiteNumber(value)
  if (number === null || !Number.isInteger(number)) return null
  return number
}

function clampPercent(value: unknown): number | null {
  const number = finiteNumber(value)
  if (number === null) return null
  return Math.max(0, Math.min(100, Math.round(number * 10) / 10))
}

function nonnegative(value: unknown): number | null {
  const number = finiteNumber(value)
  if (number === null || number < 0) return null
  return number
}

function boolValue(value: unknown): boolean {
  return value === true
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  return value as Record<string, unknown>
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

export function validateHostProfileInput(input: unknown): NormalizedHostProfileInput {
  const obj = assertObject(input, '主机画像参数')
  for (const key of Object.keys(obj)) {
    if (!['connectionId', 'sections', 'refresh', 'expectedRevision'].includes(key)) {
      throw new Error(`主机画像参数包含不支持的字段：${key}`)
    }
  }
  const connectionId = cleanString(obj.connectionId, 129)
  const normalizedId = typeof obj.connectionId === 'string' ? obj.connectionId.trim() : ''
  if (!connectionId || normalizedId.length > 128) {
    throw new Error('请选择有效的 SSH 连接')
  }
  let sections: HostProfileSection[] = [...HOST_PROFILE_SECTIONS]
  if (obj.sections !== undefined) {
    if (!Array.isArray(obj.sections) || obj.sections.length === 0) {
      throw new Error('sections 必须是非空的有效画像维度数组')
    }
    const seen = new Set<HostProfileSection>()
    for (const item of obj.sections) {
      if (typeof item !== 'string' || !SECTION_SET.has(item)) {
        throw new Error(`不支持的画像维度：${String(item)}`)
      }
      const section = item as HostProfileSection
      if (seen.has(section)) throw new Error(`画像维度重复：${section}`)
      seen.add(section)
    }
    sections = [...seen]
  }
  if (obj.refresh !== undefined && typeof obj.refresh !== 'boolean') {
    throw new Error('refresh 必须是布尔值')
  }
  let expectedRevision: string | undefined
  if (obj.expectedRevision !== undefined) {
    if (typeof obj.expectedRevision !== 'string' || !obj.expectedRevision.trim()) {
      throw new Error('expectedRevision 必须是非空字符串')
    }
    expectedRevision = obj.expectedRevision.trim()
  }
  return {
    connectionId: normalizedId,
    sections,
    refresh: obj.refresh === true,
    ...(expectedRevision ? { expectedRevision } : {})
  }
}

export function validateHostProfileFindInput(input: unknown): NormalizedHostProfileFindInput {
  const obj = assertObject(input, '主机画像查询参数')
  for (const key of Object.keys(obj)) {
    if (!['connectionId', 'port', 'service', 'application', 'text', 'refresh', 'expectedRevision'].includes(key)) {
      throw new Error(`主机画像查询包含不支持的字段：${key}`)
    }
  }
  const normalizedId = typeof obj.connectionId === 'string' ? obj.connectionId.trim() : ''
  if (!normalizedId || normalizedId.length > 128) {
    throw new Error('请选择有效的 SSH 连接')
  }
  let port: number | undefined
  if (obj.port !== undefined) {
    if (typeof obj.port !== 'number' || !Number.isInteger(obj.port) || obj.port < 1 || obj.port > 65535) {
      throw new Error('port 必须是 1–65535 的整数')
    }
    port = obj.port
  }
  const normalized: NormalizedHostProfileFindInput = {
    connectionId: normalizedId,
    refresh: obj.refresh === true
  }
  if (port !== undefined) normalized.port = port
  for (const field of ['service', 'application', 'text'] as const) {
    const value = obj[field]
    if (value === undefined) continue
    if (typeof value !== 'string') throw new Error(`${field} 必须是字符串`)
    const text = value.trim()
    if (!text) throw new Error(`${field} 不能为空`)
    if (text.length > 64) throw new Error(`${field} 长度不能超过 64`)
    normalized[field] = text
  }
  if (typeof obj.refresh !== 'boolean' && obj.refresh !== undefined) {
    throw new Error('refresh 必须是布尔值')
  }
  if (obj.expectedRevision !== undefined) {
    if (typeof obj.expectedRevision !== 'string' || !obj.expectedRevision.trim()) {
      throw new Error('expectedRevision 必须是非空字符串')
    }
    normalized.expectedRevision = obj.expectedRevision.trim()
  }
  return normalized
}

function normalizeSystem(raw: unknown): HostProfileSystem {
  const data = asRecord(raw)
  return {
    hostname: cleanString(data.hostname, 120),
    osName: cleanString(data.osName, 120),
    osId: cleanString(data.osId, 40),
    osVersion: cleanString(data.osVersion, 40),
    kernel: cleanString(data.kernel, 80),
    arch: cleanString(data.arch, 40),
    uptimeSec: nonnegative(data.uptimeSec),
    timezone: cleanString(data.timezone, 40),
    shell: cleanString(data.shell, 80),
    packageManagers: asArray(data.packageManagers)
      .map((item) => cleanString(item, 40))
      .filter(Boolean)
      .slice(0, 10),
    initSystem: cleanString(data.initSystem, 40)
  }
}

function normalizeGpuItem(raw: unknown): HostProfileGpuItem {
  const item = asRecord(raw)
  return {
    name: cleanString(item.name, 120),
    driverVersion: cleanString(item.driverVersion, 40),
    memoryTotalMb: nonnegative(item.memoryTotalMb)
  }
}

function normalizeCompute(raw: unknown): HostProfileCompute {
  const data = asRecord(raw)
  const memory = asRecord(data.memory)
  const gpu = asRecord(data.gpu)
  const total = nonnegative(memory.totalBytes)
  const available = nonnegative(memory.availableBytes)
  let usedPercent = clampPercent(memory.usedPercent)
  if (usedPercent === null && total && available !== null && total > 0) {
    usedPercent = Math.round(((total - available) / total) * 1000) / 10
  }
  return {
    cpuModel: cleanString(data.cpuModel, 160),
    cores: finiteInt(data.cores),
    loadAverage: asArray(data.loadAverage)
      .map((item) => finiteNumber(item))
      .filter((item): item is number => item !== null && item >= 0)
      .slice(0, 3),
    memory: {
      totalBytes: total,
      availableBytes: available,
      usedPercent
    },
    gpu: {
      available: boolValue(gpu.available),
      items: asArray(gpu.items).slice(0, 8).map(normalizeGpuItem),
      reason: cleanString(gpu.reason, 180)
    }
  }
}

function normalizeMount(raw: unknown): HostProfileMount {
  const item = asRecord(raw)
  return {
    device: cleanString(item.device, 120),
    mountPoint: cleanString(item.mountPoint, 160),
    fsType: cleanString(item.fsType, 40),
    totalBytes: nonnegative(item.totalBytes),
    usedBytes: nonnegative(item.usedBytes),
    usedPercent: clampPercent(item.usedPercent),
    inodeUsedPercent: clampPercent(item.inodeUsedPercent),
    readonly: boolValue(item.readonly)
  }
}

function normalizeStorage(raw: unknown): HostProfileStorage {
  const data = asRecord(raw)
  return {
    mounts: asArray(data.mounts).slice(0, HOST_PROFILE_LIMITS.mounts).map(normalizeMount),
    totalCount: nonnegative(data.totalCount) ?? 0
  }
}

function normalizeNetworkInterface(raw: unknown): HostProfileNetworkInterface {
  const item = asRecord(raw)
  return {
    name: cleanString(item.name, 64),
    state: cleanString(item.state, 40),
    addresses: asArray(item.addresses)
      .map((address) => cleanString(address, 60))
      .filter(Boolean)
      .slice(0, 4),
    mtu: finiteInt(item.mtu)
  }
}

function normalizeListener(raw: unknown): HostProfileListener {
  const item = asRecord(raw)
  return {
    protocol: cleanString(item.protocol, 16),
    address: cleanString(item.address, 80),
    port: finiteInt(item.port) ?? 0,
    process: cleanString(item.process, 80),
    pid: finiteInt(item.pid)
  }
}

function normalizeNetwork(raw: unknown): HostProfileNetwork {
  const data = asRecord(raw)
  const listeners = asArray(data.listeners)
    .map(normalizeListener)
    .filter((item) => item.port >= 1 && item.port <= 65535)
    .slice(0, HOST_PROFILE_LIMITS.listeners)
  return {
    interfaces: asArray(data.interfaces).slice(0, HOST_PROFILE_LIMITS.interfaces).map(normalizeNetworkInterface),
    listeners,
    totalListenerCount: nonnegative(data.totalListenerCount) ?? listeners.length
  }
}

function normalizeServiceItem(raw: unknown): HostProfileServiceItem {
  const item = asRecord(raw)
  return {
    unit: cleanString(item.unit, 120),
    load: cleanString(item.load, 20),
    active: cleanString(item.active, 20),
    sub: cleanString(item.sub, 20),
    description: cleanString(item.description, 140)
  }
}

function normalizeServices(raw: unknown): HostProfileServices {
  const data = asRecord(raw)
  const items = asArray(data.items).slice(0, HOST_PROFILE_LIMITS.services).map(normalizeServiceItem)
  return {
    available: boolValue(data.available),
    items,
    totalCount: nonnegative(data.totalCount) ?? items.length,
    reason: cleanString(data.reason, 180)
  }
}

function normalizeContainer(raw: unknown): HostProfileContainer {
  const item = asRecord(raw)
  return {
    name: cleanString(item.name, 80),
    image: cleanString(item.image, 160),
    status: cleanString(item.status, 80),
    ports: cleanString(item.ports, 240)
  }
}

function normalizeContainers(raw: unknown): HostProfileContainers {
  const data = asRecord(raw)
  const items = asArray(data.items).slice(0, HOST_PROFILE_LIMITS.containers).map(normalizeContainer)
  return {
    available: boolValue(data.available),
    items,
    totalCount: nonnegative(data.totalCount) ?? items.length,
    reason: cleanString(data.reason, 180)
  }
}

function normalizeDatabase(raw: unknown): HostProfileDatabase {
  const item = asRecord(raw)
  const source = item.source === 'service' || item.source === 'container' ? item.source : 'listener'
  return {
    engine: cleanString(item.engine, 60),
    source,
    name: cleanString(item.name, 120),
    port: finiteInt(item.port),
    process: cleanString(item.process, 80),
    container: cleanString(item.container, 80),
    service: cleanString(item.service, 120)
  }
}

function normalizeDatabases(raw: unknown): HostProfileDatabases {
  const data = asRecord(raw)
  const items = asArray(data.items).slice(0, HOST_PROFILE_LIMITS.databases).map(normalizeDatabase)
  return {
    items,
    totalCount: nonnegative(data.totalCount) ?? items.length
  }
}

function normalizeCronEntry(raw: unknown): HostProfileCronEntry {
  const item = asRecord(raw)
  return {
    source: cleanString(item.source, 160),
    user: cleanString(item.user, 60),
    schedule: cleanString(item.schedule, 120),
    command: cleanString(item.command, 220)
  }
}

function normalizeTimer(raw: unknown): HostProfileTimer {
  const item = asRecord(raw)
  return {
    unit: cleanString(item.unit, 120),
    next: cleanString(item.next, 120),
    activates: cleanString(item.activates, 120)
  }
}

function normalizeScheduled(raw: unknown): HostProfileScheduled {
  const data = asRecord(raw)
  const cron = asArray(data.cron).slice(0, HOST_PROFILE_LIMITS.cron).map(normalizeCronEntry)
  const timers = asArray(data.timers).slice(0, HOST_PROFILE_LIMITS.timers).map(normalizeTimer)
  return {
    cron,
    timers,
    totalCount: nonnegative(data.totalCount) ?? cron.length + timers.length
  }
}

function normalizeCertificate(raw: unknown): HostProfileCertificate {
  const item = asRecord(raw)
  return {
    path: cleanString(item.path, 180),
    subject: cleanString(item.subject, 180),
    issuer: cleanString(item.issuer, 180),
    notAfter: cleanString(item.notAfter, 80),
    sha256: cleanString(item.sha256, 100)
  }
}

function normalizeCertificates(raw: unknown): HostProfileCertificates {
  const data = asRecord(raw)
  const items = asArray(data.items).slice(0, HOST_PROFILE_LIMITS.certificates).map(normalizeCertificate)
  return {
    scannedDirectories: asArray(data.scannedDirectories)
      .map((item) => cleanString(item, 120))
      .filter(Boolean)
      .slice(0, 10),
    items,
    totalCount: nonnegative(data.totalCount) ?? items.length
  }
}

function normalizeApp(raw: unknown): HostProfileApp {
  const item = asRecord(raw)
  return {
    name: cleanString(item.name, 100),
    path: cleanString(item.path, 180),
    kind: cleanString(item.kind, 40),
    markers: asArray(item.markers)
      .map((marker) => cleanString(marker, 60))
      .filter(Boolean)
      .slice(0, 10)
  }
}

function normalizeApps(raw: unknown): HostProfileApps {
  const data = asRecord(raw)
  const items = asArray(data.items).slice(0, HOST_PROFILE_LIMITS.apps).map(normalizeApp)
  return {
    roots: asArray(data.roots)
      .map((item) => cleanString(item, 120))
      .filter(Boolean)
      .slice(0, 10),
    items,
    totalCount: nonnegative(data.totalCount) ?? items.length
  }
}

export function normalizeHostProfile(raw: Record<string, unknown>): NormalizedHostProfilePayload {
  const data = asRecord(raw.data)
  const profile: HostProfileData = {}
  if (data.system !== undefined) profile.system = normalizeSystem(data.system)
  if (data.compute !== undefined) profile.compute = normalizeCompute(data.compute)
  if (data.storage !== undefined) profile.storage = normalizeStorage(data.storage)
  if (data.network !== undefined) profile.network = normalizeNetwork(data.network)
  if (data.services !== undefined) profile.services = normalizeServices(data.services)
  if (data.containers !== undefined) profile.containers = normalizeContainers(data.containers)
  if (data.databases !== undefined) profile.databases = normalizeDatabases(data.databases)
  if (data.scheduled !== undefined) profile.scheduled = normalizeScheduled(data.scheduled)
  if (data.certificates !== undefined) profile.certificates = normalizeCertificates(data.certificates)
  if (data.apps !== undefined) profile.apps = normalizeApps(data.apps)
  const warnings = asArray(raw.warnings)
    .map((item) => cleanString(item, 180))
    .filter(Boolean)
    .slice(0, 20)
  return { data: profile, warnings, truncated: boolValue(raw.truncated) }
}

export function filterHostProfile(
  profile: HostProfileData,
  sections: readonly HostProfileSection[]
): HostProfileData {
  const filtered: HostProfileData = {}
  for (const section of sections) {
    if (section in profile) {
      ;(filtered as Record<string, unknown>)[section] = profile[section]
    }
  }
  return filtered
}

export function availableHostProfileSections(profile: HostProfileData): HostProfileSection[] {
  return HOST_PROFILE_SECTIONS.filter((section) => section in profile)
}

export function createHostProfileEvidenceRef(): string {
  return 'host_profile:' + randomUUID()
}

function joinUnique(values: Array<string | undefined | null>): string {
  return [...new Set(values.filter((item): item is string => Boolean(item)))].join(', ')
}

function containerPublishedPorts(portText: string): number[] {
  const ports = new Set<number>()
  const pattern = /:(\d+)->/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(portText)) !== null) {
    const port = Number(match[1])
    if (Number.isInteger(port) && port >= 1 && port <= 65535) ports.add(port)
  }
  return [...ports]
}

export function buildHostProfilePortMappings(profile: HostProfileData): HostProfilePortMapping[] {
  const mappings = new Map<number, HostProfilePortMapping>()
  function ensure(port: number): HostProfilePortMapping {
    let mapping = mappings.get(port)
    if (!mapping) {
      mapping = {
        port,
        protocol: '',
        address: '',
        process: '',
        pid: null,
        service: '',
        container: '',
        database: ''
      }
      mappings.set(port, mapping)
    }
    return mapping
  }
  for (const listener of profile.network?.listeners ?? []) {
    if (listener.port < 1 || listener.port > 65535) continue
    const mapping = ensure(listener.port)
    mapping.protocol = joinUnique([mapping.protocol, listener.protocol])
    mapping.address = joinUnique([mapping.address, listener.address])
    mapping.process = joinUnique([mapping.process, listener.process])
    if (mapping.pid === null && listener.pid !== null) mapping.pid = listener.pid
  }
  for (const database of profile.databases?.items ?? []) {
    if (database.port === null || database.port < 1 || database.port > 65535) continue
    const mapping = ensure(database.port)
    mapping.database = joinUnique([mapping.database, database.engine])
    mapping.process = joinUnique([mapping.process, database.process])
    mapping.service = joinUnique([mapping.service, database.service])
    mapping.container = joinUnique([mapping.container, database.container])
  }
  for (const container of profile.containers?.items ?? []) {
    for (const port of containerPublishedPorts(container.ports)) {
      const mapping = ensure(port)
      mapping.container = joinUnique([mapping.container, container.name])
    }
  }
  const services = profile.services?.items ?? []
  for (const mapping of mappings.values()) {
    if (!mapping.process) continue
    const process = mapping.process.split(', ')[0]?.toLowerCase() ?? ''
    if (process.length < 3) continue
    const matched = services.find((service) => {
      const base = service.unit.replace(/\.service$/, '').toLowerCase()
      return base === process || base.includes(process) || process.includes(base)
    })
    if (matched) mapping.service = joinUnique([mapping.service, matched.unit])
  }
  return [...mappings.values()].sort((a, b) => a.port - b.port).slice(0, HOST_PROFILE_LIMITS.mappings)
}

function containsLower(haystack: string, needle: string): boolean {
  return haystack.toLowerCase().includes(needle.toLowerCase())
}

function mappingHaystack(mapping: HostProfilePortMapping): string {
  return [mapping.port, mapping.protocol, mapping.address, mapping.process, mapping.service, mapping.container, mapping.database]
    .filter((item) => item !== null && item !== undefined && item !== '')
    .join(' ')
}

export function findInHostProfile(
  profile: HostProfileData,
  input: {
    port?: number
    service?: string
    application?: string
    text?: string
  }
): {
  query: HostProfileFindQuery
  portMappings: HostProfilePortMapping[]
  matches: HostProfileFindResult['matches']
  totalMatches: number
  summary: string
} {
  const query: HostProfileFindQuery = {}
  if (input.port !== undefined) query.port = input.port
  if (input.service) query.service = input.service
  if (input.application) query.application = input.application
  if (input.text) query.text = input.text

  const allMappings = buildHostProfilePortMappings(profile)
  const matchedPorts = allMappings.filter((mapping) => {
    if (query.port !== undefined && mapping.port !== query.port) return false
    if (query.service && !containsLower(mappingHaystack(mapping), query.service)) return false
    if (query.text && !containsLower(mappingHaystack(mapping), query.text)) return false
    return true
  })
  const matchedPortSet = new Set(matchedPorts.map((mapping) => mapping.port))

  const services = (profile.services?.items ?? []).filter((service) => {
    const haystack = [service.unit, service.description, service.active, service.sub].join(' ')
    if (query.service && !containsLower(haystack, query.service)) return false
    if (query.text && !containsLower(haystack, query.text)) return false
    if (query.port !== undefined) {
      return matchedPorts.some(
        (mapping) => mapping.service && mapping.service.split(', ').includes(service.unit)
      )
    }
    return true
  })
  const apps = query.port !== undefined
    ? []
    : (profile.apps?.items ?? []).filter((app) => {
        const haystack = [app.name, app.path, app.kind, ...app.markers].join(' ')
        if (query.application && !containsLower(haystack, query.application)) return false
        if (query.text && !containsLower(haystack, query.text)) return false
        if (query.service && !containsLower(haystack, query.service)) return false
        return true
      })
  const containers = (profile.containers?.items ?? []).filter((container) => {
    const haystack = [container.name, container.image, container.status, container.ports].join(' ')
    if (query.text && !containsLower(haystack, query.text)) return false
    if (query.service && !containsLower(haystack, query.service)) return false
    if (query.port !== undefined) {
      return matchedPorts.some(
        (mapping) => mapping.container && mapping.container.split(', ').includes(container.name)
      )
    }
    return true
  })
  const databases = (profile.databases?.items ?? []).filter((database) => {
    const haystack = [database.engine, database.name, database.process, database.container, database.service, database.port ?? ''].join(' ')
    if (query.port !== undefined && database.port !== query.port) return false
    if (query.service && !containsLower(haystack, query.service)) return false
    if (query.text && !containsLower(haystack, query.text)) return false
    return true
  })

  const limitedPorts = matchedPorts.slice(0, HOST_PROFILE_LIMITS.findMatches)
  const limitedServices = services.slice(0, HOST_PROFILE_LIMITS.findMatches)
  const limitedApps = apps.slice(0, HOST_PROFILE_LIMITS.findMatches)
  const limitedContainers = containers.slice(0, HOST_PROFILE_LIMITS.findMatches)
  const limitedDatabases = databases.slice(0, HOST_PROFILE_LIMITS.findMatches)
  const totalMatches =
    matchedPorts.length + services.length + apps.length + containers.length + databases.length
  const descriptors: string[] = []
  if (query.port !== undefined) descriptors.push(`端口 ${query.port}`)
  if (query.service) descriptors.push(`服务「${query.service}」`)
  if (query.application) descriptors.push(`应用「${query.application}」`)
  if (query.text) descriptors.push(`文本「${query.text}」`)
  const scope = descriptors.length > 0 ? descriptors.join('、') : '全部画像'
  const summary =
    totalMatches > 0
      ? `主机画像匹配（${scope}）：端口映射 ${matchedPorts.length} 个、服务 ${services.length} 个、应用 ${apps.length} 个、容器 ${containers.length} 个、数据库 ${databases.length} 个`
      : `主机画像未找到匹配项（${scope}），不要编造；可尝试刷新画像或调整查询条件`

  return {
    query,
    portMappings: allMappings,
    matches: {
      ports: limitedPorts,
      services: limitedServices,
      applications: limitedApps,
      containers: limitedContainers,
      databases: limitedDatabases
    },
    totalMatches,
    summary: `${summary}${matchedPortSet.size > limitedPorts.length ? '（端口结果已截断）' : ''}`
  }
}
