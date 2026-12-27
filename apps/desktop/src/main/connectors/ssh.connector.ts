import { Client, type ClientChannel, type ConnectConfig, type SFTPWrapper } from 'ssh2'
import type { DiagnosisLogSource, ScriptInterpreter, SshDirEntry, SshListDirResult, SshMetrics } from '../../shared/api'
import { fingerprintHostKey, hostKeyAlgorithm, sameFingerprint } from './ssh-hostkey'

export interface SshTarget {
  host: string
  port: number
  username: string
  password: string
  privateKey: string
  passphrase: string
  /** 已保存的主机公钥指纹；空表示尚未固定（首次连接后由调用方落盘） */
  hostKeyFingerprint?: string
  /** 首次连接拿到指纹时回调，供上层写仓储与审计；已固定时永不调用 */
  onTrustHostKey?: (info: { fingerprint: string; algorithm: string }) => void
}

export interface SshShellHandlers {
  onData: (chunk: Buffer) => void
  onClose: () => void
}

export interface SshShellSession {
  client: Client
  stream: ClientChannel
  sftp: SFTPWrapper | null
  homePath: string | null
}

const READY_TIMEOUT = 15_000
const METRICS_TIMEOUT = 6_000
const LOG_TIMEOUT = 8_000

/** 诊断剧本固定日志来源；不拼接任何用户输入。 */
const LOG_COMMANDS: Record<DiagnosisLogSource, string> = {
  system:
    'LC_ALL=C; tail -n 200 /var/log/syslog 2>/dev/null || tail -n 200 /var/log/messages 2>/dev/null',
  auth:
    'LC_ALL=C; tail -n 120 /var/log/auth.log 2>/dev/null || tail -n 120 /var/log/secure 2>/dev/null'
}

/** 指标采集固定模板，不拼接任何用户输入。 */
const METRICS_COMMAND = [
  'LC_ALL=C',
  "echo '#LOAD'",
  'cat /proc/loadavg 2>/dev/null',
  "echo '#MEM'",
  'free -b 2>/dev/null',
  "echo '#DISK'",
  'df -kP / 2>/dev/null',
  "echo '#NET'",
  'cat /proc/net/dev 2>/dev/null',
  "echo '#CPU'",
  'nproc 2>/dev/null',
  "echo '#UP'",
  'cat /proc/uptime 2>/dev/null'
].join('; ')

function buildConfig(target: SshTarget, onMismatch: (message: string) => void): ConnectConfig {
  const config: ConnectConfig = {
    host: target.host,
    port: target.port,
    username: target.username,
    readyTimeout: READY_TIMEOUT,
    keepaliveInterval: 10_000,
    keepaliveCountMax: 3,
    tryKeyboard: true
  }

  // 主机指纹校验：已固定则必须匹配；未固定则本次信任并交由上层落盘（TOFU）
  const expected = (target.hostKeyFingerprint ?? '').trim()
  config.hostVerifier = (key: Buffer, verify?: (valid: boolean) => void): boolean => {
    const actual = fingerprintHostKey(key)
    if (!expected) {
      target.onTrustHostKey?.({ fingerprint: actual, algorithm: hostKeyAlgorithm(key) })
      verify?.(true)
      return true
    }
    if (sameFingerprint(expected, actual)) {
      verify?.(true)
      return true
    }
    onMismatch(
      `主机指纹与已保存的不一致（已保存 ${expected}，本次为 ${actual}）。` +
        '可能是主机被更换或遭中间人劫持，已拒绝连接。请核实后再修改连接配置。'
    )
    verify?.(false)
    return false
  }

  if (target.privateKey) {
    config.privateKey = target.privateKey
    if (target.passphrase) config.passphrase = target.passphrase
  } else if (target.password) {
    config.password = target.password
  }

  return config
}

/** 指纹不匹配的原因按连接保存，避免并发连接互相覆盖。 */
const mismatchMessages = new WeakMap<Client, string>()

function buildConfigFor(client: Client, target: SshTarget): ConnectConfig {
  return buildConfig(target, (message) => mismatchMessages.set(client, message))
}

function toSshError(client: Client, error: unknown): Error {
  const mismatch = mismatchMessages.get(client)
  return new Error(mismatch ?? toFriendlySshMessage(error))
}

