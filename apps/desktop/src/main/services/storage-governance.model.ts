import type {
  Environment,
  StorageCandidate,
  StorageCleanupPathResult,
  StorageCleanupPrepareInput,
  StorageCleanupRejected,
  StorageCleanupTarget,
  StorageRetentionRule,
  StorageRootStatus,
  StorageScanInput,
  StorageScanReport,
  StorageScanRoot,
  StorageScanSummary
} from '../../shared/api'
import { posixQuote } from '../connectors/ssh.connector'

export const STORAGE_MAX_ROOTS = 5
export const STORAGE_MAX_DEPTH = 5
export const STORAGE_MIN_DEPTH = 1
export const STORAGE_MAX_CANDIDATES = 200
export const STORAGE_MAX_CLEANUP_PATHS = 200
export const STORAGE_MAX_ROOT_LENGTH = 512
export const STORAGE_MAX_PATH_LENGTH = 1024
export const STORAGE_CLEANUP_TTL_MS = 5 * 60_000

export const DEFAULT_STORAGE_MAX_DEPTH = 3
export const DEFAULT_STORAGE_ACTIVE_MINUTES = 60
export const DEFAULT_STORAGE_GROWTH_DAYS = 7
export const DEFAULT_STORAGE_LOG_RETENTION_DAYS = 7
export const DEFAULT_STORAGE_ARCHIVE_RETENTION_DAYS = 30
export const DEFAULT_STORAGE_LARGE_FILE_MB = 512
export const DEFAULT_STORAGE_LARGE_FILE_AGE_DAYS = 7

const DAY_MS = 86_400_000
const MB = 1024 * 1024
const LOG_MIN_SIZE_BYTES = MB
const ARCHIVE_MIN_SIZE_BYTES = MB

/** 系统与受保护目录：不进入扫描、不进入候选、不可清理。 */
export const STORAGE_PROTECTED_PREFIXES = [
  '/proc',
  '/sys',
  '/dev',
  '/run',
  '/boot',
  '/etc',
  '/usr',
  '/bin',
  '/sbin',
  '/lib',
  '/lib32',
  '/lib64',
  '/var/lib',
  '/var/spool',
  '/var/log/journal',
  '/var/log/audit',
  '/opt',
  '/srv'
] as const

/** 受保护文件名模式：数据库、转储、密钥、配置与系统日志。 */
export const STORAGE_PROTECTED_FILE_PATTERNS = [
  '*.db',
  '*.sqlite',
  '*.sqlite3',
  '*.sql',
  '*.dump',
  '*.sql.gz',
  '*.dump.gz',
  '*.rdb',
  '*.aof',
  '*.env',
  '*.pem',
  '*.key',
  '*.crt',
  '*.p12',
  '*.pfx',
  '*.jks',
  '*.keystore',
  '*.conf',
  '*.service',
  '*.pid',
  '*.sock',
  '*.lock',
  'wtmp',
  'btmp',
  'lastlog',
  'faillog',
  '*.journal'
] as const

const PROTECTED_SEGMENTS = new Set(['.opswharf', '.ssh', '.gnupg'])

export interface NormalizedStorageScanInput {
  connectionId: string
  roots: string[]
  maxDepth: number
  activeMinutes: number
  growthDays: number
  logRetentionDays: number
  archiveRetentionDays: number
  largeFileMb: number
  largeFileAgeDays: number
}

export interface StorageFileEntry {
  path: string
  size: number
  modifiedAtMs: number
}

export interface StorageParsedFind {
  files: StorageFileEntry[]
  symlinkCount: number
  malformed: number
  truncated: boolean
}

export interface StorageRawRoot {
  path: string
  duBytes: number | null
  duError?: string
  find: StorageParsedFind
  findError?: string
}

export interface StorageReportConnection {
  connectionId: string
  connectionName: string
  env: Environment
}

export interface StorageBuildInput {
  now: number
  connection: StorageReportConnection
  input: NormalizedStorageScanInput
  roots: StorageRawRoot[]
}

interface CompiledRule {
  rule: StorageRetentionRule
  matchers: RegExp[]
}

export type StorageFileDecision =
  | { kind: 'candidate'; rule: StorageRetentionRule }
  | { kind: 'excluded'; reason: 'protected' | 'active' | 'below-threshold' | 'not-matched' }

