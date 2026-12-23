import { randomUUID } from 'node:crypto'
import { mkdir as mkdirLocal, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { app, BrowserWindow, dialog, shell, type OpenDialogOptions, type WebContents } from 'electron'
import { appendAiAudit } from '../ai/audit'
import type { Client, ClientChannel, SFTPWrapper, Stats } from 'ssh2'
import type {
  BatchMetricsInput,
  BatchMetricsItem,
  BatchMetricsResult,
  DiagnosisLogSource,
  SshConnectInput,
  SshConnectResult,
  SshDownloadInput,
  SshDownloadResult,
  SshListDirInput,
  SshListDirResult,
  SshLocalListDirInput,
  SshLocalListDirResult,
  SshMetrics,
  SshMetricsHistory,
  SshProbeResult,
  SshMetricsSample,
  SshMkdirInput,
  SshMkdirResult,
  SshOpenRemoteFileInput,
  SshOpenRemoteFileResult,
  SshPickLocalFilesInput,
  SshPickLocalFilesResult,
  SshRemoteChmodInput,
  SshRemoteChmodResult,
  SshRemoteDeleteInput,
  SshRemoteDeleteResult,
  SshRemotePathInput,
  SshRemoteRenameInput,
  SshRemoteRenameResult,
  SshRemoteStatResult,
  SshResizeInput,
  SshSessionInput,
  SshSftpDownloadInput,
  SshSftpTransferEvent,
  SshSftpTransferResult,
  SshSftpUploadInput,
  SshTransferDirection,
  SshTransferStatus,
  SshUploadInput,
  SshUploadResult,
  SshWriteInput
} from '../../shared/api'
import {
  closeSshSession,
  connectSsh,
  probeHostKey as probeHostKeyAt,
  downloadSshFile,
  listSshDir,
  mkdirSsh,
  readSshLogTail,
  readSshMetrics,
  resolveSftpPath,
  toFriendlySshSftpMessage,
  uploadSshFile,
  writeSshFile,
  type SshTarget
} from '../connectors/ssh.connector'
import { readConnections, withConnections, rememberHostKey, type StoredConnection } from '../models/connection.repository'
import { getSecret } from '../models/secret.store'
import {
  assertLocalPath,
  assertMkdirName,
  assertRemoteMode,
  assertRemotePath,
  assertRenameName,
  assertSafeEntryName,
  assertSessionToken,
  assertTerminalInput,
  assertTerminalSize,
  assertTransferId,
  assertWithinHome,
  normalizeRemotePath
} from './ssh-guard'
import {
  chmodRemotePath,
  deleteRemotePaths,
  renameRemotePath,
  statRemotePath
} from './sftp-ops'
import {
  listLocalDirectory,
  resolveLocalDirectory
} from './sftp-local'
import {
  downloadRemotePaths,
  MAX_TRANSFER_ROOTS,
  uploadLocalPaths,
  type TransferOutcome,
  type TransferProgress
} from './sftp-transfer'

const MONITOR_INTERVAL_MS = 5000
const MAX_SAMPLES = 120
const MAX_WRITE_BYTES = 256 * 1024
const TRANSFER_PROGRESS_INTERVAL_MS = 120

interface SshSession {
  id: string
  token: string
  ownerId: number
  sender: WebContents
  client: Client
  stream: ClientChannel
  sftp: SFTPWrapper | null
  homePath: string | null
  decoder: StringDecoder
  closed: boolean
  samples: SshMetricsSample[]
  monitor: NodeJS.Timeout | null
  sampling?: Promise<SshMetrics>
  sampleFailed?: boolean
  latest?: { started: number; metrics: SshMetrics }
  lastNet: { at: number; rx: number; tx: number } | null
  transferBusy: boolean
}

const sessions = new Map<string, SshSession>()

export interface ResolvedSshTarget {
  connection: StoredConnection
  target: SshTarget
}

export async function resolveSshTarget(connectionId: string, expectedRevision?: string): Promise<ResolvedSshTarget> {
  return withConnections(async (items) => {
    const connection = items.find((item) => item.id === connectionId)
    if (!connection) throw new Error('连接不存在')
    if (connection.type !== 'ssh') throw new Error('该连接不是 SSH 类型')

    if (expectedRevision !== undefined && connection.updatedAt !== expectedRevision) {
      throw new Error('连接已更新，请重新核对采集目标')
    }
    const password = (await getSecret(connection.id)) ?? ''
    const privateKey = (await getSecret(`${connection.id}:privateKey`)) ?? ''
    const passphrase = (await getSecret(`${connection.id}:passphrase`)) ?? ''
    if (!password && !privateKey) throw new Error('该连接未保存密码或私钥，请编辑连接后补充')

    return {
      connection,
      target: {
        host: connection.host,
        port: connection.port,
        username: connection.username,
        password,
        privateKey,
        passphrase,
        hostKeyFingerprint: connection.hostKeyFingerprint ?? '',
        // 首次连接拿到指纹：立即落盘并留审计；已有指纹时仓库层拒绝覆盖
        onTrustHostKey: (info) => {
          void trustHostKey(connection, info).catch(() => console.warn('SSH 主机指纹未能保存，请重新核对'))
        }
      }
    }
  })
}

/** 只读取主机公钥指纹：只接受 host/port，不接收用户名与密码。 */
export async function probeHostKey(input: {
  host?: unknown
  port?: unknown
}): Promise<SshProbeResult> {
  const host = typeof input?.host === 'string' ? input.host.trim() : ''
  const port = Number(input?.port)

  if (!host) return { ok: false, message: '主机不能为空' }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, message: '端口需在 1-65535 之间' }
  }

  try {
    const info = await probeHostKeyAt(host, port)
    return { ok: true, message: '已读取主机指纹，请与运维提供的指纹核对', ...info }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : '读取主机指纹失败' }
  }
}