/**
 * 只读取主机公钥，不做认证。返回 `SHA256:` 指纹，供连接表单人工核对。
 * 一旦拿到公钥立即中止握手，不发送任何凭据。
 */export function probeHostKey(
  host: string,
  port: number,
  timeoutMs = 5_000
): Promise<{ fingerprint: string; algorithm: string }> {
  return new Promise((resolve, reject) => {
    const client = new Client()
    let settled = false

    const finish = (error?: Error, value?: { fingerprint: string; algorithm: string }): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        client.destroy()
      } catch {
        // 已销毁时忽略
      }
      if (error) reject(error)
      else resolve(value as { fingerprint: string; algorithm: string })
    }

    const timer = setTimeout(() => finish(new Error('读取主机指纹超时（5 秒）')), timeoutMs)

    client.on('error', (error) => finish(toSshError(client, error)))
    client.on('ready', () => finish(new Error('该主机未要求校验公钥即可连接，已中止')))
    client.connect({
      host,
      port,
      username: 'ops-probe',
      readyTimeout: timeoutMs,
      hostVerifier: (key: Buffer): boolean => {
        finish(undefined, { fingerprint: fingerprintHostKey(key), algorithm: hostKeyAlgorithm(key) })
        return false
      }
    })
  })
}

function attachKeyboard(client: Client, target: SshTarget): void {
  // 部分服务器强制 keyboard-interactive，用密码回答所有提示
  client.on('keyboard-interactive', (_name, _instructions, _lang, prompts, finish) => {
    finish(prompts.map(() => target.password))
  })
}

/** 打开独立 SFTP 通道；部署执行器需要自行上传 Compose 与 .env。 */
export function openSftp(client: Client): Promise<SFTPWrapper | null> {
  return new Promise((resolve) => {
    client.sftp((error, sftp) => {
      resolve(error ? null : sftp)
    })
  })
}

function sftpRealpath(sftp: SFTPWrapper, path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    sftp.realpath(path, (error, resolved) => {
      if (error) reject(error)
      else resolve(resolved)
    })
  })
}

export function connectSsh(
  target: SshTarget,
  size: { cols: number; rows: number },
  handlers: SshShellHandlers
): Promise<SshShellSession> {
  return new Promise((resolve, reject) => {
    const client = new Client()
    let settled = false

    const fail = (error: unknown): void => {
      if (settled) return
      settled = true
      client.end()
      reject(toSshError(client, error))
    }

    client.on('error', fail)
    attachKeyboard(client, target)

    client.on('ready', () => {
      client.shell({ term: 'xterm-256color', cols: size.cols, rows: size.rows }, async (error, stream) => {
        if (error) {
          fail(error)
          return
        }

        stream.on('data', (chunk: Buffer) => handlers.onData(chunk))
        stream.on('close', () => handlers.onClose())
        stream.on('error', () => {})

        let sftp: SFTPWrapper | null = null
        let homePath: string | null = null
        try {
          sftp = await openSftp(client)
          if (sftp) homePath = await sftpRealpath(sftp, '.')
        } catch {
          sftp = null
          homePath = null
        }

        settled = true
        resolve({ client, stream, sftp, homePath })
      })
    })

    client.on('close', () => {
      if (!settled) fail(new Error('连接已关闭'))
      else handlers.onClose()
    })

    client.connect(buildConfigFor(client, target))
  })
}

export async function testSshConnection(target: SshTarget): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const client = new Client()
    let done = false

    const finish = (error?: unknown): void => {
      if (done) return
      done = true
      client.end()
      if (error) reject(toSshError(client, error))
      else resolve()
    }

    client.on('ready', () => finish())
    client.on('error', (error) => finish(error))
    client.on('close', () => finish(new Error('连接已关闭')))
    attachKeyboard(client, target)
    client.connect(buildConfigFor(client, target))
  })
}

