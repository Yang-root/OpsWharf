import { isDeepStrictEqual } from 'node:util'
import { randomUUID } from 'node:crypto'
import type {
  DeployDetail,
  Environment,
  ReleaseApplication,
  ReleaseApplicationInput,
  ReleaseArtifactCheck,
  ReleaseBatchExecuteInput,
  ReleaseBatchInput,
  ReleaseBatchPreview,
  ReleaseBatchRecord,
  ReleaseExecuteInput,
  ReleaseFreezeWindow,
  ReleaseFreezeWindowInput,
  ReleasePrecheckResult,
  ReleasePreview,
  ReleasePreviewInput,
  ReleasePromotionInput,
  ReleasePromotionPreview,
  ReleasePromotionTarget,
  ReleaseRecord,
  ReleaseRollbackPreview,
  ReleaseTicket,
  ReleaseTicketDecisionInput,
  ReleaseTicketInput,
  ReleaseTrigger
} from '../../shared/api'
import { appendAiAudit } from '../ai/audit'
import { readConnections } from '../models/connection.repository'
import { listDeployRecords } from '../models/deploy.repository'
import { removeSecret, setSecret } from '../models/secret.store'
import {
  findLastSuccessfulRelease,
  getReleaseBatchRecord,
  getReleaseRecord,
  readReleaseApplications,
  readReleaseBatchRecords,
  readReleaseFreezeWindows,
  readReleaseRecords,
  readReleaseTickets,
  upsertReleaseBatchRecord,
  upsertReleaseRecord,
  upsertReleaseTicket,
  writeReleaseApplications,
  writeReleaseFreezeWindows
} from '../models/release.repository'
import { assertImageDigestsUnchanged, hasRegistrySecret, registrySecretId, verifyReleaseImages } from './release.artifact'
import { buildRecoveryPrecheck, runReleasePrecheck } from './release.precheck'
import {
  reconcileRunningObservations,
  startReleaseObservation
} from './release.observation'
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
  assertPromotionDirection,
  assertTagAllowed,
  assertTicketUsable,
  calculateReleaseBatches,
  defaultReleaseObservationConfig,
  describeFreezeWindow,
  effectiveTicketStatus,
  findActiveFreezeWindow,
  isHigherEnvironment,
  mergeImageTag,
  validateFreezeWindow,
  validateReleaseApplication,
  validateReleaseBatchInput,
  validateReleaseTicketInput,
  validateTicketDecision
} from './release.model'

export const RELEASE_PREVIEW_TTL_MS = 60_000

type ReleaseOrigin = 'ui' | 'agent' | 'webhook'

interface PendingRelease {
  preview: ReleasePreview
  origin: ReleaseOrigin
  application: ReleaseApplication
  imageTag: string
  rollbackOf: string | null
  promotionOf: string | null
  ticketId: string | null
  artifactChecks: ReleaseArtifactCheck[]
  precheck: ReleasePrecheckResult
  expiresAtMs: number
}

interface PendingBatchItem {
  applicationId: string
  imageTag: string
  ticketId: string | null
}

interface PendingBatch {
  preview: ReleaseBatchPreview
  origin: ReleaseOrigin
  items: PendingBatchItem[]
  applications: ReleaseApplication[]
  expiresAtMs: number
}

const pendingReleases = new Map<string, PendingRelease>()
const pendingBatches = new Map<string, PendingBatch>()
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
      await reconcileRunningBatches()
      await reconcileRunningObservations()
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
    if (record.projectRunId) {
      record.status = 'failed'
      record.message = '项目发布验证中断，请人工核对部署和观察记录'
    } else if (!deploy) {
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
  for (const [id, item] of pendingBatches) {
    if (item.expiresAtMs <= now) pendingBatches.delete(id)
  }
}

/** 进程重启后批量计划不会续跑：running 置 failed，未完成项标记 skipped。 */
async function reconcileRunningBatches(): Promise<void> {
  const running = (await readReleaseBatchRecords()).filter((item) => item.status === 'running')
  if (running.length === 0) return
  for (const record of running) {
    record.status = 'failed'
    record.message = '应用重启，批量发布状态未知'
    record.finishedAt = new Date().toISOString()
    record.items = record.items.map((item) =>
      item.status === 'pending' || item.status === 'running'
        ? { ...item, status: 'skipped', message: '应用重启，未完成项已跳过' }
        : item
    )
    await upsertReleaseBatchRecord(record)
  }
}

export async function assertReleaseNotFrozen(env: Environment): Promise<void> {
  const active = findActiveFreezeWindow(await readReleaseFreezeWindows(), env)
  if (active) throw new Error(`发布已冻结：${describeFreezeWindow(active)}`)
}