/**
 * 首次连接的主机公钥信任（TOFU）。只在配置里没有指纹时生效；
 * 已固定的指纹永不覆盖，覆盖等于取消锁定。
 */
async function trustHostKey(
  connection: StoredConnection,
  info: { fingerprint: string; algorithm: string }
): Promise<void> {
  const saved = await rememberHostKey(connection.id, info.fingerprint, connection.updatedAt)
  if (!saved) return

  void appendAiAudit({
    at: new Date().toISOString(),
    source: 'user',
    tool: 'ui_ssh_trust_host_key',
    connectionId: connection.id,
    status: 'ok',
    durationMs: 0,
    approval: 'allowed',
    args: `${connection.host}:${connection.port} ${info.algorithm} ${info.fingerprint.slice(0, 20)}…`
  })
}

function emitData(session: SshSession, chunk: Buffer): void {
  const text = session.decoder.write(chunk)
  if (text && !session.sender.isDestroyed()) {
    session.sender.send('ssh:data', { token: session.token, data: text })
  }
}

function recordSample(session: SshSession, metrics: SshMetrics): void {
  const now = Date.now()
  let netRxBps: number | null = null
  let netTxBps: number | null = null

  if (session.lastNet && metrics.netRxBytes !== null && metrics.netTxBytes !== null) {
    const seconds = (now - session.lastNet.at) / 1000
    if (seconds > 0) {
      netRxBps = Math.max(0, (metrics.netRxBytes - session.lastNet.rx) / seconds)
      netTxBps = Math.max(0, (metrics.netTxBytes - session.lastNet.tx) / seconds)
    }
  }
  if (metrics.netRxBytes !== null && metrics.netTxBytes !== null) {
    session.lastNet = { at: now, rx: metrics.netRxBytes, tx: metrics.netTxBytes }
  }

  session.samples.push({
    at: now,
    load1: metrics.load1,
    cpuCount: metrics.cpuCount,
    memoryUsed: metrics.memoryUsed,
    memoryTotal: metrics.memoryTotal,
    diskUsed: metrics.diskUsed,
    diskTotal: metrics.diskTotal,
    netRxBps,
    netTxBps
  })
  if (session.samples.length > MAX_SAMPLES) {
    session.samples.splice(0, session.samples.length - MAX_SAMPLES)
  }
}