/** 建立不带 shell 的连接，供隧道、SFTP 短连接与只读探针使用；支持可选 AbortSignal 立即销毁连接。 */
export function connectSshClient(target: SshTarget, signal?: AbortSignal): Promise<Client> {
  if (signal?.aborted) {
    return Promise.reject(new Error('SSH 连接已取消'))
  }
  return new Promise((resolve, reject) => {
    const client = new Client()
    let settled = false

    const cleanup = (): void => {
      signal?.removeEventListener('abort', onAbort)
    }

    const destroyClient = (): void => {
      try {
        client.destroy()
      } catch {
        // 忽略销毁异常
      }
      try {
        client.end()
      } catch {
        // 忽略关闭异常
      }
    }

    const fail = (error: unknown): void => {
      if (settled) return
      settled = true
      cleanup()
      destroyClient()
      reject(toSshError(client, error))
    }

    const onAbort = (): void => {
      if (settled) return
      settled = true
      cleanup()
      destroyClient()
      reject(new Error('SSH 连接已取消'))
    }

    signal?.addEventListener('abort', onAbort, { once: true })
    client.on('error', fail)
    attachKeyboard(client, target)
    client.on('ready', () => {
      if (settled) {
        destroyClient()
        return
      }
      settled = true
      cleanup()
      client.removeListener('error', fail)
      // 隧道关闭后仍可能有错误事件，保持静默避免进程退出
      client.on('error', () => {})
      resolve(client)
    })
    client.on('close', () => {
      if (!settled) fail(new Error('连接已关闭'))
    })

    client.connect(buildConfigFor(client, target))
  })
}

export function closeSshSession(session: SshShellSession): void {
  try {
    session.stream.close()
  } catch {
    // 已关闭时忽略
  }
  try {
    session.client.end()
  } catch {
    // 已断开时忽略
  }
}

function parentPath(path: string): string {
  if (path === '/') return '/'
  const trimmed = path.replace(/\/+$/, '')
  const index = trimmed.lastIndexOf('/')
  return index <= 0 ? '/' : trimmed.slice(0, index)
}

export async function listSshDir(sftp: SFTPWrapper | null, path: string): Promise<SshListDirResult> {
  if (!sftp) throw new Error('SFTP 不可用，仅终端模式')

  const resolved = await new Promise<string>((resolve, reject) => {
    sftp.realpath(path, (error, value) => {
      if (error) reject(new Error(toFriendlySshSftpMessage(error)))
      else resolve(value)
    })
  })

  const entries = await new Promise<SshDirEntry[]>((resolve, reject) => {
    sftp.readdir(resolved, (error, list) => {
      if (error) {
        reject(new Error(toFriendlySshSftpMessage(error)))
        return
      }
      const mapped: SshDirEntry[] = list.map((item) => ({
        name: item.filename,
        type: item.attrs.isDirectory()
          ? 'dir'
          : item.attrs.isFile()
            ? 'file'
            : item.attrs.isSymbolicLink()
              ? 'link'
              : 'other',
        size: item.attrs.size,
        modifiedAt: item.attrs.mtime ? item.attrs.mtime * 1000 : null
      }))
      mapped.sort((a, b) => {
        if (a.type === 'dir' && b.type !== 'dir') return -1
        if (a.type !== 'dir' && b.type === 'dir') return 1
        return a.name.localeCompare(b.name)
      })
      resolve(mapped)
    })
  })

  return { path: resolved, parent: parentPath(resolved), entries }
}

/** realpath 包装：统一转成可读中文错误。 */
export async function resolveSftpPath(sftp: SFTPWrapper, path: string): Promise<string> {
  try {
    return await sftpRealpath(sftp, path)
  } catch (error) {
    throw new Error(toFriendlySshSftpMessage(error))
  }
}

export function uploadSshFile(
  sftp: SFTPWrapper,
  localPath: string,
  remotePath: string
): Promise<void> {
  return new Promise((resolve, reject) => {
    sftp.fastPut(localPath, remotePath, (error) => {
      if (error) reject(new Error(toFriendlySshSftpMessage(error)))
      else resolve()
    })
  })
}

export function downloadSshFile(
  sftp: SFTPWrapper,
  remotePath: string,
  localPath: string
): Promise<void> {
  return new Promise((resolve, reject) => {
    sftp.fastGet(remotePath, localPath, (error) => {
      if (error) reject(new Error(toFriendlySshSftpMessage(error)))
      else resolve()
    })
  })
}

