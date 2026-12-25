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
import { appendAiAudit } from '../ai/audit'
import { readConnections, type StoredConnection } from '../models/connection.repository'
import {
  readScript,
  readScripts,
  removeScript,
  saveScript,
  scriptContentHash
} from '../models/script.repository'
import { appendScriptRun, readScriptRun, readScriptRuns } from '../models/script-run.repository'
import { archiveAgentCommand } from '../models/ssh-command-audit'
import { sshEvidence, assertAgentScript } from './ssh-evidence'
import { resolveSshTarget } from './ssh.service'
import {
  assertScriptInput,
  assertScriptVerify,
  SCRIPT_PREVIEW_TTL_MS
} from './script.validation'

interface PendingPreview {
  genericAgent: boolean
  revision: string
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
const runTasks = new Map<string, Promise<void>>()
/** 上传脚本阶段还没有可取消的通道；先记录意图，通道建立后立即取消。 */
const pendingCancels = new Set<string>()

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

function statusLabel(status: ScriptRunSummary['status']): string {
  if (status === 'timedout') return '执行超时'
  if (status === 'cancelled') return '已取消'
  if (status === 'failed') return '执行失败'
  return '执行成功'
}

function buildAuditEntry(
  detail: ScriptRunDetail,
  definition: ScriptInput,
  origin: 'ui' | 'agent',
  genericAgent: boolean
): Parameters<typeof appendAiAudit>[0] {
  const ok = detail.status === 'succeeded' && (genericAgent ? detail.verifyStatus === 'passed' : detail.verifyStatus !== 'failed')
  const error = ok
    ? undefined
    : detail.status !== 'succeeded'
      ? `${statusLabel(detail.status)}${detail.exitCode !== null ? `（退出码 ${detail.exitCode}）` : ''}`
      : '验证脚本未通过或未提供'

  return {
    at: detail.finishedAt ?? new Date().toISOString(),
    source: origin === 'agent' ? 'agent' : 'user',
    tool: 'ops_ssh_run_script',
    connectionId: detail.connectionId,
    status: ok ? 'ok' : 'error',
    durationMs: detail.durationMs ?? 0,
    // 只记元数据，不写脚本内容与参数值，避免凭据进入审计
    args: JSON.stringify({
      runId: detail.id,
      approvalId: detail.approvalId,
      scriptId: definition.id ?? null,
      scriptName: definition.name,
      connectionName: detail.connectionName,
      env: detail.env,
      contentHash: detail.contentHash,
      interpreter: definition.interpreter,
      argc: definition.args.length,
      workdir: definition.workdir,
      timeoutMs: definition.timeoutMs,
      exitCode: detail.exitCode,
      verifyStatus: detail.verifyStatus
    }),
    ...(error ? { error } : {}),
    approval: origin === 'agent' ? 'allowed' : 'not_required',
    confirmedBy: '用户'
  }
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

/** 独立只读预演完成后即时释放临时预览票据，避免耗尽写预览池。 */
export function releaseScriptPreview(previewId: string): void {
  previews.delete(previewId)
}

export function pendingScriptPreviewCount(): number {
  prunePreviews()
  return previews.size
}

/**
 * 生成一次性预览。此阶段只校验并返回全文，不写远程文件、不执行。
 * 预览 60 秒过期；执行成功后立即失效。
 */
export async function prepareScriptRun(input: ScriptPrepareInput, scope?: { connectionId: string; revision: string; storageCleanup?: boolean }): Promise<PendingPreview['preview']> {
  if (!input || typeof input !== 'object') throw new Error('执行参数无效')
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

  if (scope && scope.connectionId !== definition.connectionId) throw Error('该脚本不属于指定连接')
  const genericAgent = input.origin === 'agent' && !scope?.storageCleanup
  if (genericAgent)
    assertAgentScript([definition.name, definition.content, definition.workdir, ...definition.args, verify?.content ?? ''])
  // resolveSshTarget 同时校验连接存在、类型为 SSH、且已保存凭据
  const { connection } = await resolveSshTarget(definition.connectionId, scope?.revision)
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
    revision: connection.updatedAt, genericAgent,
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
export async function executeScriptRun(input: ScriptExecuteInput, beforeSubmit?: () => void): Promise<ScriptExecuteResult> {
  if (!input || typeof input !== 'object' || typeof input.previewId !== 'string') {
    throw new Error('执行参数无效')
  }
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

  const { connection, target } = await resolveSshTarget(pending.definition.connectionId, pending.revision)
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

  beforeSubmit?.()
  const runId = randomUUID()
  if (pending.genericAgent) {
    await archiveAgentCommand(runId, input.approvalId!, pending.preview).catch(() => {
      throw Error('无法安全归档经审批的脚本，请检查系统加密和本地存储，已取消执行')
    })
    beforeSubmit?.()
    if (pending.expiresAtMs <= Date.now()) throw Error('预览已过期，请重新确认')
  }
  // 先占位，保证脚本上传期间调用取消不会误判为「运行不存在」
  activeRuns.set(runId, { cancel: () => pendingCancels.add(runId) })
  const task = runInBackground(runId, pending, target, connection, input.approvalId ?? null, beforeSubmit).catch(
    (error) => {
      console.error('脚本后台执行异常', errorMessage(error))
    }
  )
  runTasks.set(runId, task)
  void task.finally(() => runTasks.delete(runId))
  return { runId }
}

/** Agent 工具等待运行结束；后台任务已捕获异常，不会向调用方抛出。 */
export async function waitForScriptRun(runId: string): Promise<void> {
  await runTasks.get(runId)
}

async function runVerify(
  runId: string,
  target: SshTarget,
  definition: ScriptInput,
  verify: ScriptVerifyInput,
  agent: boolean,
  beforeSubmit?: () => void
): Promise<{ status: ScriptVerifyStatus; output: string }> {
  let output = ''
  let prepared: PreparedSshScript | null = null
  try {
    prepared = await prepareSshScript(target, {
      runId: `${runId}-verify`,
      requireUnprivileged: agent,
      interpreter: verify.interpreter,
      content: verify.content,
      workdir: definition.workdir
    })
    if (pendingCancels.has(runId)) throw Error('已取消')
    beforeSubmit?.()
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
        if (!agent) emit({ runId, type: 'output', stream: 'verify', chunk })
      }
    })
    activeRuns.set(runId, { cancel: () => { pendingCancels.add(runId); handle.cancel() } })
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
  approvalId: string | null,
  beforeSubmit?: () => void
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
      requireUnprivileged: pending.genericAgent,
      content: pending.definition.content,
      workdir: pending.definition.workdir
    })
    if (pendingCancels.has(runId)) throw Error('已取消')
    beforeSubmit?.()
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
        if (pending.origin !== 'agent') emit({ runId, type: 'output', stream, chunk })
      }
    })
    activeRuns.set(runId, { cancel: handle.cancel })
    if (pendingCancels.delete(runId)) handle.cancel()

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
      activeRuns.set(runId, { cancel: () => pendingCancels.add(runId) })
      const verify = await runVerify(runId, target, pending.definition, pending.verify, pending.origin === 'agent', beforeSubmit)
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
    if (pendingCancels.delete(runId)) runtime.summary.status = 'cancelled'
    if (pending.genericAgent) {
      runtime.stdout = sshEvidence(runtime.stdout).text
      runtime.stderr = sshEvidence(runtime.stderr).text
      runtime.verifyOutput = sshEvidence(runtime.verifyOutput).text
      if (runtime.cleanupWarning) runtime.cleanupWarning = '清理未确认'
    }
    activeRuns.delete(runId)
    runtime.summary.finishedAt = new Date().toISOString()
    runtime.summary.durationMs = Math.max(
      0,
      new Date(runtime.summary.finishedAt).getTime() - new Date(startedAt).getTime()
    )

    const detail: ScriptRunDetail = {
      ...runtime.summary,
      stdout: runtime.stdout,
      stderr: runtime.stderr,
      verifyOutput: runtime.verifyOutput,
      cleanupWarning: runtime.cleanupWarning
    }
    try {
      await appendScriptRun(detail)
    } catch (error) {
      console.error('脚本运行历史写入失败', errorMessage(error))
    }
    await appendAiAudit(buildAuditEntry(detail, pending.definition, pending.origin, pending.genericAgent))
    emit({ runId, type: 'update', status: runtime.summary.status, exitCode: runtime.summary.exitCode })
  }
}