/** 终端自己的历史定时器与前台读取共享一次采样，不跨会话或独立任务。 */
function sampleSession(session: SshSession): Promise<SshMetrics> {
  if (session.closed) return Promise.reject(new Error('SSH 会话已断开'))
  if (session.sampling) return session.sampling
  const started = Date.now()
  const latest = session.latest
  if (latest && started >= latest.started && started - latest.started < MONITOR_INTERVAL_MS) {
    return Promise.resolve(latest.metrics)
  }
  session.latest = undefined
  session.sampling = readSshMetrics(session.client).then(metrics => {
    if (session.closed) throw new Error('SSH 会话已断开')
    recordSample(session, metrics)
    session.latest = { started, metrics }
    session.sampleFailed = false
    return metrics
  }).catch(error => {
    session.sampleFailed = true
    throw error
  }).finally(() => { session.sampling = undefined })
  return session.sampling
}

function startMonitor(session: SshSession): void {
  // 前台请求自行接收失败；后台失败不打断终端，也不写入伪造的零值。
  const tick = () => {
    if (session.closed) return
    void sampleSession(session).catch(() => undefined)
    // 若前台刚采集过，等该样本到期即采集，避免错过一整轮。
    const age = session.latest ? Date.now() - session.latest.started : 0
    const delay = age > 0 && age < MONITOR_INTERVAL_MS ? MONITOR_INTERVAL_MS - age : MONITOR_INTERVAL_MS
    session.monitor = setTimeout(tick, delay)
  }
  tick()
}

function stopMonitor(session: SshSession): void {
  if (session.monitor) {
    clearTimeout(session.monitor)
    session.monitor = null
  }
}

function emitClose(session: SshSession, reason: string): void {
  if (session.closed) return
  session.closed = true
  stopMonitor(session)
  sessions.delete(session.id)

  const rest = session.decoder.end()
  if (rest && !session.sender.isDestroyed()) {
    session.sender.send('ssh:data', { token: session.token, data: rest })
  }
  if (!session.sender.isDestroyed()) {
    session.sender.send('ssh:close', { token: session.token, reason })
  }
}

function requireSession(input: SshSessionInput, ownerId: number): SshSession {
  const session = sessions.get(input.sessionId)
  if (!session) throw new Error('SSH 会话不存在或已断开')
  if (session.ownerId !== ownerId) throw new Error('无权操作该会话')
  return session
}

function requireSftp(session: SshSession): SFTPWrapper {
  if (!session.sftp) throw new Error('SFTP 不可用，仅终端模式')
  return session.sftp
}

/** 解析远程路径并 realpath：不再限制在 home 内，访问权限由登录账号的操作系统权限决定。 */
async function resolveRemotePath(session: SshSession, path: string): Promise<string> {
  const sftp = requireSftp(session)
  return resolveSftpPath(sftp, assertRemotePath(path))
}

function joinRemote(dir: string, name: string): string {
  return dir === '/' ? `/${name}` : `${dir}/${name}`
}

export async function connect(input: SshConnectInput, sender: WebContents): Promise<SshConnectResult> {
  const token = assertSessionToken(input.token)
  assertTerminalSize(input.cols, input.rows)
  const { target } = await resolveSshTarget(input.connectionId)

  // 握手输出可能早于 connect 返回，先缓存，会话建立后立即补发
  const pendingData: Buffer[] = []
  let pendingClose = false
  let live: SshSession | null = null

  const connection = await connectSsh(target, { cols: input.cols, rows: input.rows }, {
    onData: (chunk) => {
      if (live) emitData(live, chunk)
      else pendingData.push(chunk)
    },
    onClose: () => {
      if (live) emitClose(live, '连接已断开')
      else pendingClose = true
    }
  })

  const session: SshSession = {
    id: randomUUID(),
    token,
    ownerId: sender.id,
    sender,
    client: connection.client,
    stream: connection.stream,
    sftp: connection.sftp,
    homePath: connection.homePath,
    decoder: new StringDecoder('utf8'),
    closed: false,
    samples: [],
    monitor: null,
    lastNet: null,
    transferBusy: false
  }
  live = session
  sessions.set(session.id, session)
  if (!pendingClose) startMonitor(session)

  for (const chunk of pendingData.splice(0)) emitData(session, chunk)
  if (pendingClose) emitClose(session, '连接已断开')

  return {
    sessionId: session.id,
    sftpAvailable: connection.sftp !== null,
    homePath: connection.homePath
  }
}