export async function listReleaseApplications(): Promise<ReleaseApplication[]> {
  const items = await readReleaseApplications()
  const enriched = await Promise.all(
    items.map(async (item) => ({
      ...item,
      hasRegistrySecret: item.registry ? await hasRegistrySecret(item.id) : false
    }))
  )
  return enriched.sort(
    (a, b) => a.env.localeCompare(b.env) || a.name.localeCompare(b.name, 'zh-CN')
  )
}

export async function getApplication(id: string): Promise<ReleaseApplication> {
  const application = (await readReleaseApplications()).find((item) => item.id === id)
  if (!application) throw new Error('发布应用不存在')
  return {
    ...application,
    hasRegistrySecret: application.registry ? await hasRegistrySecret(application.id) : false
  }
}

let applicationWriteQueue: Promise<unknown> = Promise.resolve()

/** 串行保存，避免并发读改写覆盖其他应用。 */
export function saveReleaseApplication(
  input: ReleaseApplicationInput
): Promise<ReleaseApplication> {
  const task = applicationWriteQueue
    .catch(() => {})
    .then(() => saveReleaseApplicationNow(input))
  applicationWriteQueue = task
  return task
}

async function saveReleaseApplicationNow(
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

  const applicationId = existing?.id ?? randomUUID()
  const { registryPassword, ...fields } = valid
  if (!fields.registry) {
    await removeSecret(registrySecretId(applicationId))
  } else if (registryPassword) {
    await setSecret(registrySecretId(applicationId), registryPassword)
  }
  const application: ReleaseApplication = {
    ...fields,
    id: applicationId,
    hasRegistrySecret: fields.registry ? await hasRegistrySecret(applicationId) : false,
    migrationNote: fields.migrationNote ?? '',
    observation: fields.observation ?? defaultReleaseObservationConfig(),
    createdAt: existing?.createdAt ?? new Date().toISOString(),
    updatedAt: new Date().toISOString()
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
  await removeSecret(registrySecretId(application.id))
}

function buildPreview(
  application: ReleaseApplication,
  imageTag: string,
  deployPreview: ReleasePreview['deployPreview'],
  expiresAt: string,
  ticketId: string | null,
  artifactChecks: ReleaseArtifactCheck[],
  precheck: ReleasePrecheckResult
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
    ticketId,
    artifactChecks,
    precheck,
    deployPreview
  }
}

async function createDeployPreview(
  application: ReleaseApplication,
  imageTag: string,
  composeContent: string,
  binding?: ProjectBinding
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
    binding ? { origin:binding.origin,revision:binding.revision,check:binding.check } : { origin: 'ui' }
  )
}

/* ----------------------------- 审批工单 ----------------------------- */

/** 读取时惰性过期，并把状态变化落盘。 */
async function loadTickets(): Promise<ReleaseTicket[]> {
  const items = await readReleaseTickets()
  const now = Date.now()
  let changed = false
  const next = items.map((ticket) => {
    const status = effectiveTicketStatus(ticket, now)
    if (status !== ticket.status) {
      changed = true
      return { ...ticket, status }
    }
    return ticket
  })
  if (changed) {
    await Promise.all(next.map((ticket) => upsertReleaseTicket(ticket)))
  }
  return next
}

