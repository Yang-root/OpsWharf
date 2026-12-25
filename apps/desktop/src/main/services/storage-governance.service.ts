import { randomUUID } from 'node:crypto'
import type {
  Environment,
  StorageCleanupExecuteInput,
  StorageCleanupPathResult,
  StorageCleanupPreview,
  StorageCleanupPrepareInput,
  StorageCleanupResult,
  StorageCleanupStatus,
  StorageScanInput,
  StorageScanReport
} from '../../shared/api'
import { appendAiAudit } from '../ai/audit'
import {
  connectSshClient,
  execSshCommand,
  type SshCommandResult
} from '../connectors/ssh.connector'
import { resolveSshTarget } from './ssh.service'
import {
  buildStorageCleanupScript,
  buildStorageDuCommand,
  buildStorageFindCommand,
  buildStorageInspectScript,
  buildStorageScanReport,
  normalizeStorageCleanupInput,
  normalizeStorageScanInput,
  parseStorageCleanupOutput,
  parseStorageDuOutput,
  parseStorageFindOutput,
  parseStorageInspectOutput,
  STORAGE_CLEANUP_TTL_MS,
  type NormalizedStorageScanInput,
  type StorageRawRoot
} from './storage-governance.model'
import {
  executeScriptRun,
  getScriptRun,
  prepareScriptRun,
  waitForScriptRun
} from './script.service'

const DU_TIMEOUT_MS = 30_000
const FIND_TIMEOUT_MS = 60_000
const INSPECT_TIMEOUT_MS = 45_000
const CLEANUP_TIMEOUT_MS = 120_000

export interface StorageRemoteInfo {
  connectionId: string
  connectionName: string
  env: Environment
}

/** 只读命令通道；测试可注入假实现，不接触真实 SSH。 */
export interface StorageRemote {
  info: StorageRemoteInfo
  run: (command: string, timeoutMs: number) => Promise<SshCommandResult>
  close: () => void
}

export interface StorageResolvedConnection {
  id: string
  name: string
  env: Environment
}

export interface StorageDeps {
  openRemote: (connectionId: string) => Promise<StorageRemote>
  resolveConnection: (connectionId: string) => Promise<StorageResolvedConnection>
  prepareScript: typeof prepareScriptRun
  executeScript: typeof executeScriptRun
  waitForRun: typeof waitForScriptRun
  getRun: typeof getScriptRun
  audit: typeof appendAiAudit
  now: () => number
}

async function openSshRemote(connectionId: string): Promise<StorageRemote> {
  const { connection, target } = await resolveSshTarget(connectionId)
  const client = await connectSshClient(target)
  return {
    info: {
      connectionId: connection.id,
      connectionName: connection.name,
      env: connection.env
    },
    run: (command, timeoutMs) => execSshCommand(client, command, timeoutMs),
    close: () => client.end()
  }
}

async function resolveStorageConnection(connectionId: string): Promise<StorageResolvedConnection> {
  const { connection } = await resolveSshTarget(connectionId)
  return { id: connection.id, name: connection.name, env: connection.env }
}

const defaultDeps: StorageDeps = {
  openRemote: openSshRemote,
  resolveConnection: resolveStorageConnection,
  prepareScript: prepareScriptRun,
  executeScript: executeScriptRun,
  waitForRun: waitForScriptRun,
  getRun: getScriptRun,
  audit: appendAiAudit,
  now: () => Date.now()
}

