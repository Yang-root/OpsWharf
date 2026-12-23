import { observeProgress } from './task-progress'
import type { ProgressListener } from '../../shared/task-progress'
import { randomUUID } from 'node:crypto'
import type {
  RunbookDefinition,
  RunbookInput,
  RunbookRunDetail,
  RunbookRunInput,
  RunbookRunSummary,
  RunbookStep,
  RunbookStepResult
} from '../../shared/api'
import { appendAiAudit } from '../ai/audit'
import { readConnections } from '../models/connection.repository'
import {
  appendRunbookRun,
  appendRunbookVersion,
  getRunbookRunDetail,
  listRunbookRunSummaries,
  readCustomRunbooks,
  recoverRunbooks,
  removeRunbookVersions
} from '../models/runbook.repository'
import { getDockerOverview } from './docker.service'
import {
  BUILTIN_RUNBOOKS,
  RUNBOOK_TOOL_SPECS,
  resolveStepParams,
  resolveStepValues,
  validateResolvedStepParams,
  validateRunbookInput
} from './runbook.model'
import { executeServiceAction, getServiceLogs, getServiceStatus, prepareServiceAction } from './service.service'
import { readConnectionMetrics } from './ssh.service'

export interface RunbookRunOptions {
  origin?: 'ui' | 'agent'
  approvedWrite?: boolean
  confirmedName?: string
  runId?: string
  revision?: string
  signal?: AbortSignal
  onSubmit?: () => void
}

function latestById(items: RunbookDefinition[]): RunbookDefinition[] {
  const map = new Map<string, RunbookDefinition>()
  for (const item of items) {
    const current = map.get(item.id)
    if (!current || item.version > current.version) map.set(item.id, item)
  }
  return [...map.values()]
}

export async function listRunbooks(): Promise<RunbookDefinition[]> {
  const custom = latestById(await readCustomRunbooks())
  return [...BUILTIN_RUNBOOKS, ...custom].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
}

export async function getRunbook(id: string, version?: number): Promise<RunbookDefinition> {
  if (typeof id !== 'string' || !id.trim()) throw new Error('手册 ID 不能为空')
  const builtin = BUILTIN_RUNBOOKS.find((item) => item.id === id)
  if (builtin) {
    if (version !== undefined && version !== builtin.version) throw new Error('手册版本不存在')
    return builtin
  }
  const items = (await readCustomRunbooks()).filter((item) => item.id === id)
  if (items.length === 0) throw new Error('手册不存在')
  if (version !== undefined) {
    const matched = items.find((item) => item.version === version)
    if (!matched) throw new Error('手册版本不存在')
    return matched
  }
  return items.sort((a, b) => b.version - a.version)[0]
}

let editing: Promise<unknown> = Promise.resolve()
function serializeEdit<T>(operation: () => Promise<T>): Promise<T> {
  const next = editing.then(operation, operation)
  editing = next.then(() => undefined, () => undefined)
  return next
}

export function saveRunbook(input: RunbookInput): Promise<RunbookDefinition> {
  return serializeEdit(() => saveVersion(input))
}

async function saveVersion(input: RunbookInput): Promise<RunbookDefinition> {
  const valid = validateRunbookInput(input)
  if (valid.id && BUILTIN_RUNBOOKS.some((item) => item.id === valid.id)) {
    throw new Error('内置手册不可修改，请另存为自定义手册')
  }
  const id = valid.id ?? randomUUID()
  const existing = (await readCustomRunbooks()).filter((item) => item.id === id)
  if (valid.id && !existing.length) throw new Error('手册已删除，请重新加载')
  const version = existing.reduce((max, item) => Math.max(max, item.version), 0) + 1
  const now = new Date().toISOString()
  const definition: RunbookDefinition = {
    id,
    name: valid.name,
    version,
    description: valid.description,
    parameters: valid.parameters,
    steps: valid.steps,
    ...(valid.verification ? { verification: valid.verification } : {}),
    ...(valid.recovery ? { recovery: valid.recovery } : {}),
    builtin: false,
    createdAt: existing[0]?.createdAt ?? now,
    updatedAt: now
  }
  return appendRunbookVersion(definition)
}

export async function removeRunbook(id: string): Promise<void> {
  if (BUILTIN_RUNBOOKS.some((item) => item.id === id)) throw new Error('内置手册不可删除')
  await serializeEdit(() => removeRunbookVersions(id))
}

