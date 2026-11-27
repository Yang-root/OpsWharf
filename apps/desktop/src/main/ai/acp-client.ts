import { spawn, type ChildProcess } from 'node:child_process'

/** JSON-RPC 2.0 消息；ACP 使用 NDJSON 分帧。 */
interface JsonRpcError {
  code: number
  message: string
  data?: unknown
}

interface JsonRpcMessage {
  jsonrpc?: string
  id?: number | string
  method?: string
  params?: unknown
  result?: unknown
  error?: JsonRpcError
}

export interface AcpExitInfo {
  code: number | null
  signal: string | null
  stderr: string
}

export interface AcpClientOptions {
  binPath: string
  args: string[]
  cwd: string
  env: NodeJS.ProcessEnv
  /** DSH → 客户端通知，例如 session/update。 */
  onNotification: (method: string, params: unknown) => void
  /** DSH → 客户端请求，例如 session/request_permission。 */
  onRequest: (method: string, params: unknown) => unknown | Promise<unknown>
  /** 子进程退出；stderr 为末尾若干行。 */
  onExit: (info: AcpExitInfo) => void
}

interface PendingRequest {
  method: string
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

/** 按行切分 NDJSON；保留最后一段不完整数据。 */
export function splitLines(pending: string, chunk: string): { lines: string[]; rest: string } {
  const parts = (pending + chunk).split('\n')
  const rest = parts.pop() ?? ''
  return { lines: parts.map((line) => line.trim()).filter((line) => line.length > 0), rest }
}

/**
 * ACP 客户端：在 dsh 子进程 stdio 上实现 JSON-RPC 请求、通知与服务端请求。
 * 不依赖 ACP SDK，避免主进程引入 DSH 运行时类型。
 */
export class AcpClient {
  private readonly child: ChildProcess
  private readonly options: AcpClientOptions
  private readonly pending = new Map<number | string, PendingRequest>()
  private readonly stderrLines: string[] = []
  private buffer = ''
  private nextId = 1
  private disposed = false
  private exited = false

  constructor(options: AcpClientOptions) {
    this.options = options
    this.child = spawn(options.binPath, options.args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
      windowsHide: true
    })

    this.child.stdout?.setEncoding('utf8')
    this.child.stderr?.setEncoding('utf8')
    this.child.stdout?.on('data', (chunk: string) => this.consume(chunk))
    this.child.stderr?.on('data', (chunk: string) => this.collectStderr(chunk))
    this.child.on('error', (error) => {
      this.failAll(new Error(`AI 引擎启动失败：${error.message}`))
      this.handleExit(null, null)
    })
    this.child.on('exit', (code, signal) => this.handleExit(code, signal))
  }

  /** 发送请求并等待响应。 */
  request<T>(method: string, params?: unknown, timeoutMs = 30_000): Promise<T> {
    if (this.disposed) return Promise.reject(new Error('AI 引擎已停止'))

    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`AI 引擎响应超时：${method}`))
      }, timeoutMs)

      this.pending.set(id, {
        method,
        resolve: (value) => resolve(value as T),
        reject,
        timer
      })
      this.write({ jsonrpc: '2.0', id, method, params })
    })
  }

  /** 发送通知，不等待响应。 */
  notify(method: string, params?: unknown): void {
    if (this.disposed) return
    this.write({ jsonrpc: '2.0', method, params })
  }

  /** stderr 末尾内容，用于错误提示。 */
  stderrTail(count = 20): string {
    return this.stderrLines.slice(-count).join('\n')
  }

  /** 关闭 stdin 并等待子进程退出；超时后强制结束。 */
  async dispose(graceMs = 1500): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.failAll(new Error('AI 引擎已停止'))

    try {
      this.child.stdin?.end()
    } catch {
      // stdin 可能已随进程退出关闭
    }

    await new Promise<void>((resolve) => {
      if (this.exited) return resolve()
      const timer = setTimeout(() => {
        try {
          this.child.kill()
        } catch {
          // 进程已退出
        }
        resolve()
      }, graceMs)
      this.child.once('exit', () => {
        clearTimeout(timer)
        resolve()
      })
    })
  }

  private write(message: JsonRpcMessage): void {
    const stdin = this.child.stdin
    if (!stdin || stdin.destroyed) return
    try {
      stdin.write(`${JSON.stringify(message)}\n`)
    } catch {
      // EPIPE 由 exit 事件统一处理
    }
  }

  private consume(chunk: string): void {
    const { lines, rest } = splitLines(this.buffer, chunk)
    this.buffer = rest
    for (const line of lines) this.handleLine(line)
  }

  private handleLine(line: string): void {
    let message: JsonRpcMessage
    try {
      message = JSON.parse(line) as JsonRpcMessage
    } catch {
      this.stderrLines.push(`无法解析 ACP 消息：${line.slice(0, 200)}`)
      return
    }

    if (message.id !== undefined && message.method === undefined) {
      this.settle(message)
      return
    }

    if (message.id !== undefined && message.method !== undefined) {
      void this.answer(message.id, message.method, message.params)
      return
    }

    if (message.method !== undefined) {
      this.options.onNotification(message.method, message.params)
    }
  }

  private settle(message: JsonRpcMessage): void {
    if (message.id === undefined) return
    const pending = this.pending.get(message.id)
    if (!pending) return

    clearTimeout(pending.timer)
    this.pending.delete(message.id)

    if (message.error) {
      pending.reject(new Error(`AI 引擎错误（${pending.method}）：${message.error.message}`))
      return
    }
    pending.resolve(message.result)
  }

  private async answer(id: number | string, method: string, params: unknown): Promise<void> {
    try {
      const result = await this.options.onRequest(method, params)
      this.write({ jsonrpc: '2.0', id, result: result ?? {} })
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      this.write({ jsonrpc: '2.0', id, error: { code: -32603, message: detail } })
    }
  }

  private collectStderr(chunk: string): void {
    for (const line of chunk.split(/\r?\n/)) {
      if (!line.trim()) continue
      this.stderrLines.push(line)
    }
    if (this.stderrLines.length > 200) {
      this.stderrLines.splice(0, this.stderrLines.length - 200)
    }
  }

  private failAll(error: Error): void {
    for (const [, pending] of this.pending) {
      clearTimeout(pending.timer)
      pending.reject(error)
    }
    this.pending.clear()
  }

  private handleExit(code: number | null, signal: string | null): void {
    if (this.exited) return
    this.exited = true
    this.failAll(new Error('AI 引擎已退出'))
    this.options.onExit({ code, signal, stderr: this.stderrTail(20) })
  }
}
