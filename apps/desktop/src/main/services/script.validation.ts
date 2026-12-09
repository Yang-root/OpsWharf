import type { ScriptInput, ScriptInterpreter, ScriptVerifyInput } from '../../shared/api'

export const SCRIPT_MAX_BYTES = 64 * 1024
export const SCRIPT_MAX_ARGS = 50
export const SCRIPT_MAX_ARG_BYTES = 4 * 1024
export const SCRIPT_MAX_WORKDIR = 512
export const SCRIPT_MIN_TIMEOUT_MS = 1_000
export const SCRIPT_MAX_TIMEOUT_MS = 600_000
export const SCRIPT_PREVIEW_TTL_MS = 60_000

export const SCRIPT_INTERPRETERS: ScriptInterpreter[] = ['bash', 'sh', 'python3']

export function isScriptInterpreter(value: unknown): value is ScriptInterpreter {
  return typeof value === 'string' && (SCRIPT_INTERPRETERS as string[]).includes(value)
}

/** 相对 home 的 POSIX 子目录；空字符串表示 home。 */
export function normalizeWorkdir(value: string): string {
  if (typeof value !== 'string') throw new Error('工作目录必须是字符串')
  const workdir = value.trim()
  if (!workdir) return ''
  if (workdir.length > SCRIPT_MAX_WORKDIR) throw new Error('工作目录过长')
  if (workdir.startsWith('/')) throw new Error('工作目录必须是相对 home 的子目录')
  if (workdir.includes('\\')) throw new Error('工作目录只支持 POSIX 路径分隔符')
  if (/[\u0000-\u001f]/.test(workdir)) throw new Error('工作目录包含非法字符')

  const segments = workdir.split('/')
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    throw new Error('工作目录不能包含空段、. 或 ..')
  }
  return segments.join('/')
}

function assertArgs(args: string[]): string[] {
  if (!Array.isArray(args)) throw new Error('参数必须是数组')
  if (args.length > SCRIPT_MAX_ARGS) throw new Error(`参数数量不能超过 ${SCRIPT_MAX_ARGS} 个`)
  return args.map((arg, index) => {
    if (typeof arg !== 'string') throw new Error(`第 ${index + 1} 个参数必须是字符串`)
    if (arg.includes('\u0000')) throw new Error(`第 ${index + 1} 个参数包含非法字符`)
    if (Buffer.byteLength(arg, 'utf8') > SCRIPT_MAX_ARG_BYTES) {
      throw new Error(`第 ${index + 1} 个参数过长`)
    }
    return arg
  })
}

function assertContent(content: string, label: string): string {
  if (typeof content !== 'string' || !content.trim()) throw new Error(`${label}内容不能为空`)
  if (Buffer.byteLength(content, 'utf8') > SCRIPT_MAX_BYTES) {
    throw new Error(`${label}内容不能超过 64 KB`)
  }
  return content
}

export function assertScriptVerify(input: ScriptVerifyInput): ScriptVerifyInput {
  if (!isScriptInterpreter(input.interpreter)) throw new Error('验证脚本解释器不受支持')
  assertTimeout(input.timeoutMs, '验证脚本')
  return {
    interpreter: input.interpreter,
    content: assertContent(input.content, '验证脚本'),
    timeoutMs: input.timeoutMs
  }
}

export function assertTimeout(timeoutMs: number, label = '脚本'): number {
  if (!Number.isInteger(timeoutMs) || timeoutMs < SCRIPT_MIN_TIMEOUT_MS || timeoutMs > SCRIPT_MAX_TIMEOUT_MS) {
    throw new Error(`${label}超时必须在 1 秒到 10 分钟之间`)
  }
  return timeoutMs
}

/** 校验并归一化脚本输入；保存与预览共用，任何一项不合法都拒绝。 */
export function assertScriptInput(input: ScriptInput): ScriptInput {
  if (!input || typeof input !== 'object') throw new Error('脚本参数无效')
  const name = typeof input.name === 'string' ? input.name.trim() : ''
  if (!name) throw new Error('脚本名称不能为空')
  if (name.length > 80) throw new Error('脚本名称不能超过 80 个字符')
  if (typeof input.connectionId !== 'string' || !input.connectionId) throw new Error('必须选择 SSH 连接')
  if (!isScriptInterpreter(input.interpreter)) throw new Error('脚本解释器不受支持')

  return {
    ...(input.id ? { id: input.id } : {}),
    name,
    connectionId: input.connectionId,
    interpreter: input.interpreter,
    content: assertContent(input.content, '脚本'),
    args: assertArgs(input.args),
    workdir: normalizeWorkdir(input.workdir),
    timeoutMs: assertTimeout(input.timeoutMs)
  }
}