export async function write(input: SshWriteInput, ownerId: number): Promise<void> {
  const session = requireSession(input, ownerId)
  const data = assertTerminalInput(input.data)
  try {
    session.stream.write(data)
  } catch {
    throw new Error('终端已断开，请重连后再试')
  }
}

export async function resize(input: SshResizeInput, ownerId: number): Promise<void> {
  const session = requireSession(input, ownerId)
  assertTerminalSize(input.cols, input.rows)
  try {
    session.stream.setWindow(input.rows, input.cols, 0, 0)
  } catch {
    // 断线时忽略尺寸更新
  }
}

export async function disconnect(input: SshSessionInput, ownerId: number): Promise<void> {
  const session = sessions.get(input.sessionId)
  if (!session || session.ownerId !== ownerId) return
  closeSshSession({
    client: session.client,
    stream: session.stream,
    sftp: session.sftp,
    homePath: session.homePath
  })
  emitClose(session, '已主动断开')
}

export async function listDir(input: SshListDirInput, ownerId: number): Promise<SshListDirResult> {
  const session = requireSession(input, ownerId)
  return listSshDir(session.sftp, assertRemotePath(input.path))
}

export async function upload(input: SshUploadInput, ownerId: number): Promise<SshUploadResult> {
  const session = requireSession(input, ownerId)
  const sftp = requireSftp(session)
  const remoteDir = await resolveRemotePath(session, input.remoteDir)

  const options = { title: '选择要上传的文件', properties: ['openFile' as const] }
  const focused = BrowserWindow.getFocusedWindow()
  const picked = focused
    ? await dialog.showOpenDialog(focused, options)
    : await dialog.showOpenDialog(options)
  if (picked.canceled || picked.filePaths.length === 0) return { saved: false }

  const localPath = picked.filePaths[0]
  const name = basename(localPath)
  const remotePath = joinRemote(remoteDir, name)

  const info = await stat(localPath)
  await uploadSshFile(sftp, localPath, remotePath)
  return { saved: true, name, size: info.size }
}

export async function download(input: SshDownloadInput, ownerId: number): Promise<SshDownloadResult> {
  const session = requireSession(input, ownerId)
  const sftp = requireSftp(session)
  const remotePath = await resolveRemotePath(session, input.remotePath)

  const options = {
    defaultPath: input.name || basename(remotePath),
    filters: [{ name: 'All Files', extensions: ['*'] }]
  }
  const focused = BrowserWindow.getFocusedWindow()
  const picked = focused
    ? await dialog.showSaveDialog(focused, options)
    : await dialog.showSaveDialog(options)
  if (picked.canceled || !picked.filePath) return { saved: false }

  await downloadSshFile(sftp, remotePath, picked.filePath)
  return { saved: true, path: picked.filePath }
}

export async function mkdir(input: SshMkdirInput, ownerId: number): Promise<SshMkdirResult> {
  const session = requireSession(input, ownerId)
  const sftp = requireSftp(session)
  const remoteDir = await resolveRemotePath(session, input.remoteDir)
  const name = assertMkdirName(input.name)
  const target = joinRemote(remoteDir, name)

  await mkdirSsh(sftp, target)
  return { path: target }
}

/* ---------------------------- 090 图形化 SFTP ---------------------------- */

function assertTransferSessionId(input: { sessionId?: unknown } | null | undefined): string {
  if (!input || typeof input !== 'object' || typeof input.sessionId !== 'string' || !input.sessionId) {
    throw new Error('SSH 会话标识不合法')
  }
  return input.sessionId
}

function collectRootPaths(input: unknown, validate: (path: string) => string): string[] {
  if (!Array.isArray(input)) throw new Error('传输路径列表不合法')
  if (input.length === 0) throw new Error('请选择至少一个传输路径')
  if (input.length > MAX_TRANSFER_ROOTS) {
    throw new Error(`单次最多传输 ${MAX_TRANSFER_ROOTS} 个顶层路径`)
  }
  return input.map((item) => {
    if (typeof item !== 'string') throw new Error('传输路径必须是字符串')
    return validate(item)
  })
}

function transferStatus(outcome: TransferOutcome): SshTransferStatus {
  const issues = outcome.failedFiles + outcome.skippedFiles
  if (issues === 0) return 'done'
  if (outcome.failedFiles > 0 && outcome.doneFiles === 0) return 'error'
  return 'partial'
}

