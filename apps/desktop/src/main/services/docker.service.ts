import { createHash, randomUUID } from 'node:crypto'
import type {
  DockerActionExecuteInput,
  DockerActionExecuteResult,
  DockerActionPrepareInput,
  DockerActionPreview,
  DockerContainerAction,
  DockerContainerInfo,
  DockerLogsInput,
  DockerLogsResult,
  DockerOverview,
  DockerOverviewInput,
  Environment
} from '../../shared/api'
import { appendAiAudit } from '../ai/audit'
import type { StoredConnection } from '../models/connection.repository'
import {
  assertContainerId,
  isDockerContainerAction,
  listDockerContainers,
  readDockerContainerLogs,
  readDockerOverview,
  runDockerContainerAction
} from '../connectors/docker.connector'
import { connectSshClient } from '../connectors/ssh.connector'
import { resolveSshTarget } from './ssh.service'

/** 与 044 脚本预览保持一致的一次性有效期。 */
export const DOCKER_ACTION_PREVIEW_TTL_MS = 60_000

const ACTION_LABELS: Record<DockerContainerAction, string> = {
  start: '容器已启动',
  stop: '容器已停止',
  restart: '容器已重启'
}

interface PendingAction {
  preview: DockerActionPreview
  origin: 'ui' | 'agent'
  containerId: string
  containerName: string
  state: DockerContainerInfo['state']
  action: DockerContainerAction
  connectionName: string
  env: Environment
  fingerprint: string
  expiresAtMs: number
}

const pendingActions = new Map<string, PendingAction>()

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function assertConnectionId(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error('连接 ID 不能为空')
  return value.trim()
}

/** 指纹绑定连接与容器身份；执行前用当前对象重算并比对。 */
function actionFingerprint(input: {
  connectionId: string
  connectionName: string
  containerId: string
  containerName: string
  action: DockerContainerAction
}): string {
  return createHash('sha256')
    .update(
      [
        input.connectionId,
        input.connectionName,
        input.containerId,
        input.containerName,
        input.action
      ].join('\n')
    )
    .digest('hex')
}

function prunePendingActions(): void {
  const now = Date.now()
  for (const [id, item] of pendingActions) {
    if (item.expiresAtMs <= now) pendingActions.delete(id)
  }
}

/** 读取未过期容器动作预览中记录的容器当前态，不消费、不续期。 */
export function peekDockerActionState(previewId: string): DockerContainerInfo['state'] | null {
  const item = pendingActions.get(previewId)
  if (!item || item.expiresAtMs <= Date.now()) return null
  return item.state
}

/** 独立只读预演完成后即时释放临时容器预览票据，避免耗尽写预览池。 */
export function releaseDockerActionPreview(previewId: string): void {
  pendingActions.delete(previewId)
}

export function pendingDockerActionPreviewCount(): number {
  prunePendingActions()
  return pendingActions.size
}

/** 短 ID 只在能唯一命中时使用，避免误操作其他容器。 */
function matchContainer(
  containers: DockerContainerInfo[],
  containerId: string
): DockerContainerInfo {
  const exact = containers.find((item) => item.id === containerId)
  if (exact) return exact

  const prefixed = containers.filter((item) => item.id.startsWith(containerId))
  if (prefixed.length === 1) return prefixed[0]
  if (prefixed.length > 1) throw new Error('容器 ID 前缀不唯一，请使用完整 ID')
  throw new Error('容器不存在或已被删除，请刷新列表后重试')
}

async function appendActionAudit(
  pending: PendingAction,
  connection: StoredConnection,
  startedAtMs: number,
  error: unknown
): Promise<void> {
  const message = error ? errorMessage(error) : undefined
  await appendAiAudit({
    at: new Date().toISOString(),
    source: pending.origin === 'agent' ? 'agent' : 'user',
    tool: 'ops_docker_action',
    connectionId: connection.id,
    status: error ? 'error' : 'ok',
    durationMs: Math.max(0, Date.now() - startedAtMs),
    // 只记对象与动作元数据，不写容器日志与凭据
    args: JSON.stringify({
      connectionName: connection.name,
      env: connection.env,
      containerId: pending.containerId.slice(0, 12),
      containerName: pending.containerName,
      action: pending.action
    }),
    ...(message ? { error: message } : {}),
    approval: pending.origin === 'agent' ? 'allowed' : 'not_required',
    confirmedBy: '用户'
  })
}

export async function getDockerOverview(input: DockerOverviewInput, expectedRevision?:string): Promise<DockerOverview> {
  const connectionId = assertConnectionId(input?.connectionId)
  const { target } = await resolveSshTarget(connectionId,expectedRevision)
  const client = await connectSshClient(target)
  try {
    return await readDockerOverview(client)
  } finally {
    client.end()
  }
}

