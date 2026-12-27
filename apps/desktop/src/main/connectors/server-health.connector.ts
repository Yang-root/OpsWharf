import type { Client } from 'ssh2'
import type { ServerHealthSection, SshMetrics } from '../../shared/api'
import { sshDeploymentExecutor, type DeploymentExecutor } from './deployment-executor'
import { connectSshClient, readSshMetrics, type SshTarget } from './ssh.connector'
import program from './server-health.py?raw'

export const MAX_SERVER_HEALTH_RECEIPT_BYTES = 64 * 1024
export const SERVER_HEALTH_TIMEOUT_MS = 15_000

export interface ServerHealthProbeRequest {
  sections: readonly ServerHealthSection[]
  topN: number
}

export type ServerHealthRawProbe =
  | {
      kind: 'python'
      data: Record<string, unknown>
    }
  | {
      kind: 'fallback_metrics'
      metrics: SshMetrics
      reason: string
    }

function isPythonMissing(exitCode: number | null, stderr: string): boolean {
  if (exitCode === 127) return true
  return /python3.*(?:not found|no such file|cannot execute)/i.test(stderr)
}

function destroyClient(client: Client | null): void {
  if (!client) return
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

export function isAbortLikeError(error: unknown): boolean {
  if (!error) return false
  if (error instanceof Error && (error.name === 'AbortError' || /已取消/.test(error.message))) {
    return true
  }
  return false
}

/** 通过固定 `/usr/bin/python3 -I -X utf8 -c` + stdin JSON 运行只读模板，严禁 shell 拼接。 */
export async function runServerHealthTemplate(
  executor: DeploymentExecutor,
  request: ServerHealthProbeRequest,
  timeoutMs: number,
  signal: AbortSignal
): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; pythonMissing: boolean; reason: string }> {
  const result = await executor.run(
    '/usr/bin/python3',
    ['-I', '-X', 'utf8', '-c', program],
    timeoutMs,
    signal,
    JSON.stringify({ sections: request.sections, topN: request.topN })
  )

  if (result.cancelled || signal.aborted) {
    const err = new Error('服务器状态采集已取消')
    err.name = 'AbortError'
    throw err
  }
  if (result.timedOut) {
    throw new Error('服务器状态采集超时，请检查主机连通性与负载')
  }
  if (isPythonMissing(result.exitCode, result.stderr)) {
    return {
      ok: false,
      pythonMissing: true,
      reason: '目标主机缺少 /usr/bin/python3，已降级为基础指标采集'
    }
  }
  if (
    result.truncated ||
    result.signal ||
    Buffer.byteLength(result.stdout, 'utf8') > MAX_SERVER_HEALTH_RECEIPT_BYTES
  ) {
    throw new Error('服务器状态采集回执超限或被截断，请重试')
  }
  const line = result.stdout.trim()
  if (!line || line.includes('\n')) {
    throw new Error('服务器状态采集回执格式异常')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(line)
  } catch {
    throw new Error('服务器状态采集回执 JSON 解析失败')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('服务器状态采集回执结构无效')
  }
  const data = parsed as Record<string, unknown>
  if (result.exitCode !== 0) {
    return {
      ok: false,
      pythonMissing: false,
      reason: typeof data.error === 'string' && data.error.trim() ? data.error.trim() : '采集模板执行失败'
    }
  }
  return { ok: true, data }
}

export interface ServerHealthConnectorDeps {
  connect?: (target: SshTarget, signal?: AbortSignal) => Promise<Client>
  createExecutor?: (client: Client) => DeploymentExecutor
  readFallbackMetrics?: (client: Client) => Promise<SshMetrics>
}

/**
 * Connector 层严格单向依赖：仅接收 Service 层已核验过修订的 SshTarget。
 * 建连与执行共享同一个 15s AbortController；中止时立即销毁 ssh2.Client；
 * 目标机缺 Python 3 时在同一 ssh2.Client 内降级复用 readSshMetrics(client)。
 */
export async function probeServerHealthHost(
  target: SshTarget,
  request: ServerHealthProbeRequest,
  signal: AbortSignal,
  timeoutMs = SERVER_HEALTH_TIMEOUT_MS,
  deps: ServerHealthConnectorDeps = {}
): Promise<ServerHealthRawProbe> {
  if (signal.aborted) {
    const err = new Error('服务器状态采集已取消')
    err.name = 'AbortError'
    throw err
  }

  const connect = deps.connect ?? connectSshClient
  const createExecutor = deps.createExecutor ?? sshDeploymentExecutor
  const readFallback = deps.readFallbackMetrics ?? readSshMetrics

  const combined = new AbortController()
  let timedOut = false
  let client: Client | null = null

  const onExternalAbort = (): void => {
    destroyClient(client)
    combined.abort()
  }
  signal.addEventListener('abort', onExternalAbort, { once: true })

  const timer = setTimeout(() => {
    timedOut = true
    destroyClient(client)
    combined.abort()
  }, timeoutMs)

  try {
    const startedAt = Date.now()
    client = await connect(target, combined.signal)
    if (combined.signal.aborted) {
      destroyClient(client)
      throw timedOut
        ? new Error('服务器状态采集超时，请检查主机连通性与负载')
        : Object.assign(new Error('服务器状态采集已取消'), { name: 'AbortError' })
    }

    const remainingMs = Math.max(1000, timeoutMs - (Date.now() - startedAt))
    const outcome = await runServerHealthTemplate(
      createExecutor(client),
      request,
      remainingMs,
      combined.signal
    )

    if (outcome.ok) {
      return { kind: 'python', data: outcome.data }
    }

    if (outcome.pythonMissing) {
      if (combined.signal.aborted) {
        throw timedOut
          ? new Error('服务器状态采集超时，请检查主机连通性与负载')
          : Object.assign(new Error('服务器状态采集已取消'), { name: 'AbortError' })
      }
      // 缺 Python 3：在当前同一 ssh2.Client 连接内降级复用 readSshMetrics(client)
      const fallbackMetrics = await Promise.race([
        readFallback(client),
        new Promise<never>((_, reject) => {
          combined.signal.addEventListener(
            'abort',
            () =>
              reject(
                timedOut
                  ? new Error('服务器状态采集超时，请检查主机连通性与负载')
                  : Object.assign(new Error('服务器状态采集已取消'), { name: 'AbortError' })
              ),
            { once: true }
          )
        })
      ])
      return {
        kind: 'fallback_metrics',
        metrics: fallbackMetrics,
        reason: outcome.reason
      }
    }

    throw new Error(outcome.reason)
  } catch (error) {
    if (timedOut) {
      throw new Error('服务器状态采集超时，请检查主机连通性与负载')
    }
    if (signal.aborted || isAbortLikeError(error)) {
      const err = new Error('服务器状态采集已取消')
      err.name = 'AbortError'
      throw err
    }
    if (error instanceof Error) throw error
    throw new Error('服务器状态采集失败，请检查 SSH 连接状态')
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', onExternalAbort)
    destroyClient(client)
  }
}
