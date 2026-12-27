import { createHash, randomUUID } from 'node:crypto'
import type {
  Environment,
  ServiceAction,
  ServiceActionResult,
  ServiceActionExecuteInput,
  ServiceActionPrepareInput,
  ServiceActionPreview,
  ServiceBackend,
  ServiceLogsInput,
  ServiceLogsResult,
  ServiceState,
  ServiceStatus,
  ServiceStatusInput
} from '../../shared/api'
import { appendAiAudit } from '../ai/audit'
import type { StoredConnection } from '../models/connection.repository'
import {
  connectSshClient,
  execSshCommand,
  type SshCommandResult
} from '../connectors/ssh.connector'
import { resolveSshTarget } from './ssh.service'
import {
  assertConnectionId,
  assertLogFile,
  assertLogLines,
  assertPort,
  assertProcessPattern,
  assertServiceAction,
  assertServiceUnit,
  buildFileTailCommand,
  buildJournalCommand,
  buildPortListCommand,
  buildProcessListCommand,
  buildServiceActionCommand,
  buildSystemdDetailCommand,
  buildSystemdShowCommand,
  filterProcesses,
  normalizeBackend,
  parseListeningPorts,
  parseProcesses,
  parseSystemdShow,
  truncateOutput
} from './service.model'

export const SERVICE_ACTION_PREVIEW_TTL_MS = 60_000

interface PendingServiceAction {
  preview: ServiceActionPreview
  origin: 'ui' | 'agent'
  unit: string
  action: ServiceAction
  currentState: ServiceState
  fingerprint: string
  expiresAtMs: number
}

const pendingActions = new Map<string, PendingServiceAction>()

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function actionFingerprint(input: {
  connectionId: string
  connectionName: string
  unit: string
  action: ServiceAction
  currentState: ServiceState
}): string {
  return createHash('sha256')
    .update(
      [input.connectionId, input.connectionName, input.unit, input.action, input.currentState].join(
        '\n'
      )
    )
    .digest('hex')
}

function prunePendingActions(): void {
  const now = Date.now()
  for (const [id, pending] of pendingActions) {
    if (now > pending.expiresAtMs) pendingActions.delete(id)
  }
}

/** 独立只读预演完成后即时释放临时服务预览票据，避免耗尽写预览池。 */
export function releaseServiceActionPreview(previewId: string): void {
  pendingActions.delete(previewId)
}

export function pendingServiceActionPreviewCount(): number {
  prunePendingActions()
  return pendingActions.size
}

function outputText(result: SshCommandResult): string {
  return `${result.stdout}${result.stderr}`.trim()
}

async function collectStatus(
  connectionId: string,
  client: Awaited<ReturnType<typeof connectSshClient>>,
  input: ServiceStatusInput,
  backend: ServiceBackend,
  unit: string
): Promise<ServiceStatus> {
  const checkedAt = new Date().toISOString()

  if (backend === 'process') {
    const pattern = input.pattern ? assertProcessPattern(input.pattern) : undefined
    const port = input.port !== undefined ? assertPort(input.port) : undefined
    if (!pattern && !port) throw new Error('进程后端需提供进程匹配串或端口')

    const [ps, portResult] = await Promise.all([
      execSshCommand(client, buildProcessListCommand(), 10_000),
      execSshCommand(client, buildPortListCommand(), 10_000)
    ])
    const listening = parseListeningPorts(portResult.stdout)
    const allProcesses = parseProcesses(ps.stdout)
    const processes = filterProcesses(allProcesses, { pattern, port, ports: listening })
    const pids = new Set(processes.map((item) => item.pid))
    const ports = [
      ...new Set(
        listening
          .filter((item) => (port ? item.port === port : item.pid !== null && pids.has(item.pid)))
          .map((item) => item.port)
      )
    ].sort((a, b) => a - b)
    const active = processes.length > 0 || ports.length > 0

    return {
      connectionId,
      unit,
      backend,
      state: active ? 'active' : 'inactive',
      subState: active ? 'running' : 'stopped',
      loadState: 'process',
      unitFileState: '',
      mainPid: processes[0]?.pid ?? null,
      ports,
      processes,
      detail:
        processes.length > 0
          ? `匹配到 ${processes.length} 个进程`
          : ports.length > 0
            ? `端口 ${ports.join(', ')} 正在监听（当前用户无权查看进程）`
            : '未匹配到进程（可能未启动或当前用户无权查看）',
      checkedAt
    }
  }

  const show = await execSshCommand(client, buildSystemdShowCommand(unit), 10_000)
  const parsed = parseSystemdShow(show.stdout)
  const [detailResult, ps, portResult] = await Promise.all([
    execSshCommand(client, buildSystemdDetailCommand(unit), 10_000),
    execSshCommand(client, buildProcessListCommand(), 10_000),
    execSshCommand(client, buildPortListCommand(), 10_000)
  ])
  const listening = parseListeningPorts(portResult.stdout)
  const processes = filterProcesses(parseProcesses(ps.stdout), {
    mainPid: parsed.mainPid,
    ports: listening
  })
  const ports = [
    ...new Set(
      listening
        .filter((item) => parsed.mainPid !== null && item.pid === parsed.mainPid)
        .map((item) => item.port)
    )
  ].sort((a, b) => a - b)

  return {
    connectionId,
    unit,
    backend,
    state: parsed.state,
    subState: parsed.subState,
    loadState: parsed.loadState,
    unitFileState: parsed.unitFileState,
    mainPid: parsed.mainPid,
    ports,
    processes,
    detail: truncateOutput(outputText(detailResult), 20_000).text,
    checkedAt
  }
}