export function mkdirSsh(sftp: SFTPWrapper, remotePath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    sftp.mkdir(remotePath, (error) => {
      if (error) reject(new Error(toFriendlySshSftpMessage(error)))
      else resolve()
    })
  })
}

export function writeSshFile(
  sftp: SFTPWrapper,
  remotePath: string,
  content: string,
  mode?: number
): Promise<void> {
  return new Promise((resolve, reject) => {
    const done = (error?: Error | null): void => {
      if (error) reject(new Error(toFriendlySshSftpMessage(error)))
      else resolve()
    }
    const data = Buffer.from(content, 'utf8')
    if (mode === undefined) sftp.writeFile(remotePath, data, done)
    else sftp.writeFile(remotePath, data, { mode }, done)
  })
}

function execCommand(
  client: Client,
  command: string,
  timeoutMs: number,
  timeoutMessage = '指标采集超时'
): Promise<string> {
  return new Promise((resolve, reject) => {
    let done = false
    const timer = setTimeout(() => {
      if (done) return
      done = true
      reject(new Error(timeoutMessage))
    }, timeoutMs)

    client.exec(command, (error, stream) => {
      if (error) {
        if (!done) {
          done = true
          clearTimeout(timer)
          reject(toSshError(client, error))
        }
        return
      }

      let output = ''
      stream.on('data', (chunk: Buffer) => {
        output += chunk.toString('utf8')
      })
      stream.stderr.on('data', () => {})
      stream.on('close', () => {
        if (done) return
        done = true
        clearTimeout(timer)
        resolve(output)
      })
      stream.on('error', (streamError: Error) => {
        if (done) return
        done = true
        clearTimeout(timer)
        reject(new Error(toFriendlySshMessage(streamError)))
      })
    })
  })
}

export interface SshCommandResult {
  stdout: string
  stderr: string
  exitCode: number | null
  /** 输出超过上限被截断 */
  truncated: boolean
}

const MAX_COMMAND_OUTPUT = 256 * 1024

/** 执行固定模板命令并保留 stderr 与退出码；超时不销毁共享连接。 */
export function execSshCommand(
  client: Client,
  command: string,
  timeoutMs = 15000
): Promise<SshCommandResult> {
  return new Promise((resolve, reject) => {
    let done = false
    let stdout = ''
    let stderr = ''
    let exitCode: number | null = null
    let truncated = false
    let streamRef: { close: () => void } | null = null

    const fail = (error: Error) => {
      if (done) return
      done = true
      clearTimeout(timer)
      try {
        streamRef?.close()
      } catch {
        // 已关闭
      }
      reject(error)
    }

    const timer = setTimeout(() => fail(new Error('命令执行超时')), timeoutMs)

    client.exec(command, (error, stream) => {
      if (error) {
        fail(new Error(toFriendlySshMessage(error)))
        return
      }
      streamRef = stream
      const append = (target: 'stdout' | 'stderr', chunk: Buffer): void => {
        const current = target === 'stdout' ? stdout : stderr
        if (current.length >= MAX_COMMAND_OUTPUT) {
          truncated = true
          return
        }
        const text = chunk.toString('utf8')
        const remaining = MAX_COMMAND_OUTPUT - current.length
        const next = text.length > remaining ? text.slice(0, remaining) : text
        if (next.length < text.length) truncated = true
        if (target === 'stdout') stdout += next
        else stderr += next
      }
      stream.on('data', (chunk: Buffer) => append('stdout', chunk))
      stream.stderr.on('data', (chunk: Buffer) => append('stderr', chunk))
      stream.on('exit', (code: number | null) => {
        exitCode = typeof code === 'number' ? code : null
      })
      stream.on('close', () => {
        if (done) return
        done = true
        clearTimeout(timer)
        resolve({ stdout, stderr, exitCode, truncated })
      })
      stream.on('error', (streamError: Error) => {
        fail(new Error(toFriendlySshMessage(streamError)))
      })
    })
  })
}

function section(raw: string, name: string): string[] {
  const lines = raw.split(/\r?\n/)
  const start = lines.findIndex((line) => line.trim() === name)
  if (start < 0) return []
  const result: string[] = []
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i].trim()
    if (/^#[A-Z]+$/.test(line)) break
    if (line) result.push(line)
  }
  return result
}

