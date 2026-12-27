import type { Client } from 'ssh2'
import type { HostProfileSection } from '../../shared/api'
import { sshDeploymentExecutor, type DeploymentExecutor } from './deployment-executor'
import { connectSshClient, type SshTarget } from './ssh.connector'
import program from './host-profile.py?raw'

export const MAX_HOST_PROFILE_RECEIPT_BYTES = 64 * 1024
export const HOST_PROFILE_TIMEOUT_MS = 20_000

export interface HostProfileProbeRequest {
  sections: readonly HostProfileSection[]
  maxItems: number
}

export type HostProfileRawProbe = {
  kind: 'profile'
  data: Record<string, unknown>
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

/** 通过固定 `/usr/bin/python3 -I -X utf8 -c` + stdin JSON 运行只读画像模板，严禁 shell 拼接。 */
export async function runHostProfileTemplate(
  executor: DeploymentExecutor,
  request: HostProfileProbeRequest,
  timeoutMs: number,
  signal: AbortSignal
): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; pythonMissing: boolean; reason: string }> {
  const result = await executor.run(
    '/usr/bin/python3',
    ['-I', '-X', 'utf8', '-c', program],
    timeoutMs,
    signal,
    JSON.stringify({ sections: request.sections, maxItems: request.maxItems })
  )

  if (result.cancelled || signal.aborted) {
    const err = new Error('主机画像采集已取消')
    err.name = 'AbortError'
    throw err
  }
  if (result.timedOut) {
    throw new Error('主机画像采集超时，请检查主机连通性与负载')
  }
  if (isPythonMissing(result.exitCode, result.stderr)) {
    return {
      ok: false,
      pythonMissing: true,
      reason: '目标主机缺少 /usr/bin/python3，无法采集主机画像'
    }
  }
  if (
    result.truncated ||
    result.signal ||
    Buffer.byteLength(result.stdout, 'utf8') > MAX_HOST_PROFILE_RECEIPT_BYTES
  ) {
    throw new Error('主机画像回执超限或被截断，请刷新后重试')
  }
  const line = result.stdout.trim()
  if (!line || line.includes('\n')) {
    throw new Error('主机画像回执格式异常')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(line)
  } catch {
    throw new Error('主机画像回执 JSON 解析失败')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('主机画像回执结构无效')
  }
  const data = parsed as Record<string, unknown>
  if (result.exitCode !== 0) {
    return {
      ok: false,
      pythonMissing: false,
      reason:
        typeof data.error === 'string' && data.error.trim()
          ? data.error.trim()
          : '主机画像采集模板执行失败'
    }
  }
  return { ok: true, data }
}

export interface HostProfileConnectorDeps {
  connect?: (target: SshTarget, signal?: AbortSignal) => Promise<Client>
  createExecutor?: (client: Client) => DeploymentExecutor
}

/**
 * Connector 层严格单向依赖：仅接收 Service 层已核验过修订的 SshTarget。
 * 建连与执行共享 20s AbortController；中止时立即销毁 ssh2.Client。
 * 目标机缺 Python 3 时明确报错，不执行其他替代命令。
 */
export async function probeHostProfileHost(
  target: SshTarget,
  request: HostProfileProbeRequest,
  signal: AbortSignal,
  timeoutMs = HOST_PROFILE_TIMEOUT_MS,
  deps: HostProfileConnectorDeps = {}
): Promise<HostProfileRawProbe> {
  if (signal.aborted) {
    const err = new Error('主机画像采集已取消')
    err.name = 'AbortError'
    throw err
  }

  const connect = deps.connect ?? connectSshClient
  const createExecutor = deps.createExecutor ?? sshDeploymentExecutor
  const controller = new AbortController()
  let timedOut = false
  let client: Client | null = null
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  timer.unref?.()
  const onAbort = () => {
    controller.abort()
    destroyClient(client)
  }
  signal.addEventListener('abort', onAbort, { once: true })

  try {
    client = await connect(target, controller.signal)
    if (controller.signal.aborted) {
      throw new Error('主机画像采集已取消')
    }
    const executor = createExecutor(client)
    const result = await runHostProfileTemplate(executor, request, timeoutMs, controller.signal)
    if (!result.ok) {
      throw new Error(result.reason)
    }
    return { kind: 'profile', data: result.data }
  } catch (error) {
    if (signal.aborted) {
      const err = new Error('主机画像采集已取消')
      err.name = 'AbortError'
      throw err
    }
    if (timedOut) {
      throw new Error('主机画像采集超时，请检查主机连通性与负载')
    }
    if (error instanceof Error && (error.name === 'AbortError' || /已取消/.test(error.message))) {
      const err = new Error('主机画像采集已取消')
      err.name = 'AbortError'
      throw err
    }
    throw error
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', onAbort)
    destroyClient(client)
  }
}