export async function getServiceStatus(input: ServiceStatusInput, revision?: string): Promise<ServiceStatus> {
  if (!input || typeof input !== 'object') throw new Error('服务状态参数无效')
  const connectionId = assertConnectionId(input.connectionId)
  const unit = assertServiceUnit(input.unit)
  const backend = normalizeBackend(input.backend)
  const { target } = await resolveSshTarget(connectionId, revision)
  const client = await connectSshClient(target)
  try {
    return await collectStatus(connectionId, client, { ...input, unit, backend }, backend, unit)
  } finally {
    client.end()
  }
}

export async function getServiceLogs(input: ServiceLogsInput, revision?: string): Promise<ServiceLogsResult> {
  if (!input || typeof input !== 'object') throw new Error('日志参数无效')
  const connectionId = assertConnectionId(input.connectionId)
  const unit = assertServiceUnit(input.unit)
  const lines = assertLogLines(input.lines)
  const file = assertLogFile(input.file)

  const { target } = await resolveSshTarget(connectionId, revision)
  const client = await connectSshClient(target)
  try {
    const command = file ? buildFileTailCommand(file, lines) : buildJournalCommand(unit, lines)
    const result = await execSshCommand(client, command, 20_000)
    const text = truncateOutput(outputText(result))
    return { text: text.text, truncated: text.truncated, source: file ? 'file' : 'journal' }
  } finally {
    client.end()
  }
}

export async function prepareServiceAction(
  input: ServiceActionPrepareInput,
  options: { origin?: 'ui' | 'agent'; revision?: string } = {}
): Promise<ServiceActionPreview> {
  if (!input || typeof input !== 'object') throw new Error('操作参数无效')
  const connectionId = assertConnectionId(input.connectionId)
  const unit = assertServiceUnit(input.unit)
  const action = assertServiceAction(input.action)
  const origin = options.origin === 'agent' ? 'agent' : 'ui'

  const { connection, target } = await resolveSshTarget(connectionId, options.revision)
  const client = await connectSshClient(target)
  let status: ServiceStatus
  try {
    status = await collectStatus(connectionId, client, { connectionId, unit, backend: 'systemd' }, 'systemd', unit)
  } finally {
    client.end()
  }

  const previewId = randomUUID()
  const expiresAtMs = Date.now() + SERVICE_ACTION_PREVIEW_TTL_MS
  const preview: ServiceActionPreview = {
    previewId,
    expiresAt: new Date(expiresAtMs).toISOString(),
    connectionId: connection.id,
    connectionName: connection.name,
    env: connection.env,
    unit,
    action,
    currentState: status.state
  }

  // An Agent preview of an already satisfied start/stop must not create an executable ticket.
  if (origin === 'agent' && (action === 'start' && status.state === 'active' ||
      action === 'stop' && status.state === 'inactive')) return preview
  prunePendingActions()
  pendingActions.set(previewId, {
    preview,
    origin,
    unit,
    action,
    currentState: status.state,
    fingerprint: actionFingerprint({
      connectionId: connection.id,
      connectionName: connection.name,
      unit,
      action,
      currentState: status.state
    }),
    expiresAtMs
  })
  return preview
}