function assertObject(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label}参数无效`)
  }
  return value as Record<string, unknown>
}

function normalizeInteger(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
  label: string
): number {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`${label}必须是数字`)
  }
  const parsed = Math.trunc(value)
  if (parsed < min || parsed > max) {
    throw new Error(`${label}需在 ${min}–${max} 之间`)
  }
  return parsed
}

function normalizeConnectionId(value: unknown): string {
  const id = typeof value === 'string' ? value.trim() : ''
  if (!id) throw new Error('必须选择 SSH 连接')
  if (id.length > 200) throw new Error('连接标识过长')
  return id
}

/** glob 只支持 `*` 与 `?`，模式由程序内置，不接受用户输入。 */
export function matchStoragePattern(name: string, pattern: string): boolean {
  if (pattern === '*') return true
  const source = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.')
  return new RegExp(`^${source}$`).test(name)
}

/** 路径是否受保护：前缀、目录段或文件名模式任一命中。 */
export function isProtectedStoragePath(path: string): boolean {
  for (const prefix of STORAGE_PROTECTED_PREFIXES) {
    if (path === prefix || path.startsWith(`${prefix}/`)) return true
  }
  const segments = path.split('/').filter(Boolean)
  if (segments.some((segment) => PROTECTED_SEGMENTS.has(segment))) return true
  const name = segments[segments.length - 1] ?? ''
  return STORAGE_PROTECTED_FILE_PATTERNS.some((pattern) => matchStoragePattern(name, pattern))
}

function normalizePath(value: string, label: string, maxLength: number): string {
  if (typeof value !== 'string') throw new Error(`${label}必须是字符串`)
  const trimmed = value.trim()
  if (!trimmed) throw new Error(`${label}不能为空`)
  if (trimmed.length > maxLength) throw new Error(`${label}过长`)
  if (!trimmed.startsWith('/')) throw new Error(`${label}必须是绝对路径`)
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) throw new Error(`${label}包含控制字符`)
  if (trimmed.includes('\\')) throw new Error(`${label}只支持 POSIX 路径分隔符`)

  const segments = trimmed.split('/').filter(Boolean)
  if (segments.length === 0) throw new Error(`${label}不能是根目录 /`)
  if (segments.some((segment) => segment === '.' || segment === '..')) {
    throw new Error(`${label}不能包含 . 或 ..`)
  }
  return `/${segments.join('/')}`
}

/** 归一化单个扫描根目录：绝对路径、非根、非受保护。 */
export function normalizeStorageRoot(value: unknown): string {
  if (typeof value !== 'string') throw new Error('扫描目录必须是字符串')
  const normalized = normalizePath(value, '扫描目录', STORAGE_MAX_ROOT_LENGTH)
  if (isProtectedStoragePath(normalized)) throw new Error(`受保护目录不允许扫描：${normalized}`)
  return normalized
}

export function normalizeStorageRoots(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0) throw new Error('请至少提供一个扫描目录')
  if (value.length > STORAGE_MAX_ROOTS) throw new Error(`最多扫描 ${STORAGE_MAX_ROOTS} 个目录`)
  const roots = [...new Set(value.map((item) => normalizeStorageRoot(item)))]
  return roots
}

export function normalizeStorageScanInput(input: StorageScanInput): NormalizedStorageScanInput {
  const raw = assertObject(input, '扫描')
  return {
    connectionId: normalizeConnectionId(raw.connectionId),
    roots: normalizeStorageRoots(raw.roots),
    maxDepth: normalizeInteger(
      raw.maxDepth,
      DEFAULT_STORAGE_MAX_DEPTH,
      STORAGE_MIN_DEPTH,
      STORAGE_MAX_DEPTH,
      '扫描深度'
    ),
    activeMinutes: normalizeInteger(
      raw.activeMinutes,
      DEFAULT_STORAGE_ACTIVE_MINUTES,
      10,
      1440,
      '活跃窗口'
    ),
    growthDays: normalizeInteger(raw.growthDays, DEFAULT_STORAGE_GROWTH_DAYS, 1, 30, '增长窗口'),
    logRetentionDays: normalizeInteger(
      raw.logRetentionDays,
      DEFAULT_STORAGE_LOG_RETENTION_DAYS,
      1,
      365,
      '日志保留天数'
    ),
    archiveRetentionDays: normalizeInteger(
      raw.archiveRetentionDays,
      DEFAULT_STORAGE_ARCHIVE_RETENTION_DAYS,
      1,
      365,
      '制品保留天数'
    ),
    largeFileMb: normalizeInteger(
      raw.largeFileMb,
      DEFAULT_STORAGE_LARGE_FILE_MB,
      1,
      102_400,
      '大文件阈值'
    ),
    largeFileAgeDays: normalizeInteger(
      raw.largeFileAgeDays,
      DEFAULT_STORAGE_LARGE_FILE_AGE_DAYS,
      1,
      365,
      '大文件保留天数'
    )
  }
}

/** 清理路径：绝对、无控制字符、位于扫描根目录内、非受保护。 */
export function assertStorageCleanupPath(value: unknown, roots: string[]): string {
  if (typeof value !== 'string') throw new Error('清理路径必须是字符串')
  const normalized = normalizePath(value, '清理路径', STORAGE_MAX_PATH_LENGTH)
  if (isProtectedStoragePath(normalized)) {
    throw new Error(`受保护路径不允许清理：${normalized}`)
  }
  const inside = roots.some((root) => normalized.startsWith(`${root}/`))
  if (!inside) throw new Error(`清理路径不在扫描目录内：${normalized}`)
  return normalized
}

export function normalizeStorageCleanupPaths(value: unknown, roots: string[]): string[] {
  if (!Array.isArray(value) || value.length === 0) throw new Error('请选择至少一个清理候选')
  if (value.length > STORAGE_MAX_CLEANUP_PATHS) {
    throw new Error(`单次最多清理 ${STORAGE_MAX_CLEANUP_PATHS} 个文件`)
  }
  const paths = value.map((item) => assertStorageCleanupPath(item, roots))
  return [...new Set(paths)]
}

export function normalizeStorageCleanupInput(input: StorageCleanupPrepareInput): {
  scan: NormalizedStorageScanInput
  paths: string[]
} {
  const scan = normalizeStorageScanInput(input)
  return { scan, paths: normalizeStorageCleanupPaths(input?.paths, scan.roots) }
}

export function buildStorageRules(input: NormalizedStorageScanInput): StorageRetentionRule[] {
  return [
    {
      id: 'logs',
      label: '过期日志',
      patterns: ['*.log', '*.log.*', '*.out'],
      olderThanDays: input.logRetentionDays,
      minSizeBytes: LOG_MIN_SIZE_BYTES,
      description: `日志文件超过 ${input.logRetentionDays} 天且大于 ${formatStorageBytes(LOG_MIN_SIZE_BYTES)} 才进入候选；仍在写入的日志由活跃窗口排除。`
    },
    {
      id: 'archives',
      label: '历史制品',
      patterns: [
        '*.tar',
        '*.tar.*',
        '*.tgz',
        '*.zip',
        '*.gz',
        '*.bz2',
        '*.xz',
        '*.7z',
        '*.bak',
        '*.old',
        '*.tmp'
      ],
      olderThanDays: input.archiveRetentionDays,
      minSizeBytes: ARCHIVE_MIN_SIZE_BYTES,
      description: `发布包、归档与临时备份超过 ${input.archiveRetentionDays} 天且大于 ${formatStorageBytes(ARCHIVE_MIN_SIZE_BYTES)} 才进入候选；数据库转储与密钥文件始终排除。`
    },
    {
      id: 'large-files',
      label: '大文件',
      patterns: ['*'],
      olderThanDays: input.largeFileAgeDays,
      minSizeBytes: input.largeFileMb * MB,
      description: `任意文件超过 ${formatStorageBytes(input.largeFileMb * MB)} 且修改时间超过 ${input.largeFileAgeDays} 天才进入候选。`
    }
  ]
}

function compileRules(rules: StorageRetentionRule[]): CompiledRule[] {
  return rules.map((rule) => ({
    rule,
    matchers: rule.patterns.map((pattern) => {
      if (pattern === '*') return /.*/
      const source = pattern
        .replace(/[.+^${}()|[\]\\]/g, '\\$&')
        .replace(/\*/g, '.*')
        .replace(/\?/g, '.')
      return new RegExp(`^${source}$`)
    })
  }))
}

function classifyCompiled(
  entry: StorageFileEntry,
  rules: CompiledRule[],
  nowMs: number,
  activeMinutes: number
): StorageFileDecision {
  if (isProtectedStoragePath(entry.path)) return { kind: 'excluded', reason: 'protected' }
  if (
    entry.modifiedAtMs > nowMs ||
    nowMs - entry.modifiedAtMs < activeMinutes * 60_000
  ) {
    return { kind: 'excluded', reason: 'active' }
  }

  const ageMs = nowMs - entry.modifiedAtMs
  const name = entry.path.slice(entry.path.lastIndexOf('/') + 1)
  let matched = false
  for (const item of rules) {
    if (!item.matchers.some((matcher) => matcher.test(name))) continue
    matched = true
    if (ageMs < item.rule.olderThanDays * DAY_MS) continue
    if (entry.size < item.rule.minSizeBytes) continue
    return { kind: 'candidate', rule: item.rule }
  }
  return { kind: 'excluded', reason: matched ? 'below-threshold' : 'not-matched' }
}

/** 单文件判定；受保护 → 活跃 → 规则阈值。 */
export function classifyStorageFile(
  entry: StorageFileEntry,
  rules: StorageRetentionRule[],
  nowMs: number,
  activeMinutes: number
): StorageFileDecision {
  return classifyCompiled(entry, compileRules(rules), nowMs, activeMinutes)
}

/** 解析 NUL 分隔的 find 输出；末尾不完整记录直接丢弃并标记截断。 */
export function parseStorageFindOutput(raw: string, truncated = false): StorageParsedFind {
  const result: StorageParsedFind = {
    files: [],
    symlinkCount: 0,
    malformed: 0,
    truncated
  }
  if (!raw) return result

  const records = raw.split('\0')
  if (!raw.endsWith('\0')) {
    records.pop()
    result.truncated = true
  }

  for (const record of records) {
    if (!record) continue
    const first = record.indexOf('\t')
    const second = first < 0 ? -1 : record.indexOf('\t', first + 1)
    const third = second < 0 ? -1 : record.indexOf('\t', second + 1)
    if (first < 0 || second < 0 || third < 0) {
      result.malformed += 1
      continue
    }
    const type = record.slice(0, first)
    const sizeText = record.slice(first + 1, second)
    const mtimeText = record.slice(second + 1, third)
    const path = record.slice(third + 1)
    if (!path.startsWith('/')) {
      result.malformed += 1
      continue
    }
    if (type === 'l') {
      result.symlinkCount += 1
      continue
    }
    if (type !== 'f') {
      result.malformed += 1
      continue
    }
    const size = Number(sizeText)
    const seconds = Number(mtimeText)
    if (!Number.isFinite(size) || size < 0 || !Number.isFinite(seconds)) {
      result.malformed += 1
      continue
    }
    result.files.push({
      path,
      size: Math.trunc(size),
      modifiedAtMs: seconds * 1000
    })
  }

  return result
}

/** 解析 du -sk 输出（KB），失败返回 null。 */
export function parseStorageDuOutput(raw: string): number | null {
  for (const line of raw.split(/\r?\n/)) {
    const match = /^(\d+)\s+/.exec(line.trim())
    if (!match) continue
    const kb = Number(match[1])
    if (Number.isFinite(kb) && kb >= 0) return kb * 1024
  }
  return null
}

/** 供 find 使用的固定模板；只拼接转义后的根目录与受限深度。 */
export function buildStorageFindCommand(root: string, maxDepth: number): string {
  const pruned = STORAGE_PROTECTED_PREFIXES.filter((prefix) => prefix.startsWith(`${root}/`))
  const pruneExpr =
    pruned.length === 0
      ? ''
      : pruned
          .map((prefix) => `-path ${posixQuote(prefix)}`)
          .join(' -o ')
  const expressions = [
    ...(pruneExpr ? [`\\( ${pruneExpr} \\) -prune -o`] : []),
    "-name '.opswharf' -prune -o",
    '\\( -type f -o -type l \\)',
    "-printf '%y\\t%s\\t%T@\\t%p\\0'"
  ]
  return `LC_ALL=C find ${posixQuote(root)} -xdev -maxdepth ${maxDepth} ${expressions.join(' ')}`
}

export function buildStorageDuCommand(root: string): string {
  return `LC_ALL=C du -sk ${posixQuote(root)}`
}

function buildInspectFunction(remove: boolean): string[] {
  return [
    'inspect_one() {',
    '  p="$1"',
    '  if [ -L "$p" ]; then printf \'skip\\tsymlink\\t0\\t%s\\0\' "$p"; return; fi',
    '  if [ ! -e "$p" ]; then printf \'skip\\tmissing\\t0\\t%s\\0\' "$p"; return; fi',
    '  if [ ! -f "$p" ]; then printf \'skip\\tnot-file\\t0\\t%s\\0\' "$p"; return; fi',
    '  size=$(stat -c %s -- "$p" 2>/dev/null) || { printf \'skip\\tstat-failed\\t0\\t%s\\0\' "$p"; return; }',
    '  mtime=$(stat -c %Y -- "$p" 2>/dev/null) || { printf \'skip\\tstat-failed\\t0\\t%s\\0\' "$p"; return; }',
    '  if [ "$mtime" -gt "$now" ]; then printf \'skip\\tactive\\t%s\\t%s\\0\' "$size" "$p"; return; fi',
    '  if [ $((now - mtime)) -lt "$active_seconds" ]; then printf \'skip\\tactive\\t%s\\t%s\\0\' "$size" "$p"; return; fi',
    ...(remove
      ? [
          '  if rm -f -- "$p" 2>/dev/null; then printf \'removed\\t%s\\t\\t%s\\0\' "$size" "$p"; else printf \'failed\\t%s\\tremove\\t%s\\0\' "$size" "$p"; fi'
        ]
      : ["  printf 'ready\\t%s\\t%s\\t%s\\0' \"$size\" \"$mtime\" \"$p\""]),
    '}'
  ]
}

function buildStorageInspectOrCleanupScript(
  paths: string[],
  activeMinutes: number,
  remove: boolean
): string {
  const lines = [
    '#!/usr/bin/env bash',
    'export LC_ALL=C',
    'now=$(date +%s)',
    `active_seconds=${Math.max(0, Math.trunc(activeMinutes)) * 60}`,
    "printf 'meta\\t%s\\t\\t-\\0' \"$now\"",
    ...buildInspectFunction(remove),
    ...paths.map((path) => `inspect_one ${posixQuote(path)}`)
  ]
  return lines.join('\n')
}

/** 清理预览阶段的只读检查脚本，不执行删除。 */
export function buildStorageInspectScript(paths: string[], activeMinutes: number): string {
  return buildStorageInspectOrCleanupScript(paths, activeMinutes, false)
}

/** 清理脚本：逐项复查后 rm -f，不递归、不展开通配符。 */
export function buildStorageCleanupScript(paths: string[], activeMinutes: number): string {
  return buildStorageInspectOrCleanupScript(paths, activeMinutes, true)
}

function splitRecord(record: string): [string, string, string, string] | null {
  const first = record.indexOf('\t')
  const second = first < 0 ? -1 : record.indexOf('\t', first + 1)
  const third = second < 0 ? -1 : record.indexOf('\t', second + 1)
  if (first < 0 || second < 0 || third < 0) return null
  return [
    record.slice(0, first),
    record.slice(first + 1, second),
    record.slice(second + 1, third),
    record.slice(third + 1)
  ]
}

const SKIP_REASON: Record<string, string> = {
  symlink: '符号链接，已拒绝',
  missing: '文件不存在或已变化',
  'not-file': '不是普通文件',
  active: '文件仍在活跃修改期',
  'stat-failed': '无法读取文件信息'
}

export interface StorageInspectParseResult {
  remoteNowMs: number
  ready: StorageCleanupTarget[]
  rejected: StorageCleanupRejected[]
  malformed: number
}

/** 解析只读检查输出；ready 才进入清理预览。 */
export function parseStorageInspectOutput(
  raw: string,
  fallbackNowMs: number
): StorageInspectParseResult {
  const result: StorageInspectParseResult = {
    remoteNowMs: fallbackNowMs,
    ready: [],
    rejected: [],
    malformed: 0
  }
  for (const record of raw.split('\0')) {
    if (!record) continue
    const fields = splitRecord(record)
    if (!fields) {
      result.malformed += 1
      continue
    }
    const [kind, sizeText, extra, path] = fields
    if (kind === 'meta') {
      const seconds = Number(sizeText)
      if (Number.isFinite(seconds) && seconds > 0) result.remoteNowMs = seconds * 1000
      continue
    }
    const size = Number(sizeText)
    if (kind === 'ready') {
      const seconds = Number(extra)
      if (!path.startsWith('/') || !Number.isFinite(size) || !Number.isFinite(seconds)) {
        result.malformed += 1
        continue
      }
      result.ready.push({
        path,
        size: Math.trunc(size),
        modifiedAt: new Date(seconds * 1000).toISOString()
      })
      continue
    }
    if (kind === 'skip') {
      result.rejected.push({
        path,
        reason: SKIP_REASON[extra] ?? `已跳过（${extra || '原因未知'}）`
      })
      continue
    }
    result.malformed += 1
  }
  return result
}

/** 解析清理执行输出；逐项状态不合并、不推断。 */
export function parseStorageCleanupOutput(raw: string): StorageCleanupPathResult[] {
  const results: StorageCleanupPathResult[] = []
  for (const record of raw.split('\0')) {
    if (!record) continue
    const fields = splitRecord(record)
    if (!fields) continue
    const [kind, sizeText, extra, path] = fields
    if (!path.startsWith('/')) continue
    const size = Number(sizeText)
    const parsedSize = Number.isFinite(size) && size > 0 ? Math.trunc(size) : 0
    if (kind === 'removed') {
      results.push({ path, status: 'removed', size: parsedSize })
    } else if (kind === 'skip') {
      results.push({
        path,
        status: 'skipped',
        size: parsedSize,
        message: SKIP_REASON[extra] ?? '已跳过'
      })
    } else if (kind === 'failed') {
      results.push({
        path,
        status: 'failed',
        size: parsedSize,
        message: '删除失败（可能无权限或文件已被占用）'
      })
    }
  }
  return results
}

/** 人类可读字节数，用于结论与规则说明。 */
export function formatStorageBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${Math.trunc(bytes)} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = bytes / 1024
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${value.toFixed(1).replace(/\.0$/, '')} ${units[unit]}`
}