export async function getDockerLogs(input: DockerLogsInput, revision?: string): Promise<DockerLogsResult> {
  if (!input || typeof input !== 'object') throw new Error('日志参数无效')
  const connectionId = assertConnectionId(input.connectionId)
  if (typeof input.containerId !== 'string' || !input.containerId.trim()) {
    throw new Error('容器 ID 不能为空')
  }

  const { target } = await resolveSshTarget(connectionId, revision)
  const client = await connectSshClient(target)
  try {
    return await readDockerContainerLogs(client, input.containerId, input.tail)
  } finally {
    client.end()
  }
}

/**
 * 生成 60 秒一次性预览。此阶段只读取容器列表确认对象，不执行任何动作。
 * origin 由调用方决定：界面为 ui，Agent 工具传 agent（执行时必须携带审批标识）。
 */
export async function prepareDockerAction(
  input: DockerActionPrepareInput,
  options: { origin?: 'ui' | 'agent' } = {}
): Promise<DockerActionPreview> {
  if (!input || typeof input !== 'object') throw new Error('操作参数无效')
  const connectionId = assertConnectionId(input.connectionId)
  const containerId = assertContainerId(
    typeof input.containerId === 'string' ? input.containerId : ''
  )
  if (!isDockerContainerAction(input.action)) {
    throw new Error('不支持的容器操作，只允许 start / stop / restart')
  }
  const origin = options.origin === 'agent' ? 'agent' : 'ui'

  // resolveSshTarget 同时校验连接存在、类型为 SSH、且已保存凭据
  const { connection, target } = await resolveSshTarget(connectionId)
  const client = await connectSshClient(target)
  let container: DockerContainerInfo
  try {
    container = matchContainer(await listDockerContainers(client), containerId)
  } finally {
    client.end()
  }

  const previewId = randomUUID()
  const expiresAtMs = Date.now() + DOCKER_ACTION_PREVIEW_TTL_MS
  const fingerprint = actionFingerprint({
    connectionId: connection.id,
    connectionName: connection.name,
    containerId: container.id,
    containerName: container.name,
    action: input.action
  })
  const preview: DockerActionPreview = {
    previewId,
    expiresAt: new Date(expiresAtMs).toISOString(),
    connectionId: connection.id,
    connectionName: connection.name,
    env: connection.env,
    containerId: container.id,
    containerName: container.name,
    action: input.action
  }

  prunePendingActions()
  pendingActions.set(previewId, {
    preview,
    origin,
    containerId: container.id,
    containerName: container.name,
    state: container.state,
    action: input.action,
    connectionName: connection.name,
    env: connection.env,
    fingerprint,
    expiresAtMs
  })

  return preview
}

/**
 * 复核预览、连接、生产确认与对象状态后执行动作。
 * 所有校验都在主进程重做，不信任渲染层或 Agent 传来的确认信息。
 */
export async function executeDockerAction(
  input: DockerActionExecuteInput
): Promise<DockerActionExecuteResult> {
  if (!input || typeof input !== 'object' || typeof input.previewId !== 'string') {
    throw new Error('执行参数无效')
  }
  const pending = input.previewId ? pendingActions.get(input.previewId) : null
  if (!pending) throw new Error('预览不存在或已执行，请重新确认')
  if (Date.now() > pending.expiresAtMs) {
    pendingActions.delete(input.previewId)
    throw new Error('预览已过期，请重新确认')
  }

  // 一次性使用：无论后续校验是否通过，同一个 preview 都不能再次执行
  pendingActions.delete(input.previewId)

  if (pending.origin === 'agent' && !input.approvalId) {
    throw new Error('Agent 执行缺少审批标识')
  }

  const { connection, target } = await resolveSshTarget(pending.preview.connectionId)
  if (connection.name !== pending.connectionName || connection.env !== pending.env) {
    throw new Error('连接信息已变更，请重新预览')
  }
  if (connection.env === 'prod' && input.confirmedName !== connection.name) {
    throw new Error('生产连接需输入连接名确认')
  }

  const client = await connectSshClient(target)
  const startedAtMs = Date.now()
  try {
    const containers = await listDockerContainers(client)
    const current = containers.find((item) => item.id === pending.containerId)
    if (!current) throw new Error('容器已不存在，请刷新列表后重试')
    if (current.name !== pending.containerName) {
      throw new Error('容器名称已变化，请刷新后重新预览')
    }
    if (current.state !== pending.state) {
      throw new Error('容器状态已变化，请刷新后重新预览')
    }

    const currentFingerprint = actionFingerprint({
      connectionId: connection.id,
      connectionName: connection.name,
      containerId: current.id,
      containerName: current.name,
      action: pending.action
    })
    if (currentFingerprint !== pending.fingerprint) {
      throw new Error('容器信息已变化，请重新预览')
    }

    await runDockerContainerAction(client, current.id, pending.action)
  } catch (error) {
    await appendActionAudit(pending, connection, startedAtMs, error)
    throw error
  } finally {
    client.end()
  }

  await appendActionAudit(pending, connection, startedAtMs, null)
  return { ok: true, message: ACTION_LABELS[pending.action] }
}
