import { lstat, mkdir, readdir } from 'node:fs/promises'
import { basename, join as joinLocal } from 'node:path'
import type { FileEntryWithStats, SFTPWrapper, Stats } from 'ssh2'
import type { SshTransferIssue } from '../../shared/api'
import { toFriendlySshSftpMessage } from '../connectors/ssh.connector'
import { assertSafeEntryName } from './ssh-guard'

/** 单次传输最多处理的文件数，避免超大目录一次性占用内存与 IPC。 */
export const MAX_TRANSFER_FILES = 2000
/** 单次传输最多处理的目录数。 */
export const MAX_TRANSFER_DIRS = 2000
/** 单次请求最多接受的顶层传输路径数。 */
export const MAX_TRANSFER_ROOTS = 50
/** 返回给渲染层的失败/跳过明细上限，计数仍为全量。 */
export const MAX_TRANSFER_ISSUES = 20

export interface TransferProgress {
  totalFiles: number
  doneFiles: number
  currentName: string | null
  transferred: number
  total: number
}

export interface TransferHooks {
  onProgress?: (progress: TransferProgress) => void
  /** 会话关闭后返回 true，传输在下一个文件前中止 */
  isCancelled?: () => boolean
}

export interface TransferOutcome {
  totalFiles: number
  doneFiles: number
  failedFiles: number
  skippedFiles: number
  errors: SshTransferIssue[]
  skipped: SshTransferIssue[]
}

interface UploadDir {
  remotePath: string
  relativeName: string
}

interface UploadFile {
  localPath: string
  remotePath: string
  relativeName: string
}

interface DownloadDir {
  localPath: string
  relativeName: string
}

interface DownloadFile {
  remotePath: string
  localPath: string
  relativeName: string
}

interface PlanIssues {
  errors: SshTransferIssue[]
  skipped: SshTransferIssue[]
  failedCount: number
  skippedCount: number
}

function createIssues(): PlanIssues {
  return { errors: [], skipped: [], failedCount: 0, skippedCount: 0 }
}

function addError(issues: PlanIssues, name: string, message: string): void {
  issues.failedCount += 1
  if (issues.errors.length < MAX_TRANSFER_ISSUES) issues.errors.push({ name, message })
}

function addSkipped(issues: PlanIssues, name: string, message: string): void {
  issues.skippedCount += 1
  if (issues.skipped.length < MAX_TRANSFER_ISSUES) issues.skipped.push({ name, message })
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  return '传输失败'
}

function joinRemote(dir: string, name: string): string {
  return dir === '/' ? `/${name}` : `${dir}/${name}`
}

function ensureNotCancelled(hooks: TransferHooks): void {
  if (hooks.isCancelled?.()) throw new Error('SSH 会话已断开，传输已中止')
}

function createReporter(hooks: TransferHooks, totalFiles: number): {
  emit: (patch: Partial<TransferProgress>) => void
} {
  let snapshot: TransferProgress = {
    totalFiles,
    doneFiles: 0,
    currentName: null,
    transferred: 0,
    total: 0
  }
  return {
    emit: (patch) => {
      snapshot = { ...snapshot, ...patch }
      hooks.onProgress?.({ ...snapshot })
    }
  }
}

function assertPlanFileLimit(plan: { files: unknown[] }): void {
  if (plan.files.length >= MAX_TRANSFER_FILES) {
    throw new Error(`单次传输最多 ${MAX_TRANSFER_FILES} 个文件`)
  }
}

function assertPlanDirLimit(plan: { dirs: unknown[] }): void {
  if (plan.dirs.length >= MAX_TRANSFER_DIRS) {
    throw new Error(`单次传输目录数量超过上限（${MAX_TRANSFER_DIRS}）`)
  }
}

function friendly(error: unknown): string {
  return toFriendlySshSftpMessage(error)
}