interface TransferEmitter {
  push: (
    progress: TransferProgress,
    status: SshSftpTransferEvent['status'],
    immediate?: boolean,
    error?: string
  ) => void
  stop: () => void
}

/** 进度事件节流发送：文件切换即时发送，字节进度按 120ms 合并，结束时强制发送。 */
function createTransferEmitter(
  sender: WebContents,
  transferId: string,
  direction: SshTransferDirection
): TransferEmitter {
  let lastSentAt = 0
  let lastKey = ''
  let timer: NodeJS.Timeout | null = null
  let pending: SshSftpTransferEvent | null = null

  const send = (event: SshSftpTransferEvent): void => {
    if (!sender.isDestroyed()) sender.send('ssh:sftpTransfer', event)
  }
  const flush = (): void => {
    timer = null
    if (!pending) return
    lastSentAt = Date.now()
    send(pending)
    pending = null
  }
  const makeEvent = (
    progress: TransferProgress,
    status: SshSftpTransferEvent['status'],
    error?: string
  ): SshSftpTransferEvent => ({
    transferId,
    direction,
    status,
    totalFiles: progress.totalFiles,
    doneFiles: progress.doneFiles,
    currentName: progress.currentName,
    transferred: progress.transferred,
    total: progress.total,
    ...(error ? { error } : {})
  })

  return {
    push: (progress, status, immediate = false, error) => {
      const event = makeEvent(progress, status, error)
      const key = `${progress.currentName ?? ''}|${progress.doneFiles}|${progress.totalFiles}`
      const now = Date.now()
      if (immediate || key !== lastKey || now - lastSentAt >= TRANSFER_PROGRESS_INTERVAL_MS) {
        if (timer) {
          clearTimeout(timer)
          timer = null
        }
        lastKey = key
        lastSentAt = now
        pending = null
        send(event)
        return
      }
      pending = event
      if (!timer) {
        timer = setTimeout(flush, Math.max(10, TRANSFER_PROGRESS_INTERVAL_MS - (now - lastSentAt)))
      }
    },
    stop: () => {
      if (timer) {
        clearTimeout(timer)
        timer = null
      }
      pending = null
    }
  }
}

export async function listLocalDir(
  input?: SshLocalListDirInput
): Promise<SshLocalListDirResult> {
  if (input !== undefined && (typeof input !== 'object' || input === null)) {
    throw new Error('本地目录参数不合法')
  }
  const path = input && 'path' in input && input.path !== undefined ? input.path : undefined
  if (path !== undefined && typeof path !== 'string') {
    throw new Error('本地目录参数不合法')
  }
  return listLocalDirectory(path, homedir())
}

export async function pickLocalFiles(
  input?: SshPickLocalFilesInput
): Promise<SshPickLocalFilesResult> {
  const options: OpenDialogOptions = {
    title: '选择要上传的文件',
    properties: ['openFile', 'multiSelections']
  }
  const defaultPath = input && typeof input.defaultPath === 'string' ? input.defaultPath : ''
  if (defaultPath) {
    try {
      options.defaultPath = assertLocalPath(defaultPath)
    } catch {
      // 非法或过期的默认目录直接忽略，由系统决定初始位置
    }
  }
  const focused = BrowserWindow.getFocusedWindow()
  const picked = focused
    ? await dialog.showOpenDialog(focused, options)
    : await dialog.showOpenDialog(options)
  return { paths: picked.canceled ? [] : picked.filePaths }
}

