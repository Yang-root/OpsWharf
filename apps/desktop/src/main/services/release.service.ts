import { randomUUID } from 'node:crypto'
import type {
  DeployDetail,
  ReleaseApplication,
  ReleaseApplicationInput,
  ReleaseExecuteInput,
  ReleasePreview,
  ReleasePreviewInput,
  ReleaseRecord,
  ReleaseRollbackPreview
} from '../../shared/api'
import { appendAiAudit } from '../ai/audit'
import { readConnections } from '../models/connection.repository'
import { listDeployRecords } from '../models/deploy.repository'
import {
  findLastSuccessfulRelease,
  getReleaseRecord,
  readReleaseApplications,
  readReleaseRecords,
  upsertReleaseRecord,
  writeReleaseApplications
} from '../models/release.repository'
import {
  executeDeploy,
  getDeployComposeVersion,
  getDeployDetail,
  initializeDeployService,
  prepareDeploy,
  waitForDeploy
} from './deploy.service'
import {
  assertImageTag,
  mergeImageTag,
  validateReleaseApplication
} from './release.model'

export const RELEASE_PREVIEW_TTL_MS = 60_000

interface PendingRelease {
  preview: ReleasePreview
  origin: 'ui' | 'agent'
  application: ReleaseApplication
  imageTag: string
  rollbackOf: string | null
  expiresAtMs: number
}

const pendingReleases = new Map<string, PendingRelease>()
const releaseTasks = new Map<string, Promise<void>>()
let recoveryPromise: Promise<void> | null = null

/**
 * 启动恢复：进程退出后 running 发布不会自动续跑，按部署记录改为终态。
 * 先等待部署服务把 interrupted 部署落盘，避免把未知结果长期显示为 running。
 */
export async function initializeReleaseService(): Promise<void> {
  if (!recoveryPromise) {
    recoveryPromise = (async () => {
      await initializeDeployService()
      await reconcileRunningReleases()
    })()
  }
  await recoveryPromise
}

async function reconcileRunningReleases(): Promise<void> {
  const running = (await readReleaseRecords()).filter((item) => item.status === 'running')
  if (running.length === 0) return
  const deploys = await listDeployRecords(200)

  for (const record of running) {
    const deploy = deploys.find((item) => item.id === record.deployId)
    record.finishedAt = new Date().toISOString()
    if (!deploy) {
      record.status = 'failed'
      record.message = '部署记录已丢失，发布状态未知'
    } else if (deploy.status === 'succeeded' && deploy.healthStatus !== 'failed') {
      record.status = 'succeeded'
      record.healthStatus = deploy.healthStatus
      record.message = '发布成功'
    } else {
      record.status = 'failed'
      record.healthStatus = deploy.healthStatus
      record.message =
        deploy.status === 'interrupted'
          ? '部署已中断，发布状态未知'
          : deploy.status === 'cancelled'
            ? '部署已取消'
            : deploy.status === 'failed'
              ? '部署失败'
              : '健康检查失败'
    }
    await upsertReleaseRecord(record)
  }
}

function prunePending(): void {
  const now = Date.now()
  for (const [id, item] of pendingReleases) {
    if (item.expiresAtMs <= now) pendingReleases.delete(id)
  }
}

export async function listReleaseApplications(): Promise<ReleaseApplication[]> {
  return (await readReleaseApplications()).sort(
    (a, b) => a.env.localeCompare(b.env) || a.name.localeCompare(b.name, 'zh-CN')
  )
}

async function getApplication(id: string): Promise<ReleaseApplication> {
  const application = (await readReleaseApplications()).find((item) => item.id === id)
  if (!application) throw new Error('发布应用不存在')
  return application
}

export async function saveReleaseApplication(
  input: ReleaseApplicationInput
): Promise<ReleaseApplication> {
  const valid = validateReleaseApplication(input)
  const connection = (await readConnections()).find((item) => item.id === valid.connectionId)
  if (!connection) throw new Error('连接不存在')
  if (connection.type !== 'ssh') throw new Error('发布应用仅支持 SSH 连接')
  if (connection.env !== valid.env) throw new Error('应用环境必须与连接环境一致')

  const items = await readReleaseApplications()
  const byId = valid.id ? items.find((item) => item.id === valid.id) : undefined
  if (valid.id && !byId) throw new Error('发布应用不存在')
  const existing =
    byId ??
    items.find(
      (item) =>
        item.env === valid.env &&
        item.name === valid.name &&
        item.connectionId === valid.connectionId
    )
  const conflict = items.find(
    (item) => item.env === valid.env && item.name === valid.name && item.id !== existing?.id
  )
  if (conflict) throw new Error('同一环境下已存在同名应用')

  const now = new Date().toISOString()
  const application: ReleaseApplication = {
    ...valid,
    id: existing?.id ?? randomUUID(),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now
  }
  const next = items.filter((item) => item.id !== application.id)
  next.push(application)
  await writeReleaseApplications(next)
  return application
}