function resolveDeps(overrides?: Partial<StorageDeps>): StorageDeps {
  return { ...defaultDeps, ...overrides }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function assertInScope(scope: ReadonlySet<string> | null | undefined, connectionId: string): void {
  if (scope && !scope.has(connectionId)) {
    throw new Error('连接不在当前授权范围，已拒绝存储治理操作')
  }
}

function commandError(result: SshCommandResult, fallback: string): string | undefined {
  const stderr = result.stderr.replace(/\s+/g, ' ').trim()
  if (stderr) return stderr.slice(0, 300)
  if (result.exitCode !== null && result.exitCode !== 0) {
    return `${fallback}（退出码 ${result.exitCode}）`
  }
  return undefined
}

async function collectRoot(
  remote: StorageRemote,
  root: string,
  input: NormalizedStorageScanInput
): Promise<StorageRawRoot> {
  const result: StorageRawRoot = {
    path: root,
    duBytes: null,
    find: { files: [], symlinkCount: 0, malformed: 0, truncated: false }
  }

  try {
    const du = await remote.run(buildStorageDuCommand(root), DU_TIMEOUT_MS)
    result.duBytes = parseStorageDuOutput(du.stdout)
    const duError = commandError(du, 'du 执行失败')
    if (result.duBytes === null) {
      result.duError = duError ?? 'du 未返回可解析结果'
    } else if (duError) {
      result.duError = duError
    }
  } catch (error) {
    result.duError = `du 执行失败：${errorMessage(error)}`
  }

  try {
    const find = await remote.run(
      buildStorageFindCommand(root, input.maxDepth),
      FIND_TIMEOUT_MS
    )
    result.find = parseStorageFindOutput(find.stdout, find.truncated)
    const findError = commandError(find, 'find 执行失败')
    if (findError) result.findError = findError
  } catch (error) {
    result.findError = `find 执行失败：${errorMessage(error)}`
  }

  return result
}

export interface StorageScanOptions {
  deps?: Partial<StorageDeps>
  /** Agent 作用域；null 表示不限制。 */
  scope?: ReadonlySet<string> | null
}

/** 只读扫描：短连接、固定命令模板，失败写入报告而不是抛错。 */
export async function scanStorage(
  input: StorageScanInput,
  options: StorageScanOptions = {}
): Promise<StorageScanReport> {
  const deps = resolveDeps(options.deps)
  const normalized = normalizeStorageScanInput(input)
  assertInScope(options.scope ?? null, normalized.connectionId)

  const remote = await deps.openRemote(normalized.connectionId)
  try {
    const roots: StorageRawRoot[] = []
    for (const root of normalized.roots) {
      roots.push(await collectRoot(remote, root, normalized))
    }
    return buildStorageScanReport({
      now: deps.now(),
      connection: remote.info,
      input: normalized,
      roots
    })
  } finally {
    remote.close()
  }
}

interface PendingStorageCleanup {
  preview: StorageCleanupPreview
  origin: 'ui' | 'agent'
  scan: NormalizedStorageScanInput
  scope: ReadonlySet<string> | null
  expiresAtMs: number
}

const pendingCleanups = new Map<string, PendingStorageCleanup>()

function prunePendingCleanups(now: number): void {
  for (const [id, item] of pendingCleanups) {
    if (item.expiresAtMs <= now) pendingCleanups.delete(id)
  }
}

/** 独立只读预演完成后即时释放临时清理票据，避免耗尽写预览池。 */
export function releaseStorageCleanupPreview(cleanupId: string): void {
  pendingCleanups.delete(cleanupId)
}

export function pendingStorageCleanupCount(): number {
  prunePendingCleanups(Date.now())
  return pendingCleanups.size
}

export interface StorageCleanupPrepareOptions {
  deps?: Partial<StorageDeps>
  scope?: ReadonlySet<string> | null
  origin: 'ui' | 'agent'
}

/**
 * 生成清理预览：先在目标机只读复查每个候选，再生成逐项删除脚本。
 * 此阶段不删除任何文件；预览一次性使用，5 分钟过期。
 */
export async function prepareStorageCleanup(
  input: StorageCleanupPrepareInput,
  options: StorageCleanupPrepareOptions
): Promise<StorageCleanupPreview> {
  const deps = resolveDeps(options.deps)
  const { scan, paths } = normalizeStorageCleanupInput(input)
  assertInScope(options.scope ?? null, scan.connectionId)

  const remote = await deps.openRemote(scan.connectionId)
  let raw = ''
  let truncated = false
  try {
    const inspected = await remote.run(
      buildStorageInspectScript(paths, scan.activeMinutes),
      INSPECT_TIMEOUT_MS
    )
    raw = inspected.stdout
    truncated = inspected.truncated
    if (inspected.exitCode !== null && inspected.exitCode !== 0 && !raw) {
      throw new Error(commandError(inspected, '检查清理目标失败') ?? '检查清理目标失败')
    }
  } finally {
    remote.close()
  }

  const parsed = parseStorageInspectOutput(raw, deps.now())
  if (parsed.malformed > 0 || truncated) {
    throw new Error('清理目标检查输出不完整，请重新扫描后再试')
  }

  const requested = new Set(paths)
  const targets = parsed.ready.filter((item) => requested.has(item.path))
  const rejected = parsed.rejected.filter((item) => requested.has(item.path))
  for (const path of paths) {
    if (targets.some((item) => item.path === path)) continue
    if (rejected.some((item) => item.path === path)) continue
    rejected.push({ path, reason: '检查输出缺少该文件，已拒绝' })
  }

  const now = deps.now()
  const cleanupId = randomUUID()
  const expiresAtMs = now + STORAGE_CLEANUP_TTL_MS
  const preview: StorageCleanupPreview = {
    cleanupId,
    expiresAt: new Date(expiresAtMs).toISOString(),
    connectionId: remote.info.connectionId,
    connectionName: remote.info.connectionName,
    env: remote.info.env,
    script: targets.length > 0 ? buildStorageCleanupScript(targets.map((item) => item.path), scan.activeMinutes) : '',
    targets,
    rejected,
    totalBytes: targets.reduce((sum, item) => sum + item.size, 0),
    activeMinutes: scan.activeMinutes
  }

  prunePendingCleanups(now)
  pendingCleanups.set(cleanupId, {
    preview,
    origin: options.origin,
    scan,
    scope: options.scope ?? null,
    expiresAtMs
  })
  return preview
}

export interface StorageCleanupExecuteOptions {
  guard?: { revision: string; check: () => void }
  deps?: Partial<StorageDeps>
}

function cleanupStatus(
  runStatus: string | null,
  results: StorageCleanupPathResult[],
  targetCount: number
): StorageCleanupStatus {
  if (!runStatus || runStatus !== 'succeeded') return 'failed'
  // 脚本成功但没有任何逐项结果，删除是否发生不确定，不能记为成功
  if (results.length === 0) return 'failed'
  if (results.length < targetCount) return 'partial'
  if (results.some((item) => item.status === 'failed')) return 'partial'
  if (results.some((item) => item.status === 'skipped')) return 'partial'
  return 'succeeded'
}

/**
 * 执行清理：复核连接与预览 → 复用 044 两阶段脚本执行 → 解析逐项结果 → 重新扫描复查。
 * 任何失败都不标记为完全成功。
 */
export async function executeStorageCleanup(
  input: StorageCleanupExecuteInput,
  options: StorageCleanupExecuteOptions = {}
): Promise<StorageCleanupResult> {
  if (!input || typeof input !== 'object' || typeof input.cleanupId !== 'string') {
    throw new Error('执行参数无效')
  }
  const deps = resolveDeps(options.deps)
  const pending = pendingCleanups.get(input.cleanupId)
  if (!pending) throw new Error('清理预览不存在或已执行，请重新确认')
  if (deps.now() > pending.expiresAtMs) {
    pendingCleanups.delete(input.cleanupId)
    throw new Error('清理预览已过期，请重新确认')
  }
  pendingCleanups.delete(input.cleanupId)

  if (pending.origin === 'agent' && !input.approvalId) {
    throw new Error('Agent 执行缺少审批标识')
  }

  const { preview, scan, origin } = pending
  if (preview.targets.length === 0) {
    throw new Error('没有可清理的文件，请重新扫描')
  }

  const connection = await deps.resolveConnection(preview.connectionId)
  if (connection.name !== preview.connectionName || connection.env !== preview.env) {
    throw new Error('连接信息已变更，请重新扫描并预览')
  }
  if (preview.env === 'prod' && input.confirmedName !== connection.name) {
    throw new Error('生产连接需输入连接名确认')
  }

  const startedAt = deps.now()
  let runId = ''
  let runStatus: string | null = null
  let exitCode: number | null = null
  let results: StorageCleanupPathResult[] = []
  let executionError: string | undefined

  try {
    options.guard?.check()
    const guard = options.guard
    const prepare = guard ? (request: Parameters<typeof deps.prepareScript>[0]) =>
      deps.prepareScript(request, { connectionId: preview.connectionId, revision: guard.revision, storageCleanup: true })
      : deps.prepareScript
    const execute = guard ? (request: Parameters<typeof deps.executeScript>[0]) =>
      deps.executeScript(request, guard.check) : deps.executeScript
    const scriptPreview = await prepare({
      origin,
      definition: {
        name: '存储治理清理',
        connectionId: preview.connectionId,
        interpreter: 'bash',
        content: preview.script,
        args: [],
        workdir: '',
        timeoutMs: CLEANUP_TIMEOUT_MS
      }
    })
    const accepted = await execute({
      previewId: scriptPreview.previewId,
      ...(input.approvalId ? { approvalId: input.approvalId } : {}),
      ...(input.confirmedName ? { confirmedName: input.confirmedName } : {})
    })
    runId = accepted.runId
    await deps.waitForRun(runId)
    const run = await deps.getRun(runId)
    runStatus = run?.status ?? null
    exitCode = run?.exitCode ?? null
    results = parseStorageCleanupOutput(run?.stdout ?? '')
    if (!run) executionError = '运行结果不可用，无法确认删除结果'
  } catch (error) {
    executionError = errorMessage(error)
  }

  const status = cleanupStatus(runStatus, results, preview.targets.length)
  const removed = results.filter((item) => item.status === 'removed')
  const skipped = results.filter((item) => item.status === 'skipped')
  const failed = results.filter((item) => item.status === 'failed')
  const missing = preview.targets.length - results.length

  let note: string
  if (executionError) {
    note = `清理未完成：${executionError}。请人工核对目标文件状态。`
  } else if (status === 'succeeded') {
    note = `已删除 ${removed.length} 个文件，释放 ${formatBytes(removed.reduce((sum, item) => sum + item.size, 0))}；复查结果见下方。`
  } else if (status === 'partial') {
    note = `部分完成：删除 ${removed.length} 个，跳过 ${skipped.length} 个，失败 ${failed.length} 个${missing > 0 ? `，${missing} 个结果缺失` : ''}。请核对跳过与失败项。`
  } else {
    note = `清理失败或结果不确定：${executionError ?? '脚本未成功结束'}。请人工核对目标文件状态。`
  }

  let recheck: StorageScanReport | null = null
  let recheckError: string | undefined
  try {
    recheck = await scanStorage(
      { ...scan },
      { deps: options.deps, scope: pending.scope }
    )
  } catch (error) {
    recheckError = errorMessage(error)
  }

  const removedBytes = removed.reduce((sum, item) => sum + item.size, 0)
  await deps.audit({
    at: new Date(deps.now()).toISOString(),
    source: origin === 'agent' ? 'agent' : 'user',
    tool: 'ops_storage_cleanup',
    connectionId: preview.connectionId,
    status: status === 'succeeded' ? 'ok' : 'error',
    durationMs: Math.max(0, deps.now() - startedAt),
    // 只记录连接、范围与计数，不写完整文件清单与内容
    args: JSON.stringify({
      connectionName: connection.name,
      env: connection.env,
      roots: scan.roots,
      targetCount: preview.targets.length,
      totalBytes: preview.totalBytes,
      removedCount: removed.length,
      removedBytes,
      skippedCount: skipped.length,
      failedCount: failed.length,
      runId,
      status
    }),
    ...(status === 'succeeded' ? {} : { error: note }),
    approval: origin === 'agent' ? 'allowed' : 'not_required',
    confirmedBy: '用户'
  })

  return {
    runId,
    status,
    exitCode,
    removedCount: removed.length,
    removedBytes,
    skippedCount: skipped.length,
    failedCount: failed.length,
    results,
    recheck,
    ...(recheckError ? { recheckError } : {}),
    note
  }
}

function formatBytes(bytes: number): string {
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