function rootStatus(root: StorageRawRoot): StorageRootStatus {
  const hasData =
    root.duBytes !== null ||
    root.find.files.length > 0 ||
    root.find.symlinkCount > 0
  const hasError = Boolean(root.duError || root.findError)
  if (!hasData && hasError) return 'failed'
  if (hasError || root.find.truncated || root.find.malformed > 0) return 'partial'
  return 'ok'
}

function rootErrorText(root: StorageRawRoot): string | undefined {
  const parts = [root.duError, root.findError].filter(
    (item): item is string => typeof item === 'string' && item.trim().length > 0
  )
  if (parts.length === 0) return undefined
  return parts.join('；').slice(0, 300)
}

/** 由原始采集结果构建报告；不抛错，失败写入状态与警告。 */
export function buildStorageScanReport(build: StorageBuildInput): StorageScanReport {
  const { now, connection, input } = build
  const rules = buildStorageRules(input)
  const compiled = compileRules(rules)
  const warnings: string[] = []
  const roots: StorageScanRoot[] = []
  const allCandidates: StorageCandidate[] = []
  let totalBytes = 0
  let fileCount = 0
  let symlinkCount = 0
  let activeCount = 0
  let protectedCount = 0
  let recentFileCount = 0
  let recentBytes = 0
  let truncated = false
  let failedRoots = 0

  for (const rawRoot of build.roots) {
    const status = rootStatus(rawRoot)
    if (status === 'failed') failedRoots += 1
    const error = rootErrorText(rawRoot)
    let rootRecentFiles = 0
    let rootRecentBytes = 0
    let rootActive = 0
    let rootProtected = 0

    for (const entry of rawRoot.find.files) {
      fileCount += 1
      if (now - entry.modifiedAtMs <= input.growthDays * DAY_MS) {
        rootRecentFiles += 1
        rootRecentBytes += entry.size
      }
      const decision = classifyCompiled(entry, compiled, now, input.activeMinutes)
      if (decision.kind === 'excluded') {
        if (decision.reason === 'active') {
          activeCount += 1
          rootActive += 1
        }
        if (decision.reason === 'protected') {
          protectedCount += 1
          rootProtected += 1
        }
        continue
      }
      allCandidates.push({
        path: entry.path,
        root: rawRoot.path,
        size: entry.size,
        modifiedAt: new Date(entry.modifiedAtMs).toISOString(),
        ageDays: Number(((now - entry.modifiedAtMs) / DAY_MS).toFixed(1)),
        ruleId: decision.rule.id,
        ruleLabel: decision.rule.label,
        reason: `已超过保留期 ${decision.rule.olderThanDays} 天，且大于 ${formatStorageBytes(decision.rule.minSizeBytes)}；清理前请确认无业务依赖。`
      })
    }

    symlinkCount += rawRoot.find.symlinkCount
    recentFileCount += rootRecentFiles
    recentBytes += rootRecentBytes
    if (rawRoot.find.truncated) truncated = true

    const fallbackBytes = rawRoot.find.files.reduce((sum, entry) => sum + entry.size, 0)
    const rootTotal = rawRoot.duBytes ?? fallbackBytes
    totalBytes += rootTotal

    roots.push({
      path: rawRoot.path,
      status,
      totalBytes: rootTotal,
      fileCount: rawRoot.find.files.length,
      symlinkCount: rawRoot.find.symlinkCount,
      activeCount: rootActive,
      protectedCount: rootProtected,
      recentFileCount: rootRecentFiles,
      recentBytes: rootRecentBytes,
      truncated: rawRoot.find.truncated,
      ...(error ? { error } : {})
    })

    if (status === 'failed') {
      warnings.push(`目录 ${rawRoot.path} 采集失败：${error ?? '无可用输出'}，不能据此判断没有可清理内容`)
    } else if (status === 'partial') {
      warnings.push(`目录 ${rawRoot.path} 采集不完整：${error ?? '结果可能不完整'}`)
    }
    if (rawRoot.find.truncated) {
      warnings.push(`目录 ${rawRoot.path} 输出被截断，统计仅覆盖部分文件`)
    }
    if (rawRoot.find.malformed > 0) {
      warnings.push(`目录 ${rawRoot.path} 有 ${rawRoot.find.malformed} 条输出无法解析`)
    }
  }

  allCandidates.sort((a, b) => b.size - a.size || a.path.localeCompare(b.path))
  const candidateBytes = allCandidates.reduce((sum, item) => sum + item.size, 0)
  const displayed = allCandidates.slice(0, STORAGE_MAX_CANDIDATES)
  const hidden = allCandidates.length - displayed.length
  if (hidden > 0) {
    warnings.push(
      `候选共 ${allCandidates.length} 条，列表仅显示前 ${STORAGE_MAX_CANDIDATES} 条；预计释放空间按全部候选计算`
    )
  }

  const summary: StorageScanSummary = {
    totalBytes,
    fileCount,
    symlinkCount,
    activeCount,
    protectedCount,
    candidateCount: allCandidates.length,
    candidateBytes,
    displayedCandidates: displayed.length,
    hiddenCandidates: hidden,
    recentFileCount,
    recentBytes,
    failedRoots,
    truncated
  }

  const failed = roots.filter((item) => item.status === 'failed').length
  const partial = roots.filter((item) => item.status === 'partial').length
  let headline: string
  if (roots.length > 0 && failed === roots.length) {
    headline = `扫描失败：${failed} 个目录无法采集，不能据此判断没有可清理内容`
  } else if (failed > 0) {
    headline = `扫描不完整：${failed} 个目录采集失败；已发现 ${allCandidates.length} 个候选，预计可释放 ${formatStorageBytes(candidateBytes)}`
  } else if (partial > 0 || truncated) {
    headline = `扫描结果不完整：${partial} 个目录存在采集问题；已发现 ${allCandidates.length} 个候选，预计可释放 ${formatStorageBytes(candidateBytes)}`
  } else if (allCandidates.length === 0) {
    headline = `未发现符合保留规则的清理候选（共扫描 ${fileCount} 个文件）`
  } else {
    headline = `发现 ${allCandidates.length} 个候选，预计可释放 ${formatStorageBytes(candidateBytes)}`
  }

  return {
    scanId: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
    generatedAt: new Date(now).toISOString(),
    connectionId: connection.connectionId,
    connectionName: connection.connectionName,
    env: connection.env,
    roots,
    rules,
    summary,
    candidates: displayed,
    headline,
    warnings
  }
}
