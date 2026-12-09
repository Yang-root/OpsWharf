import { randomUUID } from 'node:crypto'
import type {
  Environment,
  ScriptDefinition,
  ScriptExecuteInput,
  ScriptExecuteResult,
  ScriptInput,
  ScriptPrepareInput,
  ScriptRunDetail,
  ScriptRunEvent,
  ScriptRunQueryInput,
  ScriptRunSummary,
  ScriptVerifyInput,
  ScriptVerifyStatus
} from '../../shared/api'
import {
  buildSshScriptCommand,
  prepareSshScript,
  startSshScript,
  type PreparedSshScript,
  type SshTarget
} from '../connectors/ssh.connector'
import { readConnections, type StoredConnection } from '../models/connection.repository'
import {
  readScript,
  readScripts,
  removeScript,
  saveScript,
  scriptContentHash
} from '../models/script.repository'
import { resolveSshTarget } from './ssh.service'
import {
  assertScriptInput,
  assertScriptVerify,
  SCRIPT_PREVIEW_TTL_MS
} from './script.validation'

interface PendingPreview {
  preview: ReturnType<typeof buildPreview>
  origin: 'ui' | 'agent'
  definition: ScriptInput
  verify?: ScriptVerifyInput
  /** 已保存脚本的版本绑定；临时脚本为空 */
  bound: { id: string; version: number; contentHash: string } | null
  connectionName: string
  env: Environment
  expiresAtMs: number
}

interface RunRuntime {
  summary: ScriptRunSummary
  stdout: string
  stderr: string
  verifyOutput: string
  cleanupWarning: string | null
}

const TAIL_LIMIT = 32 * 1024

const previews = new Map<string, PendingPreview>()
const runs = new Map<string, RunRuntime>()
const activeRuns = new Map<string, { cancel: () => void }>()

let eventSink: ((event: ScriptRunEvent) => void) | null = null

/** T7 控制器注册后，把运行事件广播到渲染进程。 */
export function setScriptEventSink(sink: ((event: ScriptRunEvent) => void) | null): void {
  eventSink = sink
}

function emit(event: ScriptRunEvent): void {
  eventSink?.(event)
}