export async function cancelScriptRun(runId: string): Promise<void> {
  const active = activeRuns.get(runId)
  if (!active) throw new Error('运行不存在或已结束')
  active.cancel()
}

export function listScriptRunSummaries(input?: ScriptRunQueryInput): ScriptRunSummary[] {
  const requested =
    typeof input?.limit === 'number' && Number.isFinite(input.limit) ? Math.trunc(input.limit) : 50
  const limit = Math.min(Math.max(requested, 1), 200)
  const connectionId = typeof input?.connectionId === 'string' ? input.connectionId : ''
  return [...runs.values()]
    .map((item) => item.summary)
    .filter((item) => !connectionId || item.connectionId === connectionId)
    .sort((a, b) => (b.startedAt ?? '').localeCompare(a.startedAt ?? ''))
    .slice(0, limit)
}

export function getScriptRunDetail(runId: string): ScriptRunDetail | null {
  const runtime = runs.get(runId)
  if (!runtime) return null
  return {
    ...runtime.summary,
    stdout: runtime.summary.origin === 'agent' && !runtime.summary.finishedAt ? '' : runtime.stdout,
    stderr: runtime.summary.origin === 'agent' && !runtime.summary.finishedAt ? '' : runtime.stderr,
    verifyOutput: runtime.summary.origin === 'agent' && !runtime.summary.finishedAt ? '' : runtime.verifyOutput,
    cleanupWarning: runtime.cleanupWarning
  }
}

/** 历史列表：优先当前进程内存，再合并持久化记录。 */
export async function listScriptRuns(input?: ScriptRunQueryInput): Promise<ScriptRunSummary[]> {
  const requested =
    typeof input?.limit === 'number' && Number.isFinite(input.limit) ? Math.trunc(input.limit) : 50
  const limit = Math.min(Math.max(requested, 1), 200)
  const connectionId = typeof input?.connectionId === 'string' ? input.connectionId : ''
  const persisted = await readScriptRuns(limit).catch(() => [] as ScriptRunSummary[])
  const memory = listScriptRunSummaries({ ...input, limit })
  const merged = new Map<string, ScriptRunSummary>()
  for (const item of [...persisted, ...memory]) merged.set(item.id, item)

  return [...merged.values()]
    .filter((item) => !connectionId || item.connectionId === connectionId)
    .sort((a, b) => (b.startedAt ?? '').localeCompare(a.startedAt ?? ''))
    .slice(0, limit)
}

/** 运行详情：内存中的活动/最近运行优先，否则读持久化记录。 */
export async function getScriptRun(runId: string): Promise<ScriptRunDetail | null> {
  return getScriptRunDetail(runId) ?? (await readScriptRun(runId))
}