function sftpStat(sftp: SFTPWrapper, path: string): Promise<Stats> {
  return new Promise((resolve, reject) => {
    sftp.stat(path, (error, stats) => {
      if (error) reject(new Error(friendly(error)))
      else resolve(stats)
    })
  })
}

function sftpReaddir(sftp: SFTPWrapper, path: string): Promise<FileEntryWithStats[]> {
  return new Promise((resolve, reject) => {
    sftp.readdir(path, (error, list) => {
      if (error) reject(new Error(friendly(error)))
      else resolve(list)
    })
  })
}

function ensureRemoteDirectory(sftp: SFTPWrapper, path: string): Promise<void> {
  return new Promise((resolve, reject) => {
    sftp.stat(path, (statError, stats) => {
      if (!statError) {
        if (stats.isDirectory()) resolve()
        else reject(new Error('远端已存在同名文件，无法创建目录'))
        return
      }
      const code = (statError as { code?: number }).code
      if (code !== 2 && !/no such file/i.test(statError.message)) {
        reject(new Error(friendly(statError)))
        return
      }
      sftp.mkdir(path, (mkdirError) => {
        if (!mkdirError) {
          resolve()
          return
        }
        // 并发或已存在目录时再确认一次，避免把“已存在”误报为失败
        sftp.stat(path, (retryError, retryStats) => {
          if (!retryError && retryStats.isDirectory()) resolve()
          else reject(new Error(friendly(mkdirError)))
        })
      })
    })
  })
}

function fastPutWithProgress(
  sftp: SFTPWrapper,
  localPath: string,
  remotePath: string,
  onStep: (transferred: number, total: number) => void
): Promise<void> {
  return new Promise((resolve, reject) => {
    sftp.fastPut(
      localPath,
      remotePath,
      {
        step: (transferred, _chunk, fileSize) => onStep(transferred, fileSize)
      },
      (error) => {
        if (error) reject(new Error(friendly(error)))
        else resolve()
      }
    )
  })
}

function fastGetWithProgress(
  sftp: SFTPWrapper,
  remotePath: string,
  localPath: string,
  onStep: (transferred: number, total: number) => void
): Promise<void> {
  return new Promise((resolve, reject) => {
    sftp.fastGet(
      remotePath,
      localPath,
      {
        step: (transferred, _chunk, fileSize) => onStep(transferred, fileSize)
      },
      (error) => {
        if (error) reject(new Error(friendly(error)))
        else resolve()
      }
    )
  })
}

async function planUploadDir(
  localDir: string,
  remoteDir: string,
  relativeDir: string,
  plan: { dirs: UploadDir[]; files: UploadFile[] },
  issues: PlanIssues
): Promise<void> {
  let items
  try {
    items = await readdir(localDir, { withFileTypes: true })
  } catch {
    addError(issues, relativeDir, '本地目录无法读取')
    return
  }
  items.sort((a, b) => a.name.localeCompare(b.name))

  for (const item of items) {
    const relativeName = `${relativeDir}/${item.name}`
    let safeName: string
    try {
      safeName = assertSafeEntryName(item.name)
    } catch {
      addSkipped(issues, relativeName, '文件名不合法，已跳过')
      continue
    }
    if (item.isSymbolicLink()) {
      addSkipped(issues, relativeName, '已跳过符号链接')
      continue
    }
    const localPath = joinLocal(localDir, item.name)
    if (item.isDirectory()) {
      assertPlanDirLimit(plan)
      const remotePath = joinRemote(remoteDir, safeName)
      plan.dirs.push({ remotePath, relativeName })
      await planUploadDir(localPath, remotePath, relativeName, plan, issues)
    } else if (item.isFile()) {
      assertPlanFileLimit(plan)
      plan.files.push({
        localPath,
        remotePath: joinRemote(remoteDir, safeName),
        relativeName
      })
    } else {
      addSkipped(issues, relativeName, '已跳过非普通文件')
    }
  }
}