function toNumber(value: string | undefined): number | null {
  if (value === undefined) return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

/** 解析固定模板输出；缺失或格式不符的字段返回 null。 */
export function parseSshMetrics(raw: string): SshMetrics {
  const empty: SshMetrics = {
    load1: null,
    load5: null,
    load15: null,
    cpuCount: null,
    memoryUsed: null,
    memoryTotal: null,
    diskUsed: null,
    diskTotal: null,
    uptimeSeconds: null,
    netRxBytes: null,
    netTxBytes: null
  }

  const load = section(raw, '#LOAD')[0]?.split(/\s+/)
  if (load && load.length >= 3) {
    empty.load1 = toNumber(load[0])
    empty.load5 = toNumber(load[1])
    empty.load15 = toNumber(load[2])
  }

  const memory = section(raw, '#MEM')
  const memLine = memory.find((line) => line.startsWith('Mem:'))
  if (memLine) {
    const parts = memLine.split(/\s+/)
    empty.memoryTotal = toNumber(parts[1])
    empty.memoryUsed = toNumber(parts[2])
    const columns = memory.find(line => /^total\s/.test(line.trim()))?.trim().split(/\s+/)
    const available = columns?.indexOf('available') ?? -1
    if (available >= 0) empty.memoryAvailable = toNumber(parts[available + 1])
  }

  const diskLine = section(raw, '#DISK').find((line) => /^\S+\s+\d+\s+\d+\s+/.test(line))
  if (diskLine) {
    const parts = diskLine.split(/\s+/)
    const totalKb = toNumber(parts[1])
    const usedKb = toNumber(parts[2])
    empty.diskTotal = totalKb === null ? null : totalKb * 1024
    empty.diskUsed = usedKb === null ? null : usedKb * 1024
  }

  const cpu = toNumber(section(raw, '#CPU')[0])
  empty.cpuCount = cpu === null || cpu <= 0 ? null : cpu

  const uptime = toNumber(section(raw, '#UP')[0]?.split(/\s+/)[0])
  empty.uptimeSeconds = uptime === null ? null : Math.floor(uptime)

  let rxBytes = 0
  let txBytes = 0
  let hasNet = false
  for (const line of section(raw, '#NET')) {
    const match = /^([^:\s]+):\s*(.+)$/.exec(line)
    if (!match || match[1] === 'lo') continue
    const parts = match[2].trim().split(/\s+/)
    const rx = toNumber(parts[0])
    const tx = toNumber(parts[8])
    if (rx === null || tx === null) continue
    hasNet = true
    rxBytes += rx
    txBytes += tx
  }
  if (hasNet) {
    empty.netRxBytes = rxBytes
    empty.netTxBytes = txBytes
  }

  return empty
}

export async function readSshMetrics(client: Client): Promise<SshMetrics> {
  const raw = await execCommand(client, METRICS_COMMAND, METRICS_TIMEOUT)
  return parseSshMetrics(raw)
}

/** 读取固定来源的日志尾部；文件不存在或无权限时返回空字符串。 */
export async function readSshLogTail(
  client: Client,
  source: DiagnosisLogSource,
  timeoutMs = LOG_TIMEOUT
): Promise<string> {
  return execCommand(client, LOG_COMMANDS[source], timeoutMs, '日志读取超时')
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'object' && error !== null && typeof (error as { message?: unknown }).message === 'string') {
    return (error as { message: string }).message
  }
  return String(error)
}

export function toFriendlySshSftpMessage(error: unknown): string {
  const code = (error as { code?: number }).code
  const message = messageOf(error)
  if (code === 2 || /no such file/i.test(message)) return '目录不存在'
  if (code === 3 || /permission denied/i.test(message)) return '没有权限访问该目录'
  if (/failure/i.test(message)) return 'SFTP 操作失败，目标可能禁用了 sftp subsystem'
  return message
}

