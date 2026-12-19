import type { Environment } from './connections'

/* ----------------------------- 044 受控脚本执行 ----------------------------- */

export type ScriptInterpreter = 'bash' | 'sh' | 'python3'
export type ScriptRunStatus = 'running' | 'succeeded' | 'failed' | 'timedout' | 'cancelled'
export type ScriptVerifyStatus = 'skipped' | 'passed' | 'failed'
export type ScriptOrigin = 'ui' | 'agent'

export interface ScriptDefinition {
  id: string
  name: string
  connectionId: string
  interpreter: ScriptInterpreter
  content: string
  /** 逐个参数传递，不拼接 shell 字符串 */
  args: string[]
  /** 相对远程 home 的子目录；空字符串表示 home */
  workdir: string
  timeoutMs: number
  version: number
  /** sha256(解释器 + 内容 + 参数 + 工作目录 + 超时) */
  contentHash: string
  createdAt: string
  updatedAt: string
}

export interface ScriptInput {
  id?: string
  name: string
  connectionId: string
  interpreter: ScriptInterpreter
  content: string
  args: string[]
  workdir: string
  timeoutMs: number
}

export interface ScriptVerifyInput {
  interpreter: ScriptInterpreter
  content: string
  timeoutMs: number
}

export interface ScriptPrepareInput {
  /** 已保存脚本；与 definition 二选一 */
  scriptId?: string
  /** 未保存的临时脚本（Agent 草拟或界面另存前试跑） */
  definition?: ScriptInput
  /** 可选验证脚本；缺省不验证 */
  verify?: ScriptVerifyInput
  origin: ScriptOrigin
}

export interface ScriptRunPreview {
  previewId: string
  expiresAt: string
  connectionId: string
  connectionName: string
  env: Environment
  scriptName: string
  interpreter: ScriptInterpreter
  content: string
  args: string[]
  workdir: string
  timeoutMs: number
  contentHash: string
  verify?: ScriptVerifyInput
}

export interface ScriptExecuteInput {
  previewId: string
  /** Agent 审批请求 id；界面本地执行为空 */
  approvalId?: string
  /** 生产连接必须由界面让用户输入连接名，服务端逐字比对 */
  confirmedName?: string
}

export interface ScriptExecuteResult {
  runId: string
}

export interface ScriptRunSummary {
  id: string
  scriptId: string | null
  scriptName: string
  connectionId: string
  connectionName: string
  env: Environment
  interpreter: ScriptInterpreter
  contentHash: string
  status: ScriptRunStatus
  exitCode: number | null
  startedAt: string | null
  finishedAt: string | null
  durationMs: number | null
  outputTruncated: boolean
  verifyStatus: ScriptVerifyStatus
  approvalId: string | null
  origin: ScriptOrigin
}

export interface ScriptRunDetail extends ScriptRunSummary {
  stdout: string
  stderr: string
  verifyOutput: string
  /** 远端临时目录清理失败时的说明；成功为 null */
  cleanupWarning: string | null
}

export interface ScriptRunQueryInput {
  connectionId?: string
  limit?: number
}

export interface ScriptRunEvent {
  runId: string
  type: 'output' | 'update'
  stream?: 'stdout' | 'stderr' | 'verify'
  chunk?: string
  status?: ScriptRunStatus
  exitCode?: number | null
}