function tail(current: string, chunk: string): string {
  const next = current + chunk
  return next.length > TAIL_LIMIT ? next.slice(-TAIL_LIMIT) : next
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function buildPreview(input: {
  previewId: string
  expiresAt: string
  connection: StoredConnection
  definition: ScriptInput
  contentHash: string
  verify?: ScriptVerifyInput
}): {
  previewId: string
  expiresAt: string
  connectionId: string
  connectionName: string
  env: Environment
  scriptName: string
  interpreter: ScriptInput['interpreter']
  content: string
  args: string[]
  workdir: string
  timeoutMs: number
  contentHash: string
  verify?: ScriptVerifyInput
} {
  return {
    previewId: input.previewId,
    expiresAt: input.expiresAt,
    connectionId: input.connection.id,
    connectionName: input.connection.name,
    env: input.connection.env,
    scriptName: input.definition.name,
    interpreter: input.definition.interpreter,
    content: input.definition.content,
    args: [...input.definition.args],
    workdir: input.definition.workdir,
    timeoutMs: input.definition.timeoutMs,
    contentHash: input.contentHash,
    ...(input.verify ? { verify: input.verify } : {})
  }
}

/** 清理过期预览，避免内存里长期保留脚本内容。 */
function prunePreviews(): void {
  const now = Date.now()
  for (const [id, item] of previews) {
    if (item.expiresAtMs <= now) previews.delete(id)
  }
}

export async function listScriptDefinitions(): Promise<ScriptDefinition[]> {
  return readScripts()
}

export async function saveScriptDefinition(input: ScriptInput): Promise<ScriptDefinition> {
  const normalized = assertScriptInput(input)
  const connection = (await readConnections()).find((item) => item.id === normalized.connectionId)
  if (!connection) throw new Error('连接不存在')
  if (connection.type !== 'ssh') throw new Error('该连接不是 SSH 类型')
  return saveScript(normalized)
}

export async function deleteScriptDefinition(id: string): Promise<void> {
  await removeScript(id)
}

/**
 * 生成一次性预览。此阶段只校验并返回全文，不写远程文件、不执行。
 * 预览 60 秒过期；执行成功后立即失效。
 */
export async function prepareScriptRun(input: ScriptPrepareInput): Promise<PendingPreview['preview']> {
  if (input.origin !== 'ui' && input.origin !== 'agent') throw new Error('执行来源无效')
  const sourceCount = (input.scriptId ? 1 : 0) + (input.definition ? 1 : 0)
  if (sourceCount !== 1) throw new Error('scriptId 与 definition 必须二选一')

  let definition: ScriptInput
  let bound: PendingPreview['bound'] = null

  if (input.scriptId) {
    const saved = await readScript(input.scriptId)
    if (!saved) throw new Error('脚本不存在或已被删除')
    const computed = scriptContentHash(saved)
    if (computed !== saved.contentHash) throw new Error('脚本内容与哈希不一致，请重新保存')
    definition = {
      id: saved.id,
      name: saved.name,
      connectionId: saved.connectionId,
      interpreter: saved.interpreter,
      content: saved.content,
      args: [...saved.args],
      workdir: saved.workdir,
      timeoutMs: saved.timeoutMs
    }
    bound = { id: saved.id, version: saved.version, contentHash: saved.contentHash }
  } else {
    const definitionWithoutId = { ...(input.definition as ScriptInput) }
    delete definitionWithoutId.id
    definition = assertScriptInput(definitionWithoutId)
  }

  const verify = input.verify ? assertScriptVerify(input.verify) : undefined

  // resolveSshTarget 同时校验连接存在、类型为 SSH、且已保存凭据
  const { connection } = await resolveSshTarget(definition.connectionId)
  const contentHash = bound?.contentHash ?? scriptContentHash(definition)
  const previewId = randomUUID()
  const expiresAtMs = Date.now() + SCRIPT_PREVIEW_TTL_MS
  const preview = buildPreview({
    previewId,
    expiresAt: new Date(expiresAtMs).toISOString(),
    connection,
    definition,
    contentHash,
    verify
  })

  prunePreviews()
  previews.set(previewId, {
    preview,
    origin: input.origin,
    definition,
    ...(verify ? { verify } : {}),
    bound,
    connectionName: connection.name,
    env: connection.env,
    expiresAtMs
  })

  return preview
}

/**
 * 复核预览后启动后台执行，立即返回 runId；输出与状态经 script 事件推送。
 * 所有安全校验都在这里再做一次，不信任渲染层传来的确认标志。
 */
export async function executeScriptRun(input: ScriptExecuteInput): Promise<ScriptExecuteResult> {
  const pending = input.previewId ? previews.get(input.previewId) : null
  if (!pending) throw new Error('预览不存在或已执行，请重新确认')
  if (Date.now() > pending.expiresAtMs) {
    previews.delete(input.previewId)
    throw new Error('预览已过期，请重新确认')
  }

  // 一次性使用：无论后续校验是否通过，都不能用同一个 preview 再执行
  previews.delete(input.previewId)

  if (pending.origin === 'agent' && !input.approvalId) {
    throw new Error('Agent 执行缺少审批标识')
  }

  const { connection, target } = await resolveSshTarget(pending.definition.connectionId)
  if (connection.name !== pending.connectionName || connection.env !== pending.env) {
    throw new Error('连接信息已变更，请重新预览')
  }
  if (connection.env === 'prod' && input.confirmedName !== connection.name) {
    throw new Error('生产连接需输入连接名确认')
  }

  if (pending.bound) {
    const saved = await readScript(pending.bound.id)
    if (!saved) throw new Error('脚本不存在或已被删除')
    if (saved.version !== pending.bound.version || saved.contentHash !== pending.bound.contentHash) {
      throw new Error('脚本已变更，请重新预览')
    }
  }

  const runId = randomUUID()
  void runInBackground(runId, pending, target, connection, input.approvalId ?? null)
  return { runId }
}

async function runVerify(
  runId: string,
  target: SshTarget,
  definition: ScriptInput,
  verify: ScriptVerifyInput
): Promise<{ status: ScriptVerifyStatus; output: string }> {
  let output = ''
  let prepared: PreparedSshScript | null = null
  try {
    prepared = await prepareSshScript(target, {
      runId: `${runId}-verify`,
      interpreter: verify.interpreter,
      content: verify.content,
      workdir: definition.workdir
    })
    const handle = startSshScript(prepared.client, {
      command: buildSshScriptCommand({
        interpreter: verify.interpreter,
        scriptPath: prepared.scriptPath,
        cwd: prepared.cwd,
        args: []
      }),
      timeoutMs: verify.timeoutMs,
      onOutput: (_stream, chunk) => {
        output = tail(output, chunk)
        emit({ runId, type: 'output', stream: 'verify', chunk })
      }
    })
    const result = await handle.done
    const passed = result.exitCode === 0 && !result.timedOut && !result.cancelled
    return { status: passed ? 'passed' : 'failed', output }
  } catch (error) {
    return { status: 'failed', output: `${output}${output ? '\n' : ''}${errorMessage(error)}` }
  } finally {
    if (prepared) {
      await prepared.cleanup()
      prepared.client.end()
    }
  }
}

async function runInBackground(
  runId: string,
  pending: PendingPreview,
  target: SshTarget,
  connection: StoredConnection,
  approvalId: string | null
): Promise<void> {
  const startedAt = new Date().toISOString()
  const summary: ScriptRunSummary = {
    id: runId,
    scriptId: pending.definition.id ?? null,
    scriptName: pending.definition.name,
    connectionId: connection.id,
    connectionName: connection.name,
    env: connection.env,
    interpreter: pending.definition.interpreter,
    contentHash: pending.preview.contentHash,
    status: 'running',
    exitCode: null,
    startedAt,
    finishedAt: null,
    durationMs: null,
    outputTruncated: false,
    verifyStatus: 'skipped',
    approvalId,
    origin: pending.origin
  }
  const runtime: RunRuntime = { summary, stdout: '', stderr: '', verifyOutput: '', cleanupWarning: null }
  runs.set(runId, runtime)
  emit({ runId, type: 'update', status: 'running' })

  let prepared: PreparedSshScript | null = null
  try {
    prepared = await prepareSshScript(target, {
      runId,
      interpreter: pending.definition.interpreter,
      content: pending.definition.content,
      workdir: pending.definition.workdir
    })
    const handle = startSshScript(prepared.client, {
      command: buildSshScriptCommand({
        interpreter: pending.definition.interpreter,
        scriptPath: prepared.scriptPath,
        cwd: prepared.cwd,
        args: pending.definition.args
      }),
      timeoutMs: pending.definition.timeoutMs,
      onOutput: (stream, chunk) => {
        if (stream === 'stdout') runtime.stdout = tail(runtime.stdout, chunk)
        else runtime.stderr = tail(runtime.stderr, chunk)
        emit({ runId, type: 'output', stream, chunk })
      }
    })
    activeRuns.set(runId, { cancel: handle.cancel })

    const result = await handle.done
    runtime.summary.exitCode = result.exitCode
    runtime.summary.outputTruncated = result.truncated
    runtime.summary.status = result.cancelled
      ? 'cancelled'
      : result.timedOut
        ? 'timedout'
        : result.exitCode === 0
          ? 'succeeded'
          : 'failed'
    if (result.signal) runtime.stderr = tail(runtime.stderr, `\n[进程收到信号 ${result.signal}]`)

    if (pending.verify && runtime.summary.status === 'succeeded') {
      const verify = await runVerify(runId, target, pending.definition, pending.verify)
      runtime.summary.verifyStatus = verify.status
      runtime.verifyOutput = verify.output
    }
  } catch (error) {
    runtime.summary.status = 'failed'
    runtime.stderr = tail(runtime.stderr, `${runtime.stderr ? '\n' : ''}${errorMessage(error)}`)
  } finally {
    if (prepared) {
      runtime.cleanupWarning = await prepared.cleanup()
      prepared.client.end()
    }
    activeRuns.delete(runId)
    runtime.summary.finishedAt = new Date().toISOString()
    runtime.summary.durationMs = Math.max(
      0,
      new Date(runtime.summary.finishedAt).getTime() - new Date(startedAt).getTime()
    )
    emit({ runId, type: 'update', status: runtime.summary.status, exitCode: runtime.summary.exitCode })
  }
}

export async function cancelScriptRun(runId: string): Promise<void> {
  const active = activeRuns.get(runId)
  if (!active) throw new Error('运行不存在或已结束')
  active.cancel()
}

export function listScriptRunSummaries(input?: ScriptRunQueryInput): ScriptRunSummary[] {
  const limit = Math.min(Math.max(input?.limit ?? 50, 1), 200)
  return [...runs.values()]
    .map((item) => item.summary)
    .filter((item) => !input?.connectionId || item.connectionId === input.connectionId)
    .sort((a, b) => (b.startedAt ?? '').localeCompare(a.startedAt ?? ''))
    .slice(0, limit)
}

export function getScriptRunDetail(runId: string): ScriptRunDetail | null {
  const runtime = runs.get(runId)
  if (!runtime) return null
  return {
    ...runtime.summary,
    stdout: runtime.stdout,
    stderr: runtime.stderr,
    verifyOutput: runtime.verifyOutput,
    cleanupWarning: runtime.cleanupWarning
  }
}