/** 把 ssh2 错误转成可读中文，避免堆栈与地址直接暴露。 */
export function toFriendlySshMessage(error: unknown): string {
  const message = messageOf(error)

  if (/All configured authentication methods failed|authentication failure/i.test(message)) {
    return '认证失败：请检查用户名、密码或私钥'
  }
  if (/Encrypted private.*passphrase|no passphrase/i.test(message)) {
    return '私钥已加密，请填写私钥口令'
  }
  if (/Cannot parse privateKey|Unsupported key format/i.test(message)) {
    return '私钥格式不正确'
  }
  if (/getaddrinfo|ENOTFOUND/i.test(message)) return '主机名无法解析'
  if (/ECONNREFUSED/i.test(message)) return '目标端口拒绝连接'
  if (/ETIMEDOUT|Timed out while waiting|timed out/i.test(message)) return '连接超时'
  if (/EHOSTUNREACH/i.test(message)) return '主机不可达'
  if (/handshake.*failed|no matching (host key|key exchange)/i.test(message)) return 'SSH 握手失败：算法不兼容'

  return message.replace(/^Error:\s*/i, '')
}

/* ------------------------------- 044 脚本执行 ------------------------------- */

/** stdout + stderr 合计转发上限；超出后丢弃并标记截断。 */
const SCRIPT_OUTPUT_LIMIT = 256 * 1024

/** POSIX 单引号转义：参数永远按字面量传递，不进入 shell 解析。 */
export function posixQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

export function scriptFileExtension(interpreter: ScriptInterpreter): string {
  return interpreter === 'python3' ? 'py' : 'sh'
}

/**
 * 固定命令骨架 + 逐项转义。分隔符与 `cd/exec/export` 都是常量，
 * 用户输入只出现在被引号包裹的参数位置。
 */
export function buildSshScriptCommand(options: {
  interpreter: ScriptInterpreter
  scriptPath: string
  cwd: string
  args: string[]
}): string {
  const args = options.args.map((arg) => ` ${posixQuote(arg)}`).join('')
  return `export LC_ALL=C; cd ${posixQuote(options.cwd)} && exec ${posixQuote(options.interpreter)} ${posixQuote(options.scriptPath)}${args}`
}

export interface SshScriptResult {
  stdout: string
  stderr: string
  truncated: boolean
  timedOut: boolean
  cancelled: boolean
  exitCode: number | null
  signal: string | null
}

export interface SshScriptHandle {
  done: Promise<SshScriptResult>
  cancel: () => void
}

/** 独立 exec 通道，不使用 PTY。仅主进程可提供一次性标准输入。 */
export function startSshScript(
  client: Client,
  options: {
    command: string
    timeoutMs: number
    stdin?: string
    onOutput?: (stream: 'stdout' | 'stderr', chunk: string) => void
  }
): SshScriptHandle {
  let channel: ClientChannel | null = null
  let cancelRequested = false
  let timedOut = false
  let forceFinish: (() => void) | null = null

  const terminate = (): void => {
    try {
      channel?.signal('TERM')
    } catch {
      // 服务端可能不支持 signal 请求
    }
    try {
      channel?.close()
    } catch {
      // 已关闭时忽略
    }
    // close 事件可能因连接异常迟迟不到，留一个兜底，避免 Promise 永久挂起
    setTimeout(() => forceFinish?.(), 1500)
  }

  const done = new Promise<SshScriptResult>((resolve, reject) => {
    let settled = false
    let exitCode: number | null = null
    let signal: string | null = null
    let bytes = 0
    let truncated = false
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    let timer: NodeJS.Timeout | null = null

    const finish = (error?: Error): void => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      if (error) {
        reject(error)
        return
      }
      resolve({
        stdout: Buffer.concat(stdout).toString('utf8'),
        stderr: Buffer.concat(stderr).toString('utf8'),
        truncated,
        timedOut,
        cancelled: cancelRequested,
        exitCode,
        signal
      })
    }
    forceFinish = () => finish()

    client.exec(options.command, (error, stream) => {
      if (error) {
        finish(toSshError(client, error))
        return
      }
      channel = stream
      if (cancelRequested) {
        terminate()
        return
      }

      timer = setTimeout(() => {
        timedOut = true
        terminate()
      }, options.timeoutMs)

      const copy = (target: Buffer[], kind: 'stdout' | 'stderr', chunk: Buffer): void => {
        if (bytes >= SCRIPT_OUTPUT_LIMIT) {
          truncated = true
          return
        }
        const remaining = SCRIPT_OUTPUT_LIMIT - bytes
        const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk
        target.push(Buffer.from(slice))
        bytes += slice.length
        if (slice.length < chunk.length) truncated = true
        options.onOutput?.(kind, slice.toString('utf8'))
      }

      stream.on('data', (chunk: Buffer) => copy(stdout, 'stdout', chunk))
      stream.stderr?.on('data', (chunk: Buffer) => copy(stderr, 'stderr', chunk))
      stream.on('exit', (code: number | null, sig: string | null) => {
        exitCode = code
        signal = sig
      })
      stream.on('close', (code: number | null, sig: string | null) => {
        if (exitCode === null) exitCode = code
        if (!signal) signal = sig
        finish()
      })
      stream.on('error', (streamError: Error) => finish(new Error(toFriendlySshMessage(streamError))))
      if (options.stdin !== undefined) stream.end(options.stdin)
    })
  })

  return {
    done,
    cancel: () => {
      cancelRequested = true
      if (channel) terminate()
    }
  }
}

