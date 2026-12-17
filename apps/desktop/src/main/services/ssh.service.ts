import { randomUUID } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { basename } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { BrowserWindow, dialog, type WebContents } from 'electron'
import { appendAiAudit } from '../ai/audit'
import type { Client, ClientChannel, SFTPWrapper } from 'ssh2'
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
  SshMetrics,
  SshMetricsHistory,
  SshProbeResult,
  SshMetricsSample,
  SshMkdirInput,
  SshMkdirResult,
  SshResizeInput,
  SshSessionInput,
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
  uploadSshFile,
  writeSshFile,
  type SshTarget
} from '../connectors/ssh.connector'
import { readConnections, withConnections, rememberHostKey, type StoredConnection } from '../models/connection.repository'
import { getSecret } from '../models/secret.store'
import {
  assertMkdirName,
  assertRemotePath,
  assertSessionToken,
  assertTerminalInput,
  assertTerminalSize,
  assertWithinHome
} from './ssh-guard'

const MONITOR_INTERVAL_MS = 5000
const MAX_SAMPLES = 120
const MAX_WRITE_BYTES = 256 * 1024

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
  sampling: boolean
  lastNet: { at: number; rx: number; tx: number } | null
}

const sessions = new Map<string, SshSession>()

export interface ResolvedSshTarget {
  connection: StoredConnection
  target: SshTarget
}

export async function resolveSshTarget(connectionId: string): Promise<ResolvedSshTarget> {
  return withConnections(async (items) => {
    const connection = items.find((item) => item.id === connectionId)
    if (!connection) throw new Error('连接不存在')
    if (connection.type !== 'ssh') throw new Error('该连接不是 SSH 类型')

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

function startMonitor(session: SshSession): void {
  const tick = async (): Promise<void> => {
    if (session.closed || session.sampling) return
    session.sampling = true
    try {
      recordSample(session, await readSshMetrics(session.client))
    } catch {
      // 采样失败静默跳过，不影响终端
    } finally {
      session.sampling = false
    }
  }

  void tick()
  session.monitor = setInterval(() => void tick(), MONITOR_INTERVAL_MS)
}

function stopMonitor(session: SshSession): void {
  if (session.monitor) {
    clearInterval(session.monitor)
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

function requireHome(session: SshSession): string {
  if (!session.homePath) throw new Error('无法确定 home 目录，已拒绝该操作')
  return session.homePath
}

async function resolveWithinHome(session: SshSession, path: string): Promise<string> {
  const sftp = requireSftp(session)
  const home = requireHome(session)
  const resolved = await resolveSftpPath(sftp, assertRemotePath(path))
  return assertWithinHome(home, resolved)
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
    sampling: false,
    lastNet: null
  }
  live = session
  sessions.set(session.id, session)
  startMonitor(session)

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
  const remoteDir = await resolveWithinHome(session, input.remoteDir)

  const options = { title: '选择要上传的文件', properties: ['openFile' as const] }
  const focused = BrowserWindow.getFocusedWindow()
  const picked = focused
    ? await dialog.showOpenDialog(focused, options)
    : await dialog.showOpenDialog(options)
  if (picked.canceled || picked.filePaths.length === 0) return { saved: false }

  const localPath = picked.filePaths[0]
  const name = basename(localPath)
  const remotePath = joinRemote(remoteDir, name)
  assertWithinHome(requireHome(session), remotePath)

  const info = await stat(localPath)
  await uploadSshFile(sftp, localPath, remotePath)
  return { saved: true, name, size: info.size }
}

export async function download(input: SshDownloadInput, ownerId: number): Promise<SshDownloadResult> {
  const session = requireSession(input, ownerId)
  const sftp = requireSftp(session)
  const remotePath = await resolveWithinHome(session, input.remotePath)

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
  const remoteDir = await resolveWithinHome(session, input.remoteDir)
  const name = assertMkdirName(input.name)
  const target = joinRemote(remoteDir, name)
  assertWithinHome(requireHome(session), target)

  await mkdirSsh(sftp, target)
  return { path: target }
}

export async function metrics(input: SshSessionInput, ownerId: number): Promise<SshMetrics> {
  const session = requireSession(input, ownerId)
  return readSshMetrics(session.client)
}

export function metricsHistory(input: SshSessionInput, ownerId: number): SshMetricsHistory {
  const session = requireSession(input, ownerId)
  return { samples: session.samples.slice() }
}

/**
 * 为 AI 工具采集一次主机指标：短连接、固定模板、采集后立即关闭。
 * 不接受任何用户命令，也不创建可复用的交互会话。
 */
export async function readConnectionMetrics(connectionId: string): Promise<SshMetrics> {
  const { target } = await resolveSshTarget(connectionId)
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
    const raw = await readSshLogTail(connection.client, source)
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
  } finally {
    closeSshSession(connection)
  }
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
      const metrics = await readConnectionMetrics(id)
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
  path?: string
): Promise<SshListDirResult> {
  const { target } = await resolveSshTarget(connectionId)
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