export async function removeReleaseApplication(id: string): Promise<void> {
  const application = await getApplication(id)
  const running = (await readReleaseRecords()).some(
    (item) => item.applicationId === application.id && item.status === 'running'
  )
  if (running) throw new Error('应用有进行中的发布，暂不能删除')
  await writeReleaseApplications(
    (await readReleaseApplications()).filter((item) => item.id !== application.id)
  )
}

function buildPreview(
  application: ReleaseApplication,
  imageTag: string,
  deployPreview: ReleasePreview['deployPreview'],
  expiresAt: string
): ReleasePreview {
  return {
    previewId: randomUUID(),
    expiresAt,
    applicationId: application.id,
    applicationName: application.name,
    connectionId: application.connectionId,
    connectionName: deployPreview.connectionName,
    env: application.env,
    project: application.project,
    imageTag,
    images: deployPreview.images,
    ports: deployPreview.ports,
    envKeys: deployPreview.envKeys,
    warnings: deployPreview.warnings,
    deployPreview
  }
}

async function createDeployPreview(
  application: ReleaseApplication,
  imageTag: string,
  composeContent: string
): Promise<ReleasePreview['deployPreview']> {
  const envVars = mergeImageTag(application.envVars, application.artifactEnvKey, imageTag)
  return prepareDeploy(
    {
      connectionId: application.connectionId,
      project: application.project,
      composeContent,
      env: envVars,
      health: application.health,
      timeoutMs: 300_000
    },
    { origin: 'ui' }
  )
}

export async function prepareRelease(
  input: ReleasePreviewInput,
  options: { origin?: 'ui' | 'agent' } = {}
): Promise<ReleasePreview> {
  if (!input || typeof input !== 'object') throw new Error('发布参数无效')
  const application = await getApplication(
    typeof input.applicationId === 'string' ? input.applicationId : ''
  )
  const imageTag = assertImageTag(input.imageTag)
  const deployPreview = await createDeployPreview(
    application,
    imageTag,
    application.composeContent
  )
  const expiresAtMs = Date.now() + RELEASE_PREVIEW_TTL_MS
  const preview = buildPreview(
    application,
    imageTag,
    deployPreview,
    new Date(expiresAtMs).toISOString()
  )
  prunePending()
  pendingReleases.set(preview.previewId, {
    preview,
    origin: options.origin === 'agent' ? 'agent' : 'ui',
    application,
    imageTag,
    rollbackOf: null,
    expiresAtMs
  })
  return preview
}

export async function prepareRollback(
  applicationId: string,
  options: { origin?: 'ui' | 'agent' } = {}
): Promise<ReleaseRollbackPreview> {
  const application = await getApplication(applicationId)
  const last = await findLastSuccessfulRelease(application.id)
  if (!last) throw new Error('没有可回滚的成功发布')
  const composeContent = await getDeployComposeVersion({
    connectionId: application.connectionId,
    project: application.project,
    version: last.deployVersion
  })
  if (!composeContent) throw new Error('上一成功版本的 Compose 归档不存在')

  const deployPreview = await createDeployPreview(application, last.imageTag, composeContent)
  const expiresAtMs = Date.now() + RELEASE_PREVIEW_TTL_MS
  const preview: ReleaseRollbackPreview = {
    ...buildPreview(application, last.imageTag, deployPreview, new Date(expiresAtMs).toISOString()),
    rollbackOf: last.id,
    targetDeployVersion: last.deployVersion
  }
  prunePending()
  pendingReleases.set(preview.previewId, {
    preview,
    origin: options.origin === 'agent' ? 'agent' : 'ui',
    application,
    imageTag: last.imageTag,
    rollbackOf: last.id,
    expiresAtMs
  })
  return preview
}