export interface PreparedSshScript {
  client: Client
  runDir: string
  scriptPath: string
  cwd: string
  /** 删除远端运行目录；失败返回警告文案，成功返回 null */
  cleanup: () => Promise<string | null>
}

function sftpWriteFile(sftp: SFTPWrapper, path: string, content: string): Promise<void> {
  return new Promise((resolve, reject) => {
    sftp.writeFile(path, Buffer.from(content, 'utf8'), { mode: 0o600 }, (error) => {
      if (error) reject(new Error(toFriendlySshSftpMessage(error)))
      else resolve()
    })
  })
}

/** 建立独立连接、创建受管目录并上传脚本；调用方负责 close 与 cleanup。 */
export async function prepareSshScript(
  target: SshTarget,
  input: { runId: string; interpreter: ScriptInterpreter; content: string; workdir: string; requireUnprivileged?: boolean }
): Promise<PreparedSshScript> {
  if (!/^[a-zA-Z0-9-]+$/.test(input.runId)) throw new Error('运行标识非法')

  const client = await connectSshClient(target)
  try {
    if (input.requireUnprivileged) {
      const uid = (await execCommand(client, '/usr/bin/id -u', 5000, '核对执行用户超时')).trim()
      if (!/^[1-9]\d*$/.test(uid)) throw Error('Agent 通用脚本仅允许非特权账户执行')
    }
    const sftp = await openSftp(client)
    if (!sftp) throw new Error('SFTP 不可用，无法上传脚本')

    const home = await sftpRealpath(sftp, '.')
    const runDir = `${home}/.opswharf/runs/${input.runId}`
    const scriptPath = `${runDir}/script.${scriptFileExtension(input.interpreter)}`
    const requestedCwd = input.workdir ? `${home}/${input.workdir}` : home

    // 解析真实路径后再校验，阻止 home 内符号链接指向外部目录
    const resolvedCwd = (
      await execCommand(client, `realpath -e ${posixQuote(requestedCwd)}`, 5_000, '校验远程工作目录超时')
    ).trim()
    const homePrefix = home.endsWith('/') ? home : `${home}/`
    if (!resolvedCwd || (resolvedCwd !== home && !resolvedCwd.startsWith(homePrefix))) {
      throw new Error('工作目录越出 home，已拒绝执行')
    }

    await execCommand(client, `mkdir -p ${posixQuote(runDir)}`, 5_000, '创建远程脚本目录超时')
    await sftpWriteFile(sftp, scriptPath, input.content)
    await execCommand(
      client,
      `chmod 700 ${posixQuote(runDir)} && chmod 600 ${posixQuote(scriptPath)}`,
      5_000,
      '设置远程脚本权限超时'
    )

    return {
      client,
      runDir,
      scriptPath,
      cwd: resolvedCwd,
      cleanup: async () => {
        try {
          await execCommand(client, `rm -rf ${posixQuote(runDir)}`, 5_000, '清理远程脚本目录超时')
          return null
        } catch (error) {
          return error instanceof Error ? error.message : String(error)
        }
      }
    }
  } catch (error) {
    client.end()
    throw error
  }
}