export async function sftpUpload(
  input: SshSftpUploadInput,
  sender: WebContents
): Promise<SshSftpTransferResult> {
  const transferId = assertTransferId(input?.transferId)
  const sessionId = assertTransferSessionId(input)
  const session = requireSession({ sessionId }, sender.id)
  const sftp = requireSftp(session)
  if (session.transferBusy) throw new Error('当前会话已有传输任务，请稍候')
  session.transferBusy = true

  let emitter: TransferEmitter | null = null
  try {
    if (typeof input.remoteDir !== 'string') throw new Error('远程目录参数不合法')
    const remoteDir = await resolveRemotePath(session, input.remoteDir)
    const localPaths = collectRootPaths(input.localPaths, (path) => assertLocalPath(path))

    emitter = createTransferEmitter(sender, transferId, 'upload')
    const outcome = await uploadLocalPaths(sftp, localPaths, remoteDir, {
      onProgress: (progress) => emitter?.push(progress, 'running'),
      isCancelled: () => session.closed || !session.sftp
    })
    const status = transferStatus(outcome)
    const result: SshSftpTransferResult = {
      transferId,
      direction: 'upload',
      status,
      ...outcome
    }
    emitter.push(
      { totalFiles: outcome.totalFiles, doneFiles: outcome.doneFiles, currentName: null, transferred: 0, total: 0 },
      status,
      true
    )
    return result
  } catch (error) {
    const message = error instanceof Error ? error.message : '上传失败'
    emitter?.push(
      { totalFiles: 0, doneFiles: 0, currentName: null, transferred: 0, total: 0 },
      'error',
      true,
      message
    )
    throw error
  } finally {
    emitter?.stop()
    session.transferBusy = false
  }
}

export async function sftpDownload(
  input: SshSftpDownloadInput,
  sender: WebContents
): Promise<SshSftpTransferResult> {
  const transferId = assertTransferId(input?.transferId)
  const sessionId = assertTransferSessionId(input)
  const session = requireSession({ sessionId }, sender.id)
  const sftp = requireSftp(session)
  if (session.transferBusy) throw new Error('当前会话已有传输任务，请稍候')
  session.transferBusy = true

  let emitter: TransferEmitter | null = null
  try {
    if (typeof input.localDir !== 'string') throw new Error('本地目录参数不合法')
    const localDir = await resolveLocalDirectory(input.localDir)
    const remotePaths = collectRootPaths(input.remotePaths, (path) => assertRemotePath(path))
    const resolvedPaths: string[] = []
    for (const path of remotePaths) {
      resolvedPaths.push(await resolveRemotePath(session, path))
    }

    emitter = createTransferEmitter(sender, transferId, 'download')
    const outcome = await downloadRemotePaths(sftp, resolvedPaths, localDir, {
      onProgress: (progress) => emitter?.push(progress, 'running'),
      isCancelled: () => session.closed || !session.sftp
    })
    const status = transferStatus(outcome)
    const result: SshSftpTransferResult = {
      transferId,
      direction: 'download',
      status,
      ...outcome
    }
    emitter.push(
      { totalFiles: outcome.totalFiles, doneFiles: outcome.doneFiles, currentName: null, transferred: 0, total: 0 },
      status,
      true
    )
    return result
  } catch (error) {
    const message = error instanceof Error ? error.message : '下载失败'
    emitter?.push(
      { totalFiles: 0, doneFiles: 0, currentName: null, transferred: 0, total: 0 },
      'error',
      true,
      message
    )
    throw error
  } finally {
    emitter?.stop()
    session.transferBusy = false
  }
}

function requireInputSession(
  input: { sessionId?: unknown } | null | undefined,
  ownerId: number
): SshSession {
  if (!input || typeof input !== 'object' || typeof input.sessionId !== 'string' || !input.sessionId) {
    throw new Error('SSH 会话标识不合法')
  }
  return requireSession({ sessionId: input.sessionId }, ownerId)
}

/** 管理类操作统一词法归一化，并禁止直接操作根目录。 */
function manageRemotePath(path: unknown): string {
  if (typeof path !== 'string') throw new Error('远程路径必须是字符串')
  const normalized = normalizeRemotePath(path)
  if (normalized === '/') throw new Error('不允许操作根目录')
  return normalized
}

export async function statRemote(
  input: SshRemotePathInput,
  ownerId: number
): Promise<SshRemoteStatResult> {
  const session = requireInputSession(input, ownerId)
  const sftp = requireSftp(session)
  return statRemotePath(sftp, manageRemotePath(input.remotePath))
}

export async function renameRemote(
  input: SshRemoteRenameInput,
  ownerId: number
): Promise<SshRemoteRenameResult> {
  const session = requireInputSession(input, ownerId)
  const sftp = requireSftp(session)
  const path = manageRemotePath(input.remotePath)
  const newName = assertRenameName(input.newName)
  const target = await renameRemotePath(sftp, path, newName)
  return { path: target }
}