async function planUploadRoot(
  root: string,
  remoteDir: string,
  plan: { dirs: UploadDir[]; files: UploadFile[] },
  issues: PlanIssues
): Promise<void> {
  const name = basename(root)
  let safeName: string
  try {
    safeName = assertSafeEntryName(name)
  } catch {
    addError(issues, root, '文件名不合法，无法上传')
    return
  }

  let info
  try {
    info = await lstat(root)
  } catch {
    addError(issues, safeName, '本地文件不存在或无法访问')
    return
  }
  if (info.isSymbolicLink()) {
    addSkipped(issues, safeName, '已跳过符号链接')
    return
  }
  if (info.isDirectory()) {
    assertPlanDirLimit(plan)
    const remotePath = joinRemote(remoteDir, safeName)
    plan.dirs.push({ remotePath, relativeName: safeName })
    await planUploadDir(root, remotePath, safeName, plan, issues)
  } else if (info.isFile()) {
    assertPlanFileLimit(plan)
    plan.files.push({
      localPath: root,
      remotePath: joinRemote(remoteDir, safeName),
      relativeName: safeName
    })
  } else {
    addSkipped(issues, safeName, '已跳过非普通文件')
  }
}

/** 递归上传本地文件或目录到已校验的远端目录；单文件失败不中断其余文件。 */
export async function uploadLocalPaths(
  sftp: SFTPWrapper,
  localPaths: string[],
  remoteDir: string,
  hooks: TransferHooks = {}
): Promise<TransferOutcome> {
  const plan = { dirs: [] as UploadDir[], files: [] as UploadFile[] }
  const issues = createIssues()
  for (const root of localPaths) {
    await planUploadRoot(root, remoteDir, plan, issues)
  }

  const reporter = createReporter(hooks, plan.files.length)
  reporter.emit({ currentName: null, transferred: 0, total: 0 })

  for (const dir of plan.dirs) {
    ensureNotCancelled(hooks)
    try {
      await ensureRemoteDirectory(sftp, dir.remotePath)
    } catch (error) {
      addError(issues, dir.relativeName, errorMessage(error))
    }
  }

  let doneFiles = 0
  for (const file of plan.files) {
    ensureNotCancelled(hooks)
    reporter.emit({ currentName: file.relativeName, transferred: 0, total: 0 })
    try {
      let total = 0
      await fastPutWithProgress(sftp, file.localPath, file.remotePath, (transferred, fileSize) => {
        total = fileSize
        reporter.emit({
          currentName: file.relativeName,
          transferred: Math.min(transferred, fileSize),
          total: fileSize
        })
      })
      doneFiles += 1
      reporter.emit({
        doneFiles,
        currentName: file.relativeName,
        transferred: total,
        total
      })
    } catch (error) {
      addError(issues, file.relativeName, errorMessage(error))
    }
  }

  return {
    totalFiles: plan.files.length,
    doneFiles,
    failedFiles: issues.failedCount,
    skippedFiles: issues.skippedCount,
    errors: issues.errors,
    skipped: issues.skipped
  }
}

async function planDownloadEntries(
  sftp: SFTPWrapper,
  remoteDir: string,
  localDir: string,
  relativeDir: string,
  plan: { dirs: DownloadDir[]; files: DownloadFile[] },
  issues: PlanIssues
): Promise<void> {
  let entries: FileEntryWithStats[]
  try {
    entries = await sftpReaddir(sftp, remoteDir)
  } catch (error) {
    addError(issues, relativeDir, errorMessage(error))
    return
  }
  entries.sort((a, b) => a.filename.localeCompare(b.filename))

  for (const entry of entries) {
    if (entry.filename === '.' || entry.filename === '..') continue
    const relativeName = relativeDir ? `${relativeDir}/${entry.filename}` : entry.filename
    let safeName: string
    try {
      safeName = assertSafeEntryName(entry.filename)
    } catch {
      addSkipped(issues, relativeName, '文件名不合法，已跳过')
      continue
    }
    if (entry.attrs.isSymbolicLink()) {
      addSkipped(issues, relativeName, '已跳过符号链接')
      continue
    }
    const remotePath = joinRemote(remoteDir, safeName)
    const localPath = joinLocal(localDir, safeName)
    if (entry.attrs.isDirectory()) {
      assertPlanDirLimit(plan)
      plan.dirs.push({ localPath, relativeName })
      await planDownloadEntries(sftp, remotePath, localPath, relativeName, plan, issues)
    } else if (entry.attrs.isFile()) {
      assertPlanFileLimit(plan)
      plan.files.push({ remotePath, localPath, relativeName })
    } else {
      addSkipped(issues, relativeName, '已跳过非普通文件')
    }
  }
}