async function stepSummary(
  step: RunbookStep,
  params: Record<string, unknown>,
  connectionId: string,
  options: RunbookRunOptions
): Promise<string> {
  switch (step.tool) {
    case 'service.status': {
      const status = await getServiceStatus({
        connectionId,
        unit: String(params.unit),
        backend: params.backend === 'process' ? 'process' : 'systemd',
        ...(params.pattern !== undefined ? { pattern: String(params.pattern) } : {}),
        ...(params.port !== undefined ? { port: Number(params.port) } : {})
      },options.revision)
      return `${status.state}/${status.subState || '-'}，PID ${status.mainPid ?? '—'}，端口 ${
        status.ports.length > 0 ? status.ports.join(',') : '—'
      }`
    }
    case 'service.logs': {
      const logs = await getServiceLogs({
        connectionId,
        unit: String(params.unit),
        ...(params.lines !== undefined ? { lines: Number(params.lines) } : {}),
        ...(params.file !== undefined ? { file: String(params.file) } : {})
      },options.revision)
      return `${logs.source}，${logs.text.split(/\r?\n/).length} 行${logs.truncated ? '（截断）' : ''}`
    }
    case 'service.action': {
      const preview = await prepareServiceAction(
        {
          connectionId,
          unit: String(params.unit),
          action: params.action as 'start' | 'stop' | 'restart' | 'reload'
        },
        { origin: options.origin === 'agent' ? 'agent' : 'ui' }
      )
      options.signal?.throwIfAborted()
      const result = await executeServiceAction({
        previewId: preview.previewId,
        ...(options.origin === 'agent' ? { approvalId: options.runId } : {}),
        ...(options.confirmedName ? { confirmedName: options.confirmedName } : {})
      }, {
        expectedRevision: options.revision,
        beforeSubmit: () => {
          options.signal?.throwIfAborted()
          options.onSubmit?.()
        }
      })
      if (!result.ok) throw new VerificationFailure('操作已返回，服务状态未通过验证')
      return `${result.message}（${result.status?.state ?? 'unknown'}）`
    }
    case 'ssh.metrics': {
      const metrics = await readConnectionMetrics(connectionId,options.revision)
      return JSON.stringify(metrics).slice(0, 600)
    }
    case 'docker.ps': {
      const overview = await getDockerOverview({ connectionId },options.revision)
      const running = overview.containers.filter((item) => item.state === 'running').length
      return `${overview.containers.length} 个容器，${running} 个运行中`
    }
    default:
      throw new Error(`未注册的工具：${String(step.tool)}`)
  }
}

class VerificationFailure extends Error {}

function timeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label}超时，执行结果未知，请核对目标状态后再操作`)), ms)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      }
    )
  })
}

async function executeStep(
  step: RunbookStep,
  values: Record<string, unknown>,
  connectionId: string,
  options: RunbookRunOptions
): Promise<RunbookStepResult> {
  const started = Date.now()
  const abort = new AbortController()
  let submitted = false
  try {
    if (RUNBOOK_TOOL_SPECS[step.tool].kind === 'write' && !options.approvedWrite) {
      throw new Error('手册包含写步骤，需要先审批')
    }
    const params = validateResolvedStepParams(step.tool, resolveStepParams(step, values))
    const summary = await timeout(
      stepSummary(step, params, connectionId, {
        ...options, signal: abort.signal, onSubmit: () => { submitted = true }
      }),
      step.timeoutMs ?? 60_000,
      step.title
    )
    return {
      stepId: step.id,
      title: step.title,
      tool: step.tool,
      status: 'succeeded',
      summary,
      durationMs: Date.now() - started
    }
  } catch (error) {
    abort.abort()
    return {
      stepId: step.id,
      title: step.title,
      tool: step.tool,
      status: 'failed',
      ...(submitted && !(error instanceof VerificationFailure) ? { uncertain: true } : {}),
      error: error instanceof VerificationFailure ? error.message
        : submitted ? '未取得可靠回执，请人工核对服务状态，勿重复执行'
        : '步骤未完成，请检查目标、权限及超时设置',
      durationMs: Date.now() - started
    }
  }
}

export async function runRunbook(
  input: RunbookRunInput,
  options: RunbookRunOptions = {},
  onProgress?: ProgressListener
): Promise<RunbookRunSummary> {
  if (!input || typeof input !== 'object') throw new Error('执行参数无效')
  const learned = String(input.runbookId ?? '').startsWith('learning:')
  if (learned && (options.origin!=='agent' || !options.approvedWrite || !input.expectedUpdatedAt || !input.version)) {
    throw Error('经验手册仅允许按任务范围和审批版本执行')
  }
  const definition = learned
    ? await (await import('./learning.service')).learnedRunbook(input.runbookId,new Set([input.connectionId]),input.version)
    : await getRunbook(String(input.runbookId ?? ''))
  if (input.version !== undefined && input.version !== definition.version) {
    throw new Error('手册版本已变化，请重新加载并确认')
  }
  const connectionId = String(input.connectionId ?? '').trim()
  if (!connectionId) throw new Error('连接 ID 不能为空')
  const connection = (await readConnections()).find((item) => item.id === connectionId)
  if (!connection) throw new Error('连接不存在')
  if (connection.type !== 'ssh') throw new Error('处理手册仅支持 SSH 连接')

  const values = resolveStepValues(input.values ?? {}, definition.parameters)
  const effectiveOptions: RunbookRunOptions = {
    ...options,
    approvedWrite: options.approvedWrite === true || input.approvedWrite === true,
    ...(input.confirmedName ? { confirmedName: input.confirmedName } : {})
  }
  const hasWrite = [...definition.steps, ...(definition.verification ?? [])].some(
    (step) => RUNBOOK_TOOL_SPECS[step.tool].kind === 'write'
  )
  if (hasWrite && !effectiveOptions.approvedWrite) throw new Error('手册包含写步骤，需要审批')

  if (hasWrite && input.version !== definition.version) throw new Error('写步骤必须确认手册版本')
  for (const step of [...definition.steps, ...(definition.verification ?? [])]) {
    validateResolvedStepParams(step.tool, resolveStepParams(step, values))
  }
  if (input.expectedUpdatedAt !== undefined && input.expectedUpdatedAt !== connection.updatedAt) {
    throw new Error('目标已变更，请重新选择并确认')
  }
  const plan = [
    ...definition.steps.map(step => ({ step, phase: 'execute' as const })),
    ...(definition.verification ?? []).map(step => ({ step, phase: 'verify' as const }))
  ]
  const run: RunbookRunDetail = {
    plannedSteps: plan.length,
    id: randomUUID(), runbookId: definition.id, runbookName: definition.name,
    runbookVersion: definition.version, connectionId, connectionName: connection.name,
    targetRevision: connection.updatedAt,
    approvalSource: hasWrite ? effectiveOptions.origin ?? 'ui' : 'none',
    status: 'running', steps: [], values: {}, startedAt: new Date().toISOString()
  }
  await appendRunbookRun(run)
  const notify = observeProgress(onProgress, plan.length)
  notify(run.steps)
  let failed = false
  try {
    for (const { step, phase } of plan) {
      const entry: RunbookStepResult = {
        stepId: step.id, title: step.title, tool: step.tool, phase, status: 'running'
      }
      run.steps.push(entry)
      if (failed) {
        entry.status = 'skipped'
        entry.error = '前序步骤未完成'
        continue
      }
      if (step.tool === 'service.action') {
        const params = resolveStepParams(step, values)
        entry.action = String(params.action) + ' ' + String(params.unit)
      }
      await appendRunbookRun(run)
      if (learned) {
        try {
          await (await import('./learning.service')).learnedRunbook(input.runbookId,new Set([connectionId]),input.version)
          options.signal?.throwIfAborted()
        } catch {
          entry.status='failed'
          entry.error='任务已取消或经验手册已失效，未执行'
          failed=true
          await appendRunbookRun(run)
          continue
        }
      }
      const current = (await readConnections()).find(item => item.id === connectionId)
      if (!current || current.updatedAt !== connection.updatedAt) {
        entry.status = 'failed'
        entry.error = '连接已变更，未执行'
      } else {
        const result = await executeStep(step, values, connectionId, {
          ...effectiveOptions, runId: run.id, revision: connection.updatedAt
        })
        Object.assign(entry, result)
      }
      failed = entry.status !== 'succeeded'
      await appendRunbookRun(run)
      notify(run.steps)
    }
    run.status = run.steps.some(s => s.uncertain) ? 'needs-review' : failed ? 'failed' : 'succeeded'
    run.finishedAt = new Date().toISOString()
    await appendRunbookRun(run)
    if (run.steps.some(step => step.status === 'skipped')) notify(run.steps)
  } catch (err) {
    // 只根据最后一次成功落盘的步骤恢复，绝不重提动作。
    try {
      await recoverRunbooks(run.id)
    } catch {
      throw new Error('手册记录保存失败，请检查存储并重启工作台核对，切勿重复执行')
    }
    throw err
  }
  await appendAiAudit({
    at: run.finishedAt ?? new Date().toISOString(),
    source: effectiveOptions.origin === 'agent' ? 'agent' : 'user',
    tool: 'ops_runbook_run',
    connectionId,
    status: failed ? 'error' : 'ok',
    durationMs:
      new Date(run.finishedAt ?? Date.now()).getTime() - new Date(run.startedAt).getTime(),
    args: JSON.stringify({
      connectionName: connection.name,
      env: connection.env,
      runId: run.id,
      runbookId: definition.id,
      runbookVersion: definition.version,
      stepCount: run.steps.length,
      valueKeys: Object.keys(values)
    }),
    ...(failed ? { error: '手册执行失败' } : {}),
    approval: hasWrite ? 'allowed' : 'not_required',
    confirmedBy: '用户'
  })
  const { values: _values, ...summary } = run
  return summary
}

export async function listRunbookRuns(limit?: number): Promise<RunbookRunSummary[]> {
  return listRunbookRunSummaries(limit)
}

export async function getRunbookRun(runId: string): Promise<RunbookRunDetail> {
  if (typeof runId !== 'string' || !runId.trim()) throw new Error('执行 ID 不能为空')
  return getRunbookRunDetail(runId)
}