async function finalizeRelease(record: ReleaseRecord, origin: 'ui' | 'agent'): Promise<void> {
  let detail: DeployDetail
  try {
    await waitForDeploy(record.deployId)
    detail = await getDeployDetail(record.deployId)
  } catch (error) {
    record.status = 'failed'
    record.message = error instanceof Error ? error.message : String(error)
    record.finishedAt = new Date().toISOString()
    await upsertReleaseRecord(record)
    return
  }

  const succeeded = detail.status === 'succeeded' && detail.healthStatus !== 'failed'
  record.status = succeeded ? 'succeeded' : 'failed'
  record.healthStatus = detail.healthStatus
  record.message = succeeded
    ? '发布成功'
    : detail.status !== 'succeeded'
      ? `部署${detail.status === 'cancelled' ? '已取消' : '失败'}`
      : '健康检查失败'
  record.finishedAt = new Date().toISOString()
  await upsertReleaseRecord(record)
  await appendAiAudit({
    at: record.finishedAt,
    source: origin === 'agent' ? 'agent' : 'user',
    tool: record.rollbackOf ? 'ops_release_rollback' : 'ops_release_deploy',
    connectionId: record.connectionId,
    status: succeeded ? 'ok' : 'error',
    durationMs: Math.max(0, new Date(record.finishedAt).getTime() - new Date(record.startedAt).getTime()),
    args: JSON.stringify({
      application: record.applicationName,
      env: record.env,
      connectionName: record.connectionName,
      project: record.project,
      imageTag: record.imageTag,
      deployId: record.deployId,
      deployVersion: record.deployVersion,
      rollbackOf: record.rollbackOf
    }),
    ...(succeeded ? {} : { error: record.message }),
    approval: origin === 'agent' ? 'allowed' : 'not_required',
    confirmedBy: '用户'
  })
}

async function executePending(
  input: ReleaseExecuteInput,
  expectedKind: 'release' | 'rollback'
): Promise<ReleaseRecord> {
  if (!input || typeof input !== 'object' || typeof input.previewId !== 'string') {
    throw new Error('执行参数无效')
  }
  const pending = pendingReleases.get(input.previewId)
  if (!pending) throw new Error('预览不存在或已执行，请重新确认')
  if (Date.now() > pending.expiresAtMs) {
    pendingReleases.delete(input.previewId)
    throw new Error('预览已过期，请重新确认')
  }
  pendingReleases.delete(input.previewId)
  if (pending.origin === 'agent' && !input.approvalId) {
    throw new Error('Agent 发布缺少审批标识')
  }
  if (expectedKind === 'rollback' && !pending.rollbackOf) {
    throw new Error('回滚预览无效')
  }

  const connection = (await readConnections()).find(
    (item) => item.id === pending.preview.connectionId
  )
  if (!connection) throw new Error('连接不存在')
  if (connection.env === 'prod' && input.confirmedName !== connection.name) {
    throw new Error('生产连接需输入连接名确认')
  }

  const { deployId } = await executeDeploy({
    previewId: pending.preview.deployPreview.previewId,
    ...(input.confirmedName ? { confirmedName: input.confirmedName } : {}),
    ...(input.approvalId ? { approvalId: input.approvalId } : {})
  })

  const record: ReleaseRecord = {
    id: randomUUID(),
    applicationId: pending.application.id,
    applicationName: pending.application.name,
    env: pending.application.env,
    connectionId: pending.application.connectionId,
    connectionName: pending.preview.connectionName,
    project: pending.application.project,
    imageTag: pending.imageTag,
    deployId,
    deployVersion: pending.preview.deployPreview.version,
    status: 'running',
    healthStatus: 'skipped',
    rollbackOf: pending.rollbackOf,
    message: '发布中',
    startedAt: new Date().toISOString(),
    finishedAt: null
  }
  await upsertReleaseRecord(record)

  const task = finalizeRelease(record, pending.origin).catch((error) => {
    console.error('发布收尾失败', error instanceof Error ? error.message : error)
  })
  releaseTasks.set(record.id, task)
  void task.finally(() => releaseTasks.delete(record.id))
  // 返回快照，避免后台收尾修改对象后立刻变成终态
  return { ...record }
}

export async function executeRelease(input: ReleaseExecuteInput): Promise<ReleaseRecord> {
  return executePending(input, 'release')
}

export async function executeRollback(input: ReleaseExecuteInput): Promise<ReleaseRecord> {
  return executePending(input, 'rollback')
}

export async function listReleases(
  applicationId?: string,
  limit = 50
): Promise<ReleaseRecord[]> {
  const items = await readReleaseRecords()
  return items
    .filter((item) => !applicationId || item.applicationId === applicationId)
    .slice(0, Math.max(1, Math.min(200, limit)))
}

export async function getRelease(releaseId: string): Promise<ReleaseRecord> {
  return getReleaseRecord(releaseId)
}

/** Agent 工具等待发布结束。 */
export async function waitForRelease(releaseId: string): Promise<ReleaseRecord> {
  const task = releaseTasks.get(releaseId)
  if (task) await task
  return getReleaseRecord(releaseId)
}