export async function listReleaseTickets(applicationId?: string): Promise<ReleaseTicket[]> {
  const items = await loadTickets()
  return items
    .filter((item) => !applicationId || item.applicationId === applicationId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

export async function createReleaseTicket(input: ReleaseTicketInput,
  cluster?: Pick<ReleaseApplication,'id'|'name'|'env'|'connectionId'|'tagPatterns'>): Promise<ReleaseTicket> {
  const valid = validateReleaseTicketInput(input)
  const application = cluster ?? await getApplication(valid.applicationId)
  assertTagAllowed(valid.imageTag, application.tagPatterns)
  const ticket: ReleaseTicket = {
    id: randomUUID(),
    applicationId: application.id,
    applicationName: application.name,
    env: application.env,
    connectionId: application.connectionId,
    imageTag: valid.imageTag,
    reason: valid.reason,
    requester: valid.requester,
    status: 'pending',
    approver: '',
    reviewNote: '',
    createdAt: new Date().toISOString(),
    decidedAt: null,
    expiresAt: null,
    releaseId: null,
    validHours: valid.validHours
  }
  await upsertReleaseTicket(ticket)
  return ticket
}

export async function approveReleaseTicket(
  input: ReleaseTicketDecisionInput
): Promise<ReleaseTicket> {
  const valid = validateTicketDecision(input)
  const ticket = (await loadTickets()).find((item) => item.id === valid.ticketId)
  if (!ticket) throw new Error('工单不存在')
  if (effectiveTicketStatus(ticket) !== 'pending') throw new Error('只有待审批工单可以批准')
  const now = Date.now()
  const next: ReleaseTicket = {
    ...ticket,
    status: 'approved',
    approver: valid.approver,
    reviewNote: valid.note,
    decidedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + ticket.validHours * 3_600_000).toISOString()
  }
  await upsertReleaseTicket(next)
  return next
}

export async function rejectReleaseTicket(
  input: ReleaseTicketDecisionInput
): Promise<ReleaseTicket> {
  const valid = validateTicketDecision(input)
  const ticket = (await loadTickets()).find((item) => item.id === valid.ticketId)
  if (!ticket) throw new Error('工单不存在')
  if (effectiveTicketStatus(ticket) !== 'pending') throw new Error('只有待审批工单可以驳回')
  const next: ReleaseTicket = {
    ...ticket,
    status: 'rejected',
    approver: valid.approver,
    reviewNote: valid.note,
    decidedAt: new Date().toISOString()
  }
  await upsertReleaseTicket(next)
  return next
}

export async function cancelReleaseTicket(ticketId: string): Promise<ReleaseTicket> {
  const id = typeof ticketId === 'string' ? ticketId.trim() : ''
  if (!id) throw new Error('工单 ID 不能为空')
  const ticket = (await loadTickets()).find((item) => item.id === id)
  if (!ticket) throw new Error('工单不存在')
  const status = effectiveTicketStatus(ticket)
  if (status !== 'pending' && status !== 'approved') {
    throw new Error('当前工单状态不能撤回')
  }
  const next: ReleaseTicket = {
    ...ticket,
    status: 'cancelled',
    decidedAt: new Date().toISOString()
  }
  await upsertReleaseTicket(next)
  return next
}

/** 生产发布门禁；非生产环境忽略工单。 */
async function resolveReleaseTicket(
  application: ReleaseApplication,
  imageTag: string,
  ticketId: string | null | undefined
): Promise<ReleaseTicket | null> {
  if (application.env !== 'prod') return null
  const id = typeof ticketId === 'string' ? ticketId.trim() : ''
  if (!id) throw new Error('生产发布必须关联已通过的审批工单')
  const ticket = (await loadTickets()).find((item) => item.id === id) ?? null
  assertTicketUsable(ticket, application.id, imageTag)
  return ticket
}

export async function consumeReleaseTicket(release: Pick<ReleaseRecord,'id'|'ticketId'>): Promise<void> {
  if (!release.ticketId) return
  const ticket = (await readReleaseTickets()).find((item) => item.id === release.ticketId)
  if (!ticket) return
  await upsertReleaseTicket({
    ...ticket,
    status: 'used',
    releaseId: release.id,
    decidedAt: ticket.decidedAt ?? new Date().toISOString()
  })
}

interface ProjectBinding {
  revision: string
  origin: 'ui'|'agent'
  check: () => void
}
interface ProjectExecution {
  revision: string
  owner: symbol
  planHash: string
  runId: string
  check: () => void
}

export async function prepareRelease(
  input: ReleasePreviewInput,
  options: { origin?: ReleaseOrigin; expectedApplication?: ReleaseApplication; binding?: ProjectBinding } = {}
): Promise<ReleasePreview> {
  if (!input || typeof input !== 'object') throw new Error('发布参数无效')
  const application = await getApplication(
    typeof input.applicationId === 'string' ? input.applicationId : ''
  )
  if (options.expectedApplication && !isDeepStrictEqual(application, options.expectedApplication)) {
    throw Error('批次中的应用配置已变化，请重新预览')
  }
  await assertReleaseNotFrozen(application.env)
  const imageTag = assertImageTag(input.imageTag)
  assertTagAllowed(imageTag, application.tagPatterns)
  const ticket = await resolveReleaseTicket(application, imageTag, input.ticketId)
  const deployPreview = await createDeployPreview(
    application,
    imageTag,
    application.composeContent, options.binding
  )
  // Planning must not perform registry login or pull. A requested pull runs after approval.
  const deferPull = !!(options.binding && application.registry?.pull && application.verifyImages)
  const artifactChecks = await verifyReleaseImages(deferPull ? {...application,registry:null} : application, deployPreview.images,options.binding)
  const missing = artifactChecks.filter((item) => item.status === 'missing')
  if (missing.length > 0 && !deferPull) {
    throw new Error(`镜像校验未通过：${missing.map((item) => item.image).join('、')}`)
  }
  const precheck = await runReleasePrecheck({
    application,
    revision:options.binding?.revision,
    project: application.project,
    images: deployPreview.images,
    ports: deployPreview.ports
  })
  const expiresAtMs = Date.now() + RELEASE_PREVIEW_TTL_MS
  const preview = buildPreview(
    application,
    imageTag,
    deployPreview,
    new Date(expiresAtMs).toISOString(),
    ticket?.id ?? null,
    artifactChecks,
    precheck
  )
  prunePending()
  pendingReleases.set(preview.previewId, {
    preview,
    origin: options.origin ?? 'ui',
    application,
    imageTag,
    rollbackOf: null,
    promotionOf: null,
    ticketId: ticket?.id ?? null,
    artifactChecks,
    precheck,
    expiresAtMs
  })
  return preview
}

export async function prepareRollback(
  applicationId: string,
  options: { origin?: ReleaseOrigin; source?: ReleaseRecord; binding?: ProjectBinding } = {}
): Promise<ReleaseRollbackPreview> {
  const application = await getApplication(applicationId)
  await assertReleaseNotFrozen(application.env)
  const last = options.source ?? await findLastSuccessfulRelease(application.id)
  if (!last) throw new Error('没有可回滚的成功发布')
  const composeContent = await getDeployComposeVersion({
    connectionId: application.connectionId,
    project: application.project,
    version: last.deployVersion
  })
  if (!composeContent) throw new Error('上一成功版本的 Compose 归档不存在')

  const deployPreview = await createDeployPreview(application, last.imageTag, composeContent, options.binding)
  const expiresAtMs = Date.now() + RELEASE_PREVIEW_TTL_MS
  const precheck = buildRecoveryPrecheck()
  // 回滚是故障恢复动作：不要求工单，也不因镜像校验阻塞
  const preview: ReleaseRollbackPreview = {
    ...buildPreview(
      application,
      last.imageTag,
      deployPreview,
      new Date(expiresAtMs).toISOString(),
      null,
      [],
      precheck
    ),
    rollbackOf: last.id,
    targetDeployVersion: last.deployVersion
  }
  prunePending()
  pendingReleases.set(preview.previewId, {
    preview,
    origin: options.origin ?? 'ui',
    application,
    imageTag: last.imageTag,
    rollbackOf: last.id,
    promotionOf: null,
    ticketId: null,
    artifactChecks: [],
    precheck,
    expiresAtMs
  })
  return preview
}

/** 晋升目标：同名、环境更高的应用，附带源应用最近成功发布与目标最近发布。 */
export async function listPromotionTargets(
  applicationId: string
): Promise<ReleasePromotionTarget[]> {
  const source = await getApplication(applicationId)
  const applications = await readReleaseApplications()
  const records = await readReleaseRecords()
  const sourceRelease = await findLastSuccessfulRelease(source.id)
  return applications
    .filter(
      (item) => item.name === source.name && isHigherEnvironment(source.env, item.env)
    )
    .sort((a, b) => a.env.localeCompare(b.env))
    .map((application) => ({
      application,
      sourceRelease,
      latest: records.find((item) => item.applicationId === application.id) ?? null
    }))
}

/** 晋升：把源环境成功发布的镜像 tag 发布到更高环境同名应用，重新预检。 */
export async function preparePromotion(
  input: ReleasePromotionInput,
  options: { origin?: ReleaseOrigin } = {}
): Promise<ReleasePromotionPreview> {
  if (!input || typeof input !== 'object') throw new Error('晋升参数无效')
  const sourceReleaseId =
    typeof input.sourceReleaseId === 'string' ? input.sourceReleaseId.trim() : ''
  const targetApplicationId =
    typeof input.targetApplicationId === 'string' ? input.targetApplicationId.trim() : ''
  if (!sourceReleaseId || !targetApplicationId) throw new Error('晋升参数无效')

  const sourceRelease = await getReleaseRecord(sourceReleaseId)
  if (sourceRelease.status !== 'succeeded') throw new Error('只有成功的发布才能晋升')
  const sourceApplication = await getApplication(sourceRelease.applicationId)
  const targetApplication = await getApplication(targetApplicationId)
  if (targetApplication.name !== sourceApplication.name) {
    throw new Error('只能晋升到同名应用')
  }
  assertPromotionDirection(sourceApplication.env, targetApplication.env)
  await assertReleaseNotFrozen(targetApplication.env)
  assertTagAllowed(sourceRelease.imageTag, targetApplication.tagPatterns)
  const ticket = await resolveReleaseTicket(
    targetApplication,
    sourceRelease.imageTag,
    input.ticketId
  )

  const deployPreview = await createDeployPreview(
    targetApplication,
    sourceRelease.imageTag,
    targetApplication.composeContent
  )
  const artifactChecks = await verifyReleaseImages(targetApplication, deployPreview.images)
  const missing = artifactChecks.filter((item) => item.status === 'missing')
  if (missing.length > 0) {
    throw new Error(`镜像校验未通过：${missing.map((item) => item.image).join('、')}`)
  }
  const precheck = await runReleasePrecheck({
    application: targetApplication,
    project: targetApplication.project,
    images: deployPreview.images,
    ports: deployPreview.ports
  })
  const expiresAtMs = Date.now() + RELEASE_PREVIEW_TTL_MS
  const preview: ReleasePromotionPreview = {
    ...buildPreview(
      targetApplication,
      sourceRelease.imageTag,
      deployPreview,
      new Date(expiresAtMs).toISOString(),
      ticket?.id ?? null,
      artifactChecks,
      precheck
    ),
    promotionOf: sourceRelease.id,
    sourceApplicationName: sourceApplication.name,
    sourceEnv: sourceApplication.env
  }
  prunePending()
  pendingReleases.set(preview.previewId, {
    preview,
    origin: options.origin ?? 'ui',
    application: targetApplication,
    imageTag: sourceRelease.imageTag,
    rollbackOf: null,
    promotionOf: sourceRelease.id,
    ticketId: ticket?.id ?? null,
    artifactChecks,
    precheck,
    expiresAtMs
  })
  return preview
}

/* ----------------------------- 批量/灰度发布 ----------------------------- */

export async function prepareReleaseBatch(
  input: ReleaseBatchInput,
  options: { origin?: ReleaseOrigin } = {}
): Promise<ReleaseBatchPreview> {
  const valid = validateReleaseBatchInput(input)
  const applications = await listReleaseApplications()
  const resolved = valid.items.map((entry) => {
    const application = applications.find((item) => item.id === entry.applicationId)
    if (!application) throw new Error(`发布应用不存在：${entry.applicationId}`)
    return { ...entry, application }
  })
  const env = resolved[0].application.env
  if (resolved.some((entry) => entry.application.env !== env)) {
    throw new Error('批量发布只允许同一环境的应用')
  }
  await assertReleaseNotFrozen(env)

  const running = new Set(
    (await readReleaseRecords())
      .filter((item) => item.status === 'running')
      .map((item) => item.applicationId)
  )
  const busy = resolved.find((entry) => running.has(entry.application.id))
  if (busy) throw new Error(`应用「${busy.application.name}」有进行中的发布`)

  const ticketIds: (string | null)[] = []
  for (const entry of resolved) {
    assertTagAllowed(entry.imageTag, entry.application.tagPatterns)
    const ticket = await resolveReleaseTicket(entry.application, entry.imageTag, entry.ticketId)
    ticketIds.push(ticket?.id ?? null)
  }

  const batches = calculateReleaseBatches(
    resolved.length,
    valid.batchMode,
    valid.batchCount,
    valid.batchPercent
  )
  const batchIndexOf = new Map<number, number>()
  for (const group of batches) {
    for (const index of group.itemIndexes) batchIndexOf.set(index, group.index)
  }
  const expiresAtMs = Date.now() + RELEASE_PREVIEW_TTL_MS
  const connections = await readConnections()
  const preview: ReleaseBatchPreview = {
    previewId: randomUUID(),
    expiresAt: new Date(expiresAtMs).toISOString(),
    name: valid.name,
    env,
    items: resolved.map((entry, index) => {
      const connection = connections.find((item) => item.id === entry.application.connectionId)
      return {
        applicationId: entry.application.id,
        applicationName: entry.application.name,
        env: entry.application.env,
        connectionId: entry.application.connectionId,
        connectionName: connection?.name ?? entry.application.connectionId,
        project: entry.application.project,
        imageTag: entry.imageTag,
        batchIndex: batchIndexOf.get(index) ?? 1,
        ticketId: ticketIds[index]
      }
    }),
    batches,
    intervalMs: valid.intervalMs,
    stopOnFailure: valid.stopOnFailure,
    warnings: []
  }

  prunePending()
  pendingBatches.set(preview.previewId, {
    preview,
    origin: options.origin ?? 'ui',
    items: resolved.map((entry, index) => ({
      applicationId: entry.application.id,
      imageTag: entry.imageTag,
      ticketId: ticketIds[index]
    })),
    applications: resolved.map((entry) => entry.application),
    expiresAtMs
  })
  return preview
}

export async function executeReleaseBatch(
  input: ReleaseBatchExecuteInput
): Promise<ReleaseBatchRecord> {
  if (!input || typeof input !== 'object' || typeof input.previewId !== 'string') {
    throw new Error('执行参数无效')
  }
  const pending = pendingBatches.get(input.previewId)
  if (!pending) throw new Error('批量预览不存在或已执行，请重新确认')
  if (Date.now() > pending.expiresAtMs) {
    pendingBatches.delete(input.previewId)
    throw new Error('批量预览已过期，请重新确认')
  }
  pendingBatches.delete(input.previewId)
  if (pending.origin === 'agent' && !input.approvalId) {
    throw new Error('Agent 批量发布缺少审批标识')
  }
  await assertReleaseNotFrozen(pending.preview.env)

  const connections = await readConnections()
  for (const item of pending.preview.items) {
    if (item.env !== 'prod') continue
    const connection = connections.find((entry) => entry.id === item.connectionId)
    if (!connection) throw new Error(`连接不存在：${item.connectionName}`)
    if (input.confirmedNames?.[item.applicationId] !== connection.name) {
      throw new Error(`生产应用「${item.applicationName}」需输入连接名确认`)
    }
  }

  const now = new Date().toISOString()
  const record: ReleaseBatchRecord = {
    id: randomUUID(),
    name: pending.preview.name,
    env: pending.preview.env,
    trigger: pending.origin === 'agent' ? 'agent' : pending.origin,
    status: 'running',
    stopOnFailure: pending.preview.stopOnFailure,
    intervalMs: pending.preview.intervalMs,
    batches: pending.preview.batches.map((group) => ({ ...group, itemIndexes: [...group.itemIndexes] })),
    items: pending.preview.items.map((item) => ({
      applicationId: item.applicationId,
      applicationName: item.applicationName,
      env: item.env,
      connectionId: item.connectionId,
      imageTag: item.imageTag,
      batchIndex: item.batchIndex,
      releaseId: null,
      status: 'pending',
      message: ''
    })),
    message: '批量发布中',
    createdAt: now,
    startedAt: now,
    finishedAt: null
  }
  await upsertReleaseBatchRecord(record)
  void runReleaseBatch(record, pending, input).catch((error) => {
    console.error('批量发布执行失败', error instanceof Error ? error.message : String(error))
  })
  return cloneBatchRecord(record)
}

function cloneBatchRecord(record: ReleaseBatchRecord): ReleaseBatchRecord {
  return JSON.parse(JSON.stringify(record)) as ReleaseBatchRecord
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function runReleaseBatch(
  record: ReleaseBatchRecord,
  pending: PendingBatch,
  input: ReleaseBatchExecuteInput
): Promise<void> {
  let stopped = false
  const persist = async (): Promise<void> => {
    await upsertReleaseBatchRecord(record)
  }

  for (const group of record.batches) {
    if (stopped) break
    for (const index of group.itemIndexes) {
      const item = record.items[index]
      const source = pending.items[index]
      if (!item || !source) continue
      if (stopped) {
        item.status = 'skipped'
        item.message = '前序批次失败，已跳过'
        continue
      }
      item.status = 'running'
      item.message = '发布中'
      await persist()
      try {
        const preview = await prepareRelease(
          {
            applicationId: item.applicationId,
            imageTag: item.imageTag,
            ...(source.ticketId ? { ticketId: source.ticketId } : {})
          },
          { origin: pending.origin, expectedApplication: pending.applications[index] }
        )
        const started = await executePending(
          {
            previewId: preview.previewId,
            ...(input.confirmedNames?.[item.applicationId]
              ? { confirmedName: input.confirmedNames[item.applicationId] }
              : {}),
            ...(input.approvalId ? { approvalId: input.approvalId } : {})
          },
          'release',
          { planId: record.id, planBatchIndex: group.index }
        )
        item.releaseId = started.id
        const final = await waitForRelease(started.id)
        item.status = final.status === 'succeeded' ? 'succeeded' : 'failed'
        item.message = final.message
        if (item.status === 'failed' && record.stopOnFailure) stopped = true
      } catch (error) {
        item.status = 'failed'
        item.message = error instanceof Error ? error.message : String(error)
        if (record.stopOnFailure) stopped = true
      }
      await persist()
    }
    const isLast = group.index === record.batches[record.batches.length - 1]?.index
    if (!stopped && !isLast && record.intervalMs > 0) {
      await sleep(record.intervalMs)
    }
  }

  if (stopped) {
    record.items = record.items.map((item) =>
      item.status === 'pending'
        ? { ...item, status: 'skipped', message: '前序批次失败，已跳过' }
        : item
    )
  }
  const failed = record.items.filter((item) => item.status === 'failed').length
  const skipped = record.items.filter((item) => item.status === 'skipped').length
  record.status = record.items.every((item) => item.status === 'succeeded')
    ? 'succeeded'
    : 'failed'
  record.message =
    record.status === 'succeeded'
      ? `批量发布完成：${record.items.length} 个应用全部成功`
      : `批量发布结束：${failed} 个失败，${skipped} 个跳过`
  record.finishedAt = new Date().toISOString()
  await persist()
}

export async function listReleaseBatches(limit = 20): Promise<ReleaseBatchRecord[]> {
  const items = await readReleaseBatchRecords()
  return items.slice(0, Math.max(1, Math.min(100, limit)))
}

export async function getReleaseBatch(planId: string): Promise<ReleaseBatchRecord> {
  return getReleaseBatchRecord(planId)
}

export async function listReleaseFreezeWindows(): Promise<ReleaseFreezeWindow[]> {
  return (await readReleaseFreezeWindows()).sort(
    (a, b) => a.env.localeCompare(b.env) || a.startTime.localeCompare(b.startTime)
  )
}

export async function saveReleaseFreezeWindow(
  input: ReleaseFreezeWindowInput
): Promise<ReleaseFreezeWindow> {
  const valid = validateFreezeWindow(input)
  const items = await readReleaseFreezeWindows()
  const existing = valid.id
    ? items.find((item) => item.id === valid.id)
    : undefined
  if (valid.id && !existing) throw new Error('冻结窗口不存在')
  const now = new Date().toISOString()
  const window: ReleaseFreezeWindow = {
    ...valid,
    id: existing?.id ?? randomUUID(),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now
  }
  await writeReleaseFreezeWindows([
    ...items.filter((item) => item.id !== window.id),
    window
  ])
  return window
}

export async function removeReleaseFreezeWindow(id: string): Promise<void> {
  const items = await readReleaseFreezeWindows()
  if (!items.some((item) => item.id === id)) throw new Error('冻结窗口不存在')
  await writeReleaseFreezeWindows(items.filter((item) => item.id !== id))
}

export async function appendReleaseAudit(
  record: ReleaseRecord,
  origin: ReleaseOrigin,
  succeeded: boolean
): Promise<void> {
  await appendAiAudit({
    at: record.finishedAt ?? new Date().toISOString(),
    source: origin === 'agent' ? 'agent' : 'user',
    tool: record.rollbackOf ? 'ops_release_rollback' : 'ops_release_deploy',
    connectionId: record.connectionId,
    status: succeeded ? 'ok' : 'error',
    durationMs: Math.max(
      0,
      new Date(record.finishedAt ?? Date.now()).getTime() - new Date(record.startedAt).getTime()
    ),
    args: JSON.stringify({
      application: record.applicationName,
      env: record.env,
      connectionName: record.connectionName,
      project: record.project,
      imageTag: record.imageTag,
      deployId: record.deployId,
      deployVersion: record.deployVersion,
      rollbackOf: record.rollbackOf,
      promotionOf: record.promotionOf,
      planId: record.planId,
      planBatchIndex: record.planBatchIndex,
      ticketId: record.ticketId,
      trigger: record.trigger,
      autoRollback: record.autoRollback
    }),
    ...(succeeded ? {} : { error: record.message }),
    approval: origin === 'agent' ? 'allowed' : 'not_required',
    confirmedBy: '用户'
  })
}

/**
 * 失败自动回滚：仅普通发布失败且应用开关开启时触发。
 * 回滚记录失败不再自动回滚，避免递归。
 */
async function autoRollbackAfterFailure(record: ReleaseRecord): Promise<void> {
  if (record.rollbackOf) return
  const application = (await readReleaseApplications()).find(
    (item) => item.id === record.applicationId
  )
  if (!application?.autoRollback) return

  const last = await findLastSuccessfulRelease(application.id)
  if (!last) {
    record.message = `${record.message}；无可用回滚版本`
    await upsertReleaseRecord(record)
    return
  }
  try {
    const preview = await prepareRollback(application.id)
    await executePending(
      { previewId: preview.previewId, confirmedName: record.connectionName },
      'rollback',
      { trigger: 'auto' }
    )
    record.message = `${record.message}；已触发自动回滚到 ${last.imageTag}（部署 v${last.deployVersion}）`
  } catch (error) {
    record.message = `${record.message}；自动回滚未执行：${
      error instanceof Error ? error.message : String(error)
    }`
  }
  await upsertReleaseRecord(record)
}

async function finalizeRelease(record: ReleaseRecord, origin: ReleaseOrigin): Promise<void> {
  let detail: DeployDetail
  try {
    await waitForDeploy(record.deployId)
    detail = await getDeployDetail(record.deployId)
  } catch (error) {
    record.status = 'failed'
    record.message = error instanceof Error ? error.message : String(error)
    record.finishedAt = new Date().toISOString()
    await upsertReleaseRecord(record)
    await appendReleaseAudit(record, origin, false)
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
  if (!succeeded) await autoRollbackAfterFailure(record)
  await appendReleaseAudit(record, origin, succeeded)
  if (succeeded) {
    const application = (await readReleaseApplications()).find(
      (item) => item.id === record.applicationId
    )
    if (application?.observation.enabled) {
      startReleaseObservation(record.id, application)
    }
  }
}

async function executePending(
  input: ReleaseExecuteInput,
  expectedKind: 'release' | 'rollback',
  options: { trigger?: ReleaseTrigger; planId?: string; planBatchIndex?: number; pipeline?: ProjectExecution } = {}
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
  // 预览到执行之间可能进入冻结窗口，这里二次校验
  await assertReleaseNotFrozen(pending.application.env)
  if (expectedKind === 'release' && pending.precheck.gate === 'stop') {
    const blocked = pending.precheck.items
      .filter((item) => item.status === 'blocked')
      .map((item) => `${item.label}：${item.detail}`)
      .join('；')
    throw new Error(`发布前检查未通过，已停止：${blocked || '存在阻塞检查项'}`)
  }

  const connection = (await readConnections()).find(
    (item) => item.id === pending.preview.connectionId
  )
  if (!connection) throw new Error('连接不存在')
  if (connection.env === 'prod' && input.confirmedName !== connection.name) {
    throw new Error('生产连接需输入连接名确认')
  }

  // 生产工单在执行前再次校验，避免预览后工单被撤回或过期
  if (pending.ticketId) {
    const ticket = (await loadTickets()).find((item) => item.id === pending.ticketId) ?? null
    assertTicketUsable(ticket, pending.application.id, pending.imageTag)
  }
  // 制品 digest 与预检不一致时拒绝执行
  await assertImageDigestsUnchanged(
    pending.application,
    pending.artifactChecks.filter(
      (item): item is ReleaseArtifactCheck & { digest: string } => Boolean(item.digest)
    ),options.pipeline?.revision
  )

  if (!isDeepStrictEqual(await getApplication(pending.application.id), pending.application)) {
    throw Error('应用配置已变化，请重新预览')
  }
  const pipeline = options.pipeline
  if (pipeline) {
    pipeline.check()
    if (pending.artifactChecks.some(c=>c.status==='missing')) {
      const pulled = await verifyReleaseImages(pending.application,pending.preview.images,pipeline)
      if (pulled.some(c=>!c.digest)) throw Error('未能核对制品')
      await assertImageDigestsUnchanged(pending.application,pending.artifactChecks.filter(c=>c.digest) as {image:string;digest:string}[],pipeline.revision)
      pending.artifactChecks = pulled
    }
    await assertReleaseNotFrozen(pending.application.env)
    if (pending.ticketId) await resolveReleaseTicket(pending.application,pending.imageTag,pending.ticketId)
    pipeline.check()
  }
  const { deployId } = await executeDeploy({
    previewId: pending.preview.deployPreview.previewId,
    ...(input.confirmedName ? { confirmedName: input.confirmedName } : {}),
    ...(input.approvalId ? { approvalId: input.approvalId } : {})
  },pipeline)

  const record: ReleaseRecord = {
    ...(pipeline && {projectRunId:pipeline.runId}),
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
    promotionOf: pending.promotionOf,
    planId: options.planId ?? null,
    planBatchIndex: options.planBatchIndex ?? null,
    ticketId: pending.ticketId,
    imageDigests: pending.artifactChecks
      .filter((item): item is ReleaseArtifactCheck & { digest: string } => Boolean(item.digest))
      .map((item) => ({ image: item.image, digest: item.digest })),
    precheck: pending.precheck,
    observation: null,
    trigger: options.trigger ?? (pending.origin === 'agent' ? 'agent' : pending.origin),
    autoRollback: options.trigger === 'auto',
    message: '发布中',
    startedAt: new Date().toISOString(),
    finishedAt: null
  }
  try {
    await upsertReleaseRecord(record)
    if (record.ticketId) await consumeReleaseTicket(record)
  } catch(error) {
    if (pipeline) await waitForDeploy(record.deployId)
    throw error
  }
  if (pipeline) return record

  const task = finalizeRelease(record, pending.origin).catch((error) => {
    console.error('发布收尾失败', error instanceof Error ? error.message : error)
  })
  releaseTasks.set(record.id, task)
  void task.finally(() => releaseTasks.delete(record.id))
  // 返回快照，避免后台收尾修改对象后立刻变成终态
  return { ...record }
}

export function startProjectRelease(input:ReleaseExecuteInput,rollback:boolean,pipeline:ProjectExecution,automatic=false) {
  return executePending(input,rollback?'rollback':'release',{pipeline,...(automatic && {trigger:'auto'})})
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
