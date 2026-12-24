import { sshDeploymentExecutor, type DeploymentExecutor } from './deployment-executor'
import { connectSshClient } from './ssh.connector'
import program from './llm-deploy.py?raw'
import { resolveSshTarget } from '../services/ssh.service'
import { sshEvidence } from '../services/ssh-evidence'

export const MAX_LLM_RECEIPT_BYTES = 32 * 1024

export type LlmTemplateAction =
  | 'probe'
  | 'pull_and_start'
  | 'verify'
  | 'logs'
  | 'stop'
  | 'uninstall'

export interface LlmTemplateRequest {
  action: LlmTemplateAction
  spec: Record<string, unknown>
  deployId?: string
  version?: number
  rollbackVersion?: number
  expectedDeployId?: string
  tail?: number
  purgeWeights?: boolean
  restorePrevOnFailure?: boolean
  runtimeSecret?: { vllmApiKey?: string }
}

function sanitizeParsed(value: unknown, depth = 0): { data: unknown; suspicious: boolean } {
  if (typeof value === 'string') {
    const clean = sshEvidence(value, 2048)
    return { data: clean.text, suspicious: clean.suspicious }
  }
  if (typeof value === 'number' || typeof value === 'boolean' || value === null || value === undefined) {
    return { data: value, suspicious: false }
  }
  if (depth > 6) return { data: null, suspicious: false }
  if (Array.isArray(value)) {
    let suspicious = false
    const items = value.slice(0, 64).map((item) => {
      const res = sanitizeParsed(item, depth + 1)
      suspicious ||= res.suspicious
      return res.data
    })
    return { data: items, suspicious }
  }
  if (typeof value === 'object') {
    let suspicious = false
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, 64)) {
      const res = sanitizeParsed(v, depth + 1)
      suspicious ||= res.suspicious
      out[k] = res.data
    }
    return { data: out, suspicious }
  }
  return { data: null, suspicious: false }
}

/** 固定通过 `/usr/bin/python3 -I -c` 与 stdin JSON 执行模板，绝不拼接 shell 或经 argv 传密钥。 */
export async function runLlmTemplate(
  executor: DeploymentExecutor,
  request: LlmTemplateRequest,
  timeoutMs: number,
  signal: AbortSignal
): Promise<{ data: Record<string, unknown>; suspicious: boolean }> {
  const result = await executor.run(
    '/usr/bin/python3',
    ['-I', '-c', program],
    timeoutMs,
    signal,
    JSON.stringify(request)
  )
  if (
    result.cancelled ||
    result.timedOut ||
    result.truncated ||
    result.signal ||
    Buffer.byteLength(result.stdout, 'utf8') > MAX_LLM_RECEIPT_BYTES
  ) {
    throw new Error('大模型部署模板未取得完整回执，请人工核对远端状态')
  }
  const line = result.stdout.trim()
  if (!line || line.includes('\n')) {
    throw new Error('大模型部署模板回执格式异常')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(line)
  } catch {
    throw new Error('大模型部署模板回执 JSON 解析失败')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('大模型部署模板回执结构无效')
  }
  const sanitized = sanitizeParsed(parsed)
  const data = sanitized.data as Record<string, unknown>
  if (result.exitCode !== 0 && !data.status) {
    throw new Error('大模型部署模板执行失败，请核对目标主机环境与权限')
  }
  return { data, suspicious: sanitized.suspicious }
}

export async function invokeLlmHostTemplate(
  connectionId: string,
  revision: string,
  request: LlmTemplateRequest,
  timeoutMs: number,
  signal: AbortSignal
): Promise<{ data: Record<string, unknown>; suspicious: boolean }> {
  signal.throwIfAborted()
  const { target } = await resolveSshTarget(connectionId, revision)
  const client = await connectSshClient(target).catch(() => {
    throw new Error('SSH 连接失败，请核对连接管理中的目标、主机密钥与凭据')
  })
  try {
    return await runLlmTemplate(sshDeploymentExecutor(client), request, timeoutMs, signal)
  } finally {
    client.end()
  }
}
