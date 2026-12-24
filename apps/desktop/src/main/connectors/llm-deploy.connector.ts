import { sshDeploymentExecutor, type DeploymentExecutor } from './deployment-executor'
import { connectSshClient, type SshTarget } from './ssh.connector'
import program from './llm-deploy.py?raw'
import { maskSensitive } from '../ai/mask'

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

function maskErrorFields(value: unknown, depth = 0): unknown {
  if (typeof value === 'number' || typeof value === 'boolean' || value === null || value === undefined) {
    return value
  }
  if (typeof value === 'string') return value
  if (depth > 6) return null
  if (Array.isArray(value)) {
    return value.slice(0, 64).map((item) => maskErrorFields(item, depth + 1))
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, 64)) {
      // 仅对错误摘要做凭据脱敏，不误伤合法路径（如 /home/ops_admin/.opswharf-llm）或状态码（如 token_mode）；
      // 远端自由文本（tailSummary / sampleOutputPreview）由 Service 层定点经 sshEvidence() 隔离。
      if (k === 'error' && typeof v === 'string') {
        out[k] = maskSensitive(v).slice(0, 512)
      } else {
        out[k] = maskErrorFields(v, depth + 1)
      }
    }
    return out
  }
  return null
}

/** 固定通过 `/usr/bin/python3 -I -c` 与 stdin JSON 执行模板，绝不拼接 shell 或经 argv 传密钥。 */
export async function runLlmTemplate(
  executor: DeploymentExecutor,
  request: LlmTemplateRequest,
  timeoutMs: number,
  signal: AbortSignal
): Promise<Record<string, unknown>> {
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
  const data = maskErrorFields(parsed) as Record<string, unknown>
  if (result.exitCode !== 0 && !data.status) {
    throw new Error('大模型部署模板执行失败，请核对目标主机环境与权限')
  }
  return data
}

/** Connector 层严格单向依赖：仅接收 Service 层已解析并核验过修订的 SshTarget。 */
export async function invokeLlmHostTemplate(
  target: SshTarget,
  request: LlmTemplateRequest,
  timeoutMs: number,
  signal: AbortSignal
): Promise<Record<string, unknown>> {
  signal.throwIfAborted()
  const client = await connectSshClient(target).catch(() => {
    throw new Error('SSH 连接失败，请核对连接管理中的目标、主机密钥与凭据')
  })
  try {
    return await runLlmTemplate(sshDeploymentExecutor(client), request, timeoutMs, signal)
  } finally {
    client.end()
  }
}