export async function deleteRemote(
  input: SshRemoteDeleteInput,
  ownerId: number
): Promise<SshRemoteDeleteResult> {
  const session = requireInputSession(input, ownerId)
  const sftp = requireSftp(session)
  const paths = collectRootPaths(input.remotePaths, (path) => manageRemotePath(path))
  if (session.transferBusy) throw new Error('当前会话已有传输任务，请稍候')
  session.transferBusy = true
  try {
    return await deleteRemotePaths(sftp, paths)
  } finally {
    session.transferBusy = false
  }
}

export async function chmodRemote(
  input: SshRemoteChmodInput,
  ownerId: number
): Promise<SshRemoteChmodResult> {
  const session = requireInputSession(input, ownerId)
  const sftp = requireSftp(session)
  const path = manageRemotePath(input.remotePath)
  const mode = assertRemoteMode(input.mode)
  await chmodRemotePath(sftp, path, mode)
  return { path, mode }
}

/** 下载远程普通文件到独立临时目录后交给系统默认程序打开。 */
export async function openRemoteFile(
  input: SshOpenRemoteFileInput,
  ownerId: number
): Promise<SshOpenRemoteFileResult> {
  const session = requireInputSession(input, ownerId)
  const sftp = requireSftp(session)
  if (typeof input.remotePath !== 'string') throw new Error('远程路径必须是字符串')
  const target = await resolveRemotePath(session, input.remotePath)
  const info = await new Promise<Stats>((resolve, reject) => {
    sftp.stat(target, (error, stats) => {
      if (error) reject(new Error(toFriendlySshSftpMessage(error)))
      else resolve(stats)
    })
  })
  if (!info.isFile()) throw new Error('仅支持打开远程普通文件，目录请直接进入')

  let name: string
  try {
    name = assertSafeEntryName(basename(target))
  } catch {
    throw new Error('远端文件名不兼容本地系统，无法打开')
  }
  const dir = join(app.getPath('temp'), 'opswharf-open', randomUUID())
  await mkdirLocal(dir, { recursive: true })
  const localPath = join(dir, name)
  await new Promise<void>((resolve, reject) => {
    sftp.fastGet(target, localPath, (error) => {
      if (error) reject(new Error(toFriendlySshSftpMessage(error)))
      else resolve()
    })
  })
  const openError = await shell.openPath(localPath)
  if (openError) throw new Error(`无法打开文件：${openError}`)
  return { path: localPath }
}

export async function metrics(input: SshSessionInput, ownerId: number): Promise<SshMetrics> {
  const session = requireSession(input, ownerId)
  return sampleSession(session)
}

export function metricsHistory(input: SshSessionInput, ownerId: number): SshMetricsHistory {
  const session = requireSession(input, ownerId)
  const last = session.samples.at(-1)
  const age = last ? Date.now() - last.at : 0
  const stale = !!session.sampleFailed || age < 0 || age >= 2 * MONITOR_INTERVAL_MS
  return { samples: session.samples.slice(), stale }
}

/**
 * 为 AI 工具采集一次主机指标：短连接、固定模板、采集后立即关闭。
 * 不接受任何用户命令，也不创建可复用的交互会话。
 */
export async function readConnectionMetrics(connectionId: string, expectedRevision?: string): Promise<SshMetrics> {
  const { target } = await resolveSshTarget(connectionId, expectedRevision)
  const connection = await connectSsh(
    target,
    { cols: 80, rows: 24 },
    { onData: () => {}, onClose: () => {} }
  )

  try {
    return await readSshMetrics(connection.client)
  } finally {
    closeSshSession(connection)
  }
}

const MAX_BATCH = 10
const MAX_LOG_LINES = 200
const MAX_LOG_CHARS = 20000

export interface SshLogTail {
  lines: string[]
  totalLines: number
  truncated: boolean
}

/**
 * 诊断剧本：读取固定日志来源的尾部。
 * 短连接、固定命令，不接受路径或命令参数；空输出由调用方按“无可读日志”处理。
 */