async function collectDownloadRoot(
  sftp: SFTPWrapper,
  remotePath: string,
  localDir: string,
  plan: { dirs: DownloadDir[]; files: DownloadFile[] },
  issues: PlanIssues
): Promise<void> {
  const name = basename(remotePath)
  let safeName: string
  try {
    safeName = assertSafeEntryName(name)
  } catch {
    addSkipped(issues, remotePath, '远端名称不合法，已跳过')
    return
  }
  let attrs: Stats
  try {
    attrs = await sftpStat(sftp, remotePath)
  } catch (error) {
    addError(issues, safeName, errorMessage(error))
    return
  }
  if (attrs.isSymbolicLink()) {
    addSkipped(issues, safeName, '已跳过符号链接')
    return
  }
  const localPath = joinLocal(localDir, safeName)
  if (attrs.isDirectory()) {
    assertPlanDirLimit(plan)
    plan.dirs.push({ localPath, relativeName: safeName })
    await planDownloadEntries(sftp, remotePath, localPath, safeName, plan, issues)
  } else if (attrs.isFile()) {
    assertPlanFileLimit(plan)
    plan.files.push({ remotePath, localPath, relativeName: safeName })
  } else {
    addSkipped(issues, safeName, '已跳过非普通文件')
  }
}

/** 递归下载已解析的远端文件或目录到本地目录；单文件失败不中断其余文件。 */
export async function downloadRemotePaths(
  sftp: SFTPWrapper,
  remotePaths: string[],
  localDir: string,
  hooks: TransferHooks = {}
): Promise<TransferOutcome> {
  const plan = { dirs: [] as DownloadDir[], files: [] as DownloadFile[] }
  const issues = createIssues()
  for (const remotePath of remotePaths) {
    await collectDownloadRoot(sftp, remotePath, localDir, plan, issues)
  }

  const reporter = createReporter(hooks, plan.files.length)
  reporter.emit({ currentName: null, transferred: 0, total: 0 })

  for (const dir of plan.dirs) {
    ensureNotCancelled(hooks)
    try {
      await mkdir(dir.localPath, { recursive: true })
    } catch (error) {
      addError(issues, dir.relativeName, `无法创建本地目录：${errorMessage(error)}`)
    }
  }

  let doneFiles = 0
  for (const file of plan.files) {
    ensureNotCancelled(hooks)
    reporter.emit({ currentName: file.relativeName, transferred: 0, total: 0 })
    try {
      let total = 0
      await fastGetWithProgress(sftp, file.remotePath, file.localPath, (transferred, fileSize) => {
        total = fileSize
        reporter.emit({
          currentName: file.relativeName,
          transferred: Math.min(transferred, fileSize),
          total: fileSize
        })
      })
      doneFiles += 1
      reporter.emit({
        doneFiles,
        currentName: file.relativeName,
        transferred: total,
        total
      })
    } catch (error) {
      addError(issues, file.relativeName, errorMessage(error))
    }
  }

  return {
    totalFiles: plan.files.length,
    doneFiles,
    failedFiles: issues.failedCount,
    skippedFiles: issues.skippedCount,
    errors: issues.errors,
    skipped: issues.skipped
  }
}