async function appendActionAudit(
  pending: PendingServiceAction,
  connection: StoredConnection,
  startedAtMs: number,
  error: unknown
): Promise<void> {
  const message = error ? errorMessage(error) : undefined
  await appendAiAudit({
    at: new Date().toISOString(),
    source: pending.origin === 'agent' ? 'agent' : 'user',
    tool: 'ops_service_action',
    connectionId: connection.id,
    status: error ? 'error' : 'ok',
    durationMs: Math.max(0, Date.now() - startedAtMs),
    // 只记录服务与动作元数据，不写命令输出与凭据
    args: JSON.stringify({
      connectionName: connection.name,
      env: connection.env,
      unit: pending.unit,
      action: pending.action
    }),
    ...(message ? { error: message } : {}),
    approval: pending.origin === 'agent' ? 'allowed' : 'not_required',
    confirmedBy: '用户'
  })
}

/** 校验预览、连接、生产确认与当前状态后执行 systemctl 动作，并回读状态。 */
export async function executeServiceAction(
  input: ServiceActionExecuteInput,
  guard?: { expectedRevision?: string; beforeSubmit: () => void }
): Promise<ServiceActionResult> {
  if (!input || typeof input !== 'object' || typeof input.previewId !== 'string') {
    throw new Error('执行参数无效')
  }
  const pending = pendingActions.get(input.previewId)
  if (!pending) throw new Error('预览不存在或已执行，请重新确认')
  if (Date.now() > pending.expiresAtMs) {
    pendingActions.delete(input.previewId)
    throw new Error('预览已过期，请重新确认')
  }
  pendingActions.delete(input.previewId)

  if (pending.origin === 'agent' && !input.approvalId) {
    throw new Error('Agent 执行缺少审批标识')
  }

  const { connection, target } = await resolveSshTarget(pending.preview.connectionId)
  if (guard?.expectedRevision && guard.expectedRevision !== connection.updatedAt) {
    throw new Error('手册目标已变更')
  }
  if (connection.name !== pending.preview.connectionName || connection.env !== pending.preview.env) {
    throw new Error('连接信息已变更，请重新预览')
  }
  const env: Environment = connection.env
  if (env === 'prod' && input.confirmedName !== connection.name) {
    throw new Error('生产连接需输入连接名确认')
  }

  const client = await connectSshClient(target)
  const startedAtMs = Date.now()
  const expected: ServiceState = pending.action === 'stop' ? 'inactive' : 'active'
  let status: ServiceStatus | undefined
  try {
    const current = await collectStatus(
      connection.id,
      client,
      { connectionId: connection.id, unit: pending.unit, backend: 'systemd' },
      'systemd',
      pending.unit
    )
    if (current.state !== pending.currentState) {
      throw new Error('服务状态已变化，请重新预览')
    }
    const fingerprint = actionFingerprint({
      connectionId: connection.id,
      connectionName: connection.name,
      unit: pending.unit,
      action: pending.action,
      currentState: current.state
    })
    if (fingerprint !== pending.fingerprint) throw new Error('服务信息已变化，请重新预览')

    guard?.beforeSubmit()
    const result = await execSshCommand(
      client,
      buildServiceActionCommand(pending.action, pending.unit),
      30_000
    )
    if (result.exitCode === null) throw new Error('未收到退出状态，请核对服务实际状态')
    if (result.exitCode !== 0) {
      throw new Error(pending.origin === 'agent' ? '服务操作执行失败，请核对服务日志' : outputText(result) || '服务操作执行失败')
    }

    await new Promise((resolve) => setTimeout(resolve, 800))
    status = await collectStatus(
      connection.id,
      client,
      { connectionId: connection.id, unit: pending.unit, backend: 'systemd' },
      'systemd',
      pending.unit
    )
    if (status.state !== expected) {
      const verificationError = new Error(`操作已执行，但服务状态为 ${status.state}`)
      await appendActionAudit(pending, connection, startedAtMs, verificationError)
      return { ok: false, message: verificationError.message, status }
    }
    await appendActionAudit(pending, connection, startedAtMs, null)
  } catch (error) {
    await appendActionAudit(pending, connection, startedAtMs, error)
    throw error
  } finally {
    client.end()
  }

  const labels: Record<ServiceAction, string> = {
    start: '服务已启动',
    stop: '服务已停止',
    restart: '服务已重启',
    reload: '服务已重载'
  }
  return { ok: true, message: labels[pending.action], status }
}