export async function readConnectionLogTail(
  connectionId: string,
  source: DiagnosisLogSource
): Promise<SshLogTail> {
  const { target } = await resolveSshTarget(connectionId)
  const connection = await connectSsh(
    target,
    { cols: 80, rows: 24 },
    { onData: () => {}, onClose: () => {} }
  )

  try {
    return await readClientLogTail(connection.client, source)
  } finally {
    closeSshSession(connection)
  }
}

export async function readClientLogTail(client: Client, source: DiagnosisLogSource): Promise<SshLogTail> {
  const raw = await readSshLogTail(client, source)
  const all = raw
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .filter((line) => line.trim().length > 0)
  const totalLines = all.length
  let lines = totalLines > MAX_LOG_LINES ? all.slice(totalLines - MAX_LOG_LINES) : all
  let truncated = totalLines > MAX_LOG_LINES
  const text = lines.join('\n')
  if (text.length > MAX_LOG_CHARS) {
    lines = text.slice(text.length - MAX_LOG_CHARS).split('\n')
    truncated = true
  }
  return { lines, totalLines, truncated }
}

/** 批量主机指标：固定只读模板，逐台执行，失败只标记该项。 */
export async function batchMetrics(input: BatchMetricsInput): Promise<BatchMetricsResult> {
  const ids = [...new Set(input.connectionIds)].filter(Boolean)
  if (ids.length === 0) throw new Error('请选择至少一个 SSH 连接')
  if (ids.length > MAX_BATCH) throw new Error(`批量最多 ${MAX_BATCH} 个连接`)

  const items = await readConnections()
  const results: BatchMetricsItem[] = []

  for (const id of ids) {
    const connection = items.find((item) => item.id === id)
    const name = connection?.name ?? id

    try {
      if (!connection) throw new Error('连接不存在')
      if (connection.type !== 'ssh') throw new Error('该连接不是 SSH 类型')
      const metrics = await readConnectionMetrics(id, connection.updatedAt)
      results.push({ connectionId: id, name, ok: true, metrics })
    } catch (cause) {
      results.push({
        connectionId: id,
        name,
        ok: false,
        error: cause instanceof Error ? cause.message : String(cause)
      })
    }
  }

  return { items: results }
}

/** AI 工具：浏览远程目录，只读；不限制 home 之外的路径。 */export async function listConnectionDir(
  connectionId: string,
  path?: string,
  expectedRevision?: string
): Promise<SshListDirResult> {
  const { target } = await resolveSshTarget(connectionId, expectedRevision)
  const connection = await connectSsh(
    target,
    { cols: 80, rows: 24 },
    { onData: () => {}, onClose: () => {} }
  )

  try {
    if (!connection.sftp) throw new Error('SFTP 不可用，仅终端模式')
    const start = path?.trim() || connection.homePath
    if (!start) throw new Error('无法确定远程目录，请显式传入绝对路径')
    return await listSshDir(connection.sftp, assertRemotePath(start))
  } finally {
    closeSshSession(connection)
  }
}

/** AI 工具：写入远程文本文件，限制在 home 内与 256 KB；审批由 MCP 层完成。 */
export async function writeConnectionFile(
  connectionId: string,
  remotePath: string,
  content: string
): Promise<{ path: string }> {
  if (content.length > MAX_WRITE_BYTES) throw new Error('文件内容最多 256 KB')

  const { target } = await resolveSshTarget(connectionId)
  const connection = await connectSsh(
    target,
    { cols: 80, rows: 24 },
    { onData: () => {}, onClose: () => {} }
  )

  try {
    if (!connection.sftp) throw new Error('SFTP 不可用，仅终端模式')
    const home = connection.homePath
    if (!home) throw new Error('无法确定 home 目录，已拒绝写文件')

    const cleaned = assertRemotePath(remotePath)
    const index = cleaned.lastIndexOf('/')
    const parent = index <= 0 ? '/' : cleaned.slice(0, index)
    const name = cleaned.slice(index + 1)
    if (!name || name === '.' || name === '..') throw new Error('远程文件路径不合法')

    const resolvedParent = await resolveSftpPath(connection.sftp, parent)
    const fullPath = joinRemote(resolvedParent, name)
    assertWithinHome(home, fullPath)

    await writeSshFile(connection.sftp, fullPath, content)
    return { path: fullPath }
  } finally {
    closeSshSession(connection)
  }
}
