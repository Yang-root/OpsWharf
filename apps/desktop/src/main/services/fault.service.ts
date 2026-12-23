import { hostIndicators, hostPercent, displayPercent } from '../../shared/host-metrics'
import { containerFacts } from '../domain/container-facts'
import { randomUUID } from 'node:crypto'
import type {
  DockerContainerInfo,
  FaultCreateInput,
  FaultDiagnoseInput,
  FaultEventDetail,
  FaultEventQueryInput,
  FaultEventSummary,
  FaultEvidenceItem,
  FaultPolicy,
  FaultPolicyInput,
  FaultRecoveryPreview,
  FaultRecoverInput,
  FaultTimelineStep,
  FaultVerification,
  SshMetrics
} from '../../shared/api'
import { appendAiAudit } from '../ai/audit'
import {
  inspectDockerContainer,
  listDockerContainers,
  probeHttpHealth,
  readDockerContainerLogs,
  type DockerContainerInspect
} from '../connectors/docker.connector'
import { connectSshClient, readSshMetrics } from '../connectors/ssh.connector'
import {
  getFaultEvent,
  getStoredFaultPolicyByConnection,
  listFaultEvents as listStoredFaultEvents,
  listFaultPolicies as listStoredPublicPolicies,
  listStoredFaultPolicies,
  removeFaultPolicy as removeStoredPolicy,
  saveFaultEvent,
  saveFaultPolicy as saveStoredPolicy,
  updateStoredFaultPolicy
} from '../models/fault.repository'
import { listDeployRecords } from '../models/deploy.repository'
import { diagnoseCollectedHost } from './diagnosis.service'
import { analyzeFaultLogs, hostCheckEvidence } from './fault-analysis'
import { safeText } from './insights-logs'
import { executeDockerAction, prepareDockerAction } from './docker.service'
import { resolveSshTarget, type ResolvedSshTarget } from './ssh.service'
import {
  appendFaultTimeline,
  assertFaultPolicyInput,
  assertFaultTransition,
  computeFaultEvidenceHash,
  evaluateFaultFindings,
  evidenceFailureCount,
  FAULT_PREVIEW_TTL_MS,
  faultCooldownUntil,
  faultPolicyRemainingToday,
  isTerminalFaultStatus,
  looksStatefulImage,
  markPolicyTriggered,
  normalizePolicyCounter,
  policyAllowsAutoRecover,
  validRecoveryQuota,
  toFaultEventSummary,
  upsertFaultTimeline,
  type NormalizedFaultPolicyInput,
  type StoredFaultPolicy
} from './fault.model'

const LOG_TAIL = 200
const EVIDENCE_DETAIL_LIMIT = 8 * 1024
const RECENT_DEPLOY_WINDOW_MS = 30 * 60_000
const DEFAULT_HEALTH: FaultPolicy['health'] = {
  type: 'compose',
  intervalSec: 30,
  failureThreshold: 3,
  windowSec: 60,
  pollSec: 3
}

interface PendingFaultPreview {
  previewId: string
  eventId: string
  dockerPreviewId: string
  policySnapshot: string
  automatic: boolean
  evidenceHash: string
  expiresAtMs: number
  plan: NonNullable<FaultEventDetail['plan']>
}

const pendingPreviews = new Map<string, PendingFaultPreview>()
const eventListeners = new Set<(event: FaultEventSummary) => void>()
// 只有本地读改写进入队列，远端重启、探测和等待不占用队列。
let mutationQueue: Promise<void> = Promise.resolve()
function mutate<T>(operation: () => Promise<T>): Promise<T> {
  const next = mutationQueue.then(operation, operation)
  mutationQueue = next.then(() => undefined, () => undefined)
  return next
}

function whileStatus<T>(id: string, expected: FaultEventDetail['status'],
  operation: (event: FaultEventDetail) => Promise<T>): Promise<T | undefined> {
  return mutate(async () => {
    const current = await getFaultEventDetail(id)
    if (current.status === expected) return operation(current)
  })
}

function emitFaultEvent(detail: FaultEventDetail): void {
  const summary = toFaultEventSummary(detail)
  for (const listener of eventListeners) {
    try {
      listener(summary)
    } catch {
      // 推送失败不影响主流程
    }
  }
}

export function onFaultEvent(listener: (event: FaultEventSummary) => void): () => void {
  eventListeners.add(listener)
  return () => {
    eventListeners.delete(listener)
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function truncateDetail(text: string): string {
  const buffer = Buffer.from(text, 'utf8')
  if (buffer.length <= EVIDENCE_DETAIL_LIMIT) return text
  return buffer.subarray(buffer.length - EVIDENCE_DETAIL_LIMIT).toString('utf8')
}

function classifyEvidenceError(message: string): FaultEvidenceItem['status'] {
  return /permission denied|access denied|not in the docker group|operation not permitted|权限/i.test(
    message
  )
    ? 'denied'
    : 'failed'
}

function failedEvidence(
  id: string,
  title: string,
  source: FaultEvidenceItem['source'],
  error: unknown
): FaultEvidenceItem {
  const message = errorMessage(error)
  return {
    id,
    title,
    source,
    status: classifyEvidenceError(message),
    collectedAt: new Date().toISOString(),
    summary: '采集失败',
    error: safeText(message).slice(0, 500)
  }
}

/** 精确 ID 或唯一短前缀；与 045 容器动作保持一致。 */
function matchContainer(containers: DockerContainerInfo[], containerId: string): DockerContainerInfo {
  const exact = containers.find((item) => item.id === containerId)
  if (exact) return exact
  const prefixed = containers.filter((item) => item.id.startsWith(containerId))
  if (prefixed.length === 1) return prefixed[0]
  if (prefixed.length > 1) throw new Error('容器 ID 前缀不唯一，请刷新列表后重试')
  throw new Error('容器不存在或已被删除，请刷新列表后重试')
}

async function currentPolicy(connectionId: string): Promise<StoredFaultPolicy | null> {
  return getStoredFaultPolicyByConnection(connectionId)
}

function baseTimeline(now: string): FaultTimelineStep[] {
  return [
    {
      id: 'created',
      label: '建立事件',
      status: 'succeeded',
      startedAt: now,
      finishedAt: now,
      detail: ''
    },
    { id: 'diagnose', label: '采集证据', status: 'pending', startedAt: null, finishedAt: null, detail: '' },
    { id: 'decide', label: '判定', status: 'pending', startedAt: null, finishedAt: null, detail: '' },
    { id: 'recover', label: '执行恢复', status: 'pending', startedAt: null, finishedAt: null, detail: '' },
    { id: 'verify', label: '验证', status: 'pending', startedAt: null, finishedAt: null, detail: '' },
    { id: 'result', label: '结果', status: 'pending', startedAt: null, finishedAt: null, detail: '' }
  ]
}

function verificationDefaults(policy: StoredFaultPolicy | null): FaultVerification {
  const health = policy?.health ?? DEFAULT_HEALTH
  return {
    windowMs: health.windowSec * 1000,
    intervalMs: health.pollSec * 1000,
    attempts: 0,
    lastProbeAt: null,
    result: null,
    detail: ''
  }
}

async function saveAndEmit(event: FaultEventDetail): Promise<FaultEventDetail> {
  event.updatedAt = new Date().toISOString()
  await saveFaultEvent(event)
  emitFaultEvent(event)
  return event
}

/* -------------------------------- 查询 -------------------------------- */

export async function listFaultEvents(input?: FaultEventQueryInput): Promise<FaultEventSummary[]> {
  const details = await listStoredFaultEvents(input)
  return details.map(toFaultEventSummary)
}

export async function getFaultEventDetail(eventId: string): Promise<FaultEventDetail> {
  const id = typeof eventId === 'string' ? eventId.trim() : ''
  if (!id) throw new Error('事件 ID 不能为空')
  const event = await getFaultEvent(id)
  if (!event) throw new Error('故障事件不存在')
  return event
}

/** 等待事件进入终态；Agent 工具用，超时后返回当前状态。 */
export async function waitForFaultEvent(
  eventId: string,
  timeoutMs = 180_000
): Promise<FaultEventDetail> {
  const deadline = Date.now() + Math.max(1_000, timeoutMs)
  while (Date.now() < deadline) {
    const event = await getFaultEventDetail(eventId)
    if (isTerminalFaultStatus(event.status)) return event
    await delay(1_000)
  }
  return getFaultEventDetail(eventId)
}

/* -------------------------------- 建立事件 -------------------------------- */

export async function createFaultEvent(input: FaultCreateInput): Promise<FaultEventDetail> {
  if (!input || typeof input !== 'object') throw new Error('参数无效')
  const connectionId = typeof input.connectionId === 'string' ? input.connectionId.trim() : ''
  if (!connectionId) throw new Error('连接 ID 不能为空')
  if (
    input.source !== 'manual' &&
    input.source !== 'deploy' &&
    input.source !== 'monitor' &&
    input.source !== 'inspection'
  ) {
    throw new Error('故障事件来源无效')
  }
  const containerId = typeof input.containerId === 'string' ? input.containerId.trim() : ''
  if (!containerId) throw new Error('容器 ID 不能为空')

  const { connection, target } = await resolveSshTarget(connectionId)
  const client = await connectSshClient(target)
  let container: DockerContainerInfo
  try {
    container = matchContainer(await listDockerContainers(client), containerId)
  } finally {
    client.end()
  }

  return mutate(async () => {
    // 同目标未结束事件只更新，不重复建立
    const active = (await listStoredFaultEvents({ connectionId, targetContainerId: container.id, limit: 200 })).find(
      (item) =>
        item.targetContainerId === container.id &&
        !isTerminalFaultStatus(item.status)
    )
    if (active) {
      active.timeline = appendFaultTimeline(active.timeline, {
        id: `duplicate-${Date.now()}`,
        label: '重复触发',
        status: 'succeeded',
        startedAt: new Date().toISOString(),
        finishedAt: new Date().toISOString(),
        detail: input.note?.slice(0, 200) ?? '已有未结束事件，更新原事件'
      })
      return saveAndEmit(active)
    }

    const policy = await currentPolicy(connection.id)
    const inPolicy = policy?.targets.some((item) => item.containerId === container.id) ?? false
    const now = new Date().toISOString()
    const event: FaultEventDetail = {
      id: randomUUID(),
      connectionId: connection.id,
      connectionName: connection.name,
      env: connection.env,
      source: input.source,
      status: 'open',
      severity: 'info',
      title: `容器 ${container.name} 健康异常`,
      targetContainerId: container.id,
      targetContainerName: container.name,
      project: container.project,
      policyId: inPolicy && policy ? policy.id : null,
      createdAt: now,
      updatedAt: now,
      conclusion: '',
      evidence: [],
      findings: [],
      timeline: baseTimeline(now),
      plan: null,
      verification: verificationDefaults(policy),
      approvalId: null,
      handover: null,
      autoRecovered: false
    }
    if (input.note?.trim()) {
      event.timeline = upsertFaultTimeline(event.timeline, 'created', {
        detail: input.note.trim().slice(0, 200)
      })
    }
    return saveAndEmit(event)
  })
}

/* -------------------------------- 诊断 -------------------------------- */

interface EvidenceBundle {
  container: DockerContainerInfo | null
  inspect: DockerContainerInspect | null
  metrics: SshMetrics | null
  evidence: FaultEvidenceItem[]
  recentDeploys: number
}

async function collectEvidence(
  { connection, target }: ResolvedSshTarget,
  containerId: string,
  options: FaultDiagnoseInput
): Promise<EvidenceBundle> {
  const evidence: FaultEvidenceItem[] = []
  const client = await connectSshClient(target)
  let container: DockerContainerInfo | null = null
  let inspect: DockerContainerInspect | null = null
  let metrics: SshMetrics | null = null
  let recentDeploys = 0

  try {
    try {
      const containers = await listDockerContainers(client)
      container = matchContainer(containers, containerId)
      evidence.push({
        id: 'container',
        title: '容器状态',
        source: 'docker',
        status: 'ok',
        collectedAt: new Date().toISOString(),
        summary: `${container.state} · ${container.status || '无状态描述'}`,
        detail: truncateDetail(
          JSON.stringify({
            id: container.id,
            name: container.name,
            image: container.image,
            project: container.project,
            service: container.service,
            health: container.health,
            ports: container.ports
          })
        )
      })
    } catch (error) {
      evidence.push(failedEvidence('container', '容器状态', 'docker', error))
    }

    if (container) {
      try {
        inspect = await inspectDockerContainer(client, container.id)
        evidence.push({
          id: 'inspect',
          title: '容器详情',
          source: 'docker',
          status: 'ok',
          collectedAt: new Date().toISOString(),
          summary: `重启 ${inspect.restartCount ?? '未知'} 次 · 退出码 ${inspect.exitCode ?? '未知'} · 挂载 ${inspect.mounts.length} 项`,
          detail: truncateDetail(
            JSON.stringify({ restartCount: inspect.restartCount, exitCode: inspect.exitCode, mounts: inspect.mounts })
          )
        })
      } catch (error) {
        evidence.push(failedEvidence('inspect', '容器详情', 'docker', error))
      }

      try {
        const logs = await readDockerContainerLogs(client, container.id, LOG_TAIL)
        const end = Date.now()
        const logAnalysis = analyzeFaultLogs(logs.text, logs.truncated, end)
        const masked = safeText(logs.text)
        const detail = truncateDetail(masked)
        evidence.push({
          id: 'logs',
          title: '容器日志',
          source: 'docker',
          status: 'ok',
          collectedAt: new Date(end).toISOString(),
          summary: '最多 ' + LOG_TAIL + ' 行' + (logs.truncated || detail !== masked ? '（片段已截断）' : '') +
            (logAnalysis ? '' : ' · 日志分析不可用'),
          detail, logAnalysis
        })
      } catch (error) {
        evidence.push(failedEvidence('logs', '容器日志', 'docker', error))
      }
    }

    try {
      metrics = await readSshMetrics(client)
      evidence.push({
        id: 'metrics',
        title: '主机指标',
        source: 'ssh-metrics',
        status: 'ok',
        collectedAt: new Date().toISOString(),
        summary: '内存已用 ' + displayPercent(hostIndicators(metrics).memoryPercent, 0) +
          ' · 可用 ' + displayPercent(hostPercent(metrics.memoryAvailable, metrics.memoryTotal)),
        detail: truncateDetail(JSON.stringify(metrics))
      })
    } catch (error) {
      evidence.push(failedEvidence('metrics', '主机指标', 'ssh-metrics', error))
    }

    if (options.runDiagnosisPlaybook === true && container) {
      try {
        const report = await diagnoseCollectedHost(connection, client, metrics)
        evidence.push(hostCheckEvidence(report))
      } catch (error) {
        evidence.push(failedEvidence('diagnosis', '诊断剧本', 'diagnosis', error))
      }
    }
  } finally {
    client.end()
  }

  // 近期部署：本地历史，不影响远程状态
  try {
    const records = await listDeployRecords(200)
    const cutoff = Date.now() - RECENT_DEPLOY_WINDOW_MS
    const recent = records.filter(
      (record) =>
        record.connectionId === connection.id &&
        (!container?.project || record.project === container.project) &&
        Date.parse(record.startedAt ?? '') >= cutoff
    )
    recentDeploys = recent.length
    evidence.push({
      id: 'deploy',
      title: '近期部署',
      source: 'deploy',
      status: 'ok',
      collectedAt: new Date().toISOString(),
      summary: `近 30 分钟 ${recent.length} 次部署`,
      detail: truncateDetail(
        JSON.stringify(
          recent.map((record) => ({
            id: record.id,
            project: record.project,
            version: record.version,
            status: record.status,
            startedAt: record.startedAt
          }))
        )
      )
    })
  } catch (error) {
    evidence.push(failedEvidence('deploy', '近期部署', 'deploy', error))
  }

  return { container, inspect, metrics, evidence, recentDeploys }
}

function diskInfo(metrics: SshMetrics | null): { free: number | null; percent: number | null } {
  const percent = hostPercent(metrics?.diskUsed, metrics?.diskTotal)
  if (!metrics || metrics.diskTotal === null || metrics.diskUsed === null || percent === null) {
    return { free: null, percent: null }
  }
  return {
    free: Math.max(0, metrics.diskTotal - metrics.diskUsed),
    percent
  }
}

/** 采集证据并做确定性判定；采集失败不阻断判定，但形成证据缺口。 */
export async function diagnoseFaultEvent(input: FaultDiagnoseInput): Promise<FaultEventDetail> {
  const event = await mutate(async () => {
    const event = await getFaultEventDetail(input?.eventId)
    if (event.status !== 'open') {
      throw new Error(`当前状态为 ${event.status}，不能重新诊断`)
    }
    assertFaultTransition(event.status, 'diagnosing')
    event.status = 'diagnosing'
    event.timeline = upsertFaultTimeline(event.timeline, 'diagnose', {
      status: 'running',
      startedAt: new Date().toISOString()
    })
    await saveAndEmit(event)
    return event
  })
  const finish = async () => (await whileStatus(event.id, 'diagnosing', () => saveAndEmit(event))) ?? getFaultEventDetail(event.id)

  let bundle: EvidenceBundle
  try {
    const resolved = await resolveSshTarget(event.connectionId)
    bundle = await collectEvidence(resolved, event.targetContainerId, input)
  } catch (error) {
    const message = errorMessage(error)
    event.evidence = [failedEvidence('container', '容器状态', 'docker', error)]
    event.findings = []
    event.conclusion = `无法连接目标主机：${message}`
    event.severity = 'critical'
    event.status = 'failed'
    event.handover = '连接失败，无法采集证据，请检查网络与凭据后重新发起诊断。'
    event.timeline = upsertFaultTimeline(event.timeline, 'diagnose', {
      status: 'failed',
      finishedAt: new Date().toISOString(),
      detail: message
    })
    return finish()
  }

  const policy = await currentPolicy(event.connectionId)
  const container = bundle.container
  if (!container) {
    event.evidence = bundle.evidence
    event.findings = []
    event.conclusion = '目标容器不存在或已被删除，无法继续处理'
    event.severity = 'critical'
    event.status = 'failed'
    event.handover = '请刷新容器列表，确认目标容器后重新发起。'
    event.timeline = upsertFaultTimeline(event.timeline, 'diagnose', {
      status: 'succeeded',
      finishedAt: new Date().toISOString(),
      detail: '容器不存在'
    })
    return finish()
  }

  const disk = diskInfo(bundle.metrics)
  const hasHealthSignal =
    Boolean(bundle.inspect?.hasHealthcheck) ||
    container.health !== 'none' ||
    (policy?.health.type === 'http' && Boolean(policy.health.url))
  const failures = evidenceFailureCount(bundle.evidence)
  const result = evaluateFaultFindings({
    container: {
      state: container.state,
      status: container.status,
      restartCount: bundle.inspect?.restartCount ?? null,
      exitCode: bundle.inspect?.exitCode ?? null
    },
    metrics: bundle.metrics,
    diskFreeBytes: disk.free,
    diskUsePercent: disk.percent,
    recentDeploys: bundle.recentDeploys,
    hasHealthSignal,
    evidenceFailures: failures,
    stateful:
      looksStatefulImage(container.image) || (bundle.inspect?.mounts.length ?? 0) > 0,
    evidenceIds: { container: 'container', logs: 'logs', metrics: 'metrics', deploy: 'deploy' }
  })

  event.evidence = bundle.evidence
  event.findings = result.findings
  event.conclusion = result.conclusion
  event.severity = result.severity
  event.status = 'waiting-confirm'
  event.verification = verificationDefaults(policy)
  event.timeline = upsertFaultTimeline(event.timeline, 'diagnose', {
    status: failures > 0 ? 'failed' : 'succeeded',
    finishedAt: new Date().toISOString(),
    detail: failures > 0 ? `${failures} 项证据采集失败` : '证据采集完成'
  })
  event.timeline = upsertFaultTimeline(event.timeline, 'decide', {
    status: 'succeeded',
    startedAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    detail: result.conclusion
  })
  return finish()
}

/* -------------------------------- 恢复 -------------------------------- */

const STATEFUL_FINDING = 'stateful-risk'
const MISSING_HEALTH_FINDING = 'missing-health-signal'

function eventHasFinding(event: FaultEventDetail, id: string): boolean {
  return event.findings.some((item) => item.id === id)
}

function autoDenial(event: FaultEventDetail, policy: StoredFaultPolicy | null): string | null {
  if (event.source !== 'monitor' && event.source !== 'inspection') return '此来源必须人工确认'
  if (!policy || policy.id !== event.policyId || policy.env !== event.env ||
      !policyAllowsAutoRecover(policy, event.targetContainerId, event.env)) return '策略未允许自动恢复'
  if (eventHasFinding(event, STATEFUL_FINDING)) return '疑似有状态容器，禁止自动恢复'
  const required = ['container', 'inspect', 'logs', 'metrics', 'deploy']
  if (eventHasFinding(event, MISSING_HEALTH_FINDING) || evidenceFailureCount(event.evidence) ||
      required.some(id => !event.evidence.some(item => item.id === id && item.status === 'ok'))) {
    return '证据不足，请人工核对'
  }
  return null
}

async function assertRecoveryAllowed(
  event: FaultEventDetail,
  policy: StoredFaultPolicy | null
): Promise<StoredFaultPolicy> {
  if (!policy || policy.enabled !== true) {
    throw new Error('请先在故障处理策略中启用该连接的健康观察')
  }
  if (policy.env !== event.env || policy.connectionName !== event.connectionName ||
      !policy.targets.some(item => item.containerId === event.targetContainerId &&
        item.containerName === event.targetContainerName)) {
    throw new Error('目标容器不在策略范围内，拒绝恢复')
  }
  if (!validRecoveryQuota(policy)) throw new Error('恢复额度记录异常，请人工核对策略')
  const cooldown = faultCooldownUntil(policy)
  if (cooldown) {
    throw new Error(`恢复冷却中，请在 ${cooldown.toLocaleString()} 后重试`)
  }
  if (faultPolicyRemainingToday(policy) <= 0) {
    throw new Error('今日恢复次数已用完，请人工接管或调整策略')
  }
  return policy
}

export async function prepareFaultRecovery(input: {
  eventId: string
}): Promise<FaultRecoveryPreview> {
  return prepareRecovery(input?.eventId, false)
}

async function prepareRecovery(eventId: string, automatic: boolean): Promise<FaultRecoveryPreview> {
  const event = await getFaultEventDetail(eventId)
  if (event.status !== 'waiting-confirm') {
    throw new Error(`当前状态为 ${event.status}，不能生成恢复预览`)
  }

  const stored = await currentPolicy(event.connectionId)
  const denial = automatic && autoDenial(event, stored)
  if (denial) throw new Error(denial)
  const policy = await assertRecoveryAllowed(event, stored)
  const warnings: string[] = []
  if (eventHasFinding(event, STATEFUL_FINDING)) {
    warnings.push('容器疑似有状态服务，重启前请确认数据与依赖安全')
  }
  if (eventHasFinding(event, MISSING_HEALTH_FINDING)) {
    warnings.push('缺少健康信号，恢复后无法自动验证服务状态')
  }

  // 复用 045 的容器动作预览：对象复核、状态校验与生产确认都在底层重做
  const dockerPreview = await prepareDockerAction(
    { connectionId: event.connectionId, containerId: event.targetContainerId, action: 'restart' },
    { origin: 'ui' }
  )

  if (dockerPreview.containerId !== event.targetContainerId ||
      dockerPreview.containerName !== event.targetContainerName ||
      dockerPreview.connectionId !== event.connectionId || dockerPreview.env !== event.env ||
      dockerPreview.connectionName !== event.connectionName) throw new Error('目标已变化，请重新诊断')
  const plan: NonNullable<FaultEventDetail['plan']> = {
    action: 'restart',
    containerId: dockerPreview.containerId,
    containerName: dockerPreview.containerName,
    policyId: policy.id,
    attempt: 1,
    remainingToday: faultPolicyRemainingToday(policy),
    cooldownUntil: null,
    warnings
  }
  const evidenceHash = computeFaultEvidenceHash(event, plan)
  const previewId = randomUUID()
  const expiresAtMs = Math.min(Date.parse(dockerPreview.expiresAt), Date.now() + FAULT_PREVIEW_TTL_MS)
  if (!Number.isFinite(expiresAtMs)) throw new Error('容器动作预览有效期异常')
  const saved = await whileStatus(event.id, 'waiting-confirm', async latest => {
    if (computeFaultEvidenceHash(latest, plan) !== evidenceHash) throw new Error('事件证据已变化')
    latest.plan = plan
    latest.timeline = upsertFaultTimeline(latest.timeline, 'recover', {
      status: 'pending', detail: automatic ? '正在复核预授权' : '等待确认恢复'
    })
    await saveAndEmit(latest)
    for (const [id, preview] of pendingPreviews) {
      if (preview.expiresAtMs <= Date.now()) pendingPreviews.delete(id)
    }
    pendingPreviews.set(previewId, {
      previewId, eventId, dockerPreviewId: dockerPreview.previewId,
      evidenceHash, expiresAtMs, plan, automatic, policySnapshot: JSON.stringify(policy)
    })
    return true
  })
  if (!saved) throw new Error('事件状态已变化，请刷新')

  return {
    previewId,
    expiresAt: new Date(expiresAtMs).toISOString(),
    connectionId: event.connectionId,
    connectionName: event.connectionName,
    env: event.env,
    eventId: event.id,
    plan,
    evidenceHash
  }
}

async function auditRecovery(
  event: FaultEventDetail,
  policy: StoredFaultPolicy,
  auto: boolean,
  error: unknown
): Promise<void> {
  await appendAiAudit({
    at: new Date().toISOString(),
    source: 'user',
    tool: 'ops_fault_recover',
    connectionId: event.connectionId,
    status: error ? 'error' : 'ok',
    durationMs: 0,
    args: JSON.stringify({
      connectionName: event.connectionName,
      env: event.env,
      eventId: event.id,
      policyId: policy.id,
      containerId: event.targetContainerId.slice(0, 12),
      containerName: event.targetContainerName,
      action: 'restart',
      auto
    }),
    ...(error ? { error: errorMessage(error) } : {}),
    approval: auto ? 'not_required' : 'allowed',
    confirmedBy: auto ? '策略自动执行' : '用户'
  })
}

/** 先持久化执行意图，再占用额度。两者都完成后才能提交远端动作。 */
async function reserveRecovery(input: FaultRecoverInput, automatic: boolean) {
  return mutate(async () => {
    if (!input.previewId) throw new Error('请先生成恢复预览')
    const pending = pendingPreviews.get(input.previewId)
    if (!pending) throw new Error('恢复预览不存在或已执行，请重新生成')
    if (pending.eventId !== input.eventId || pending.automatic !== automatic) {
      throw new Error('恢复预览与事件或授权路径不匹配')
    }
    pendingPreviews.delete(input.previewId)
    const event = await getFaultEventDetail(input.eventId)
    if (event.status !== 'waiting-confirm') throw new Error('当前事件状态不能执行恢复')
    if (computeFaultEvidenceHash(event, event.plan) !== pending.evidenceHash) {
      throw new Error('事件证据已变化，请重新生成恢复预览')
    }
    const policy = await assertRecoveryAllowed(event, await currentPolicy(event.connectionId))
    if (JSON.stringify(policy) !== pending.policySnapshot) throw new Error('策略已变化，请重新生成预览')
    if (automatic) {
      const denial = autoDenial(event, policy)
      if (denial) throw new Error(denial)
    } else {
      if (input.requireConfirm !== true) throw new Error('请先确认恢复操作')
      if (event.env === 'prod' && input.confirmedName !== event.connectionName) {
        throw new Error('生产连接需输入连接名确认')
      }
    }
    if (Date.now() >= pending.expiresAtMs) throw new Error('恢复预览已过期，请重新生成')
    assertFaultTransition(event.status, 'recovering')
    event.status = 'recovering'
    event.approvalId = input.approvalId ?? null
    event.autoRecovered = automatic
    event.handover = null
    event.timeline = upsertFaultTimeline(event.timeline, 'recover', {
      status: 'running', startedAt: new Date().toISOString(),
      detail: automatic ? '策略预授权，准备提交重启' : '用户确认，准备提交重启'
    })
    await saveAndEmit(event)
    try {
      await updateStoredFaultPolicy(markPolicyTriggered(policy))
    } catch {
      event.autoRecovered = false
      await failAction(event, '无法保存恢复额度，未提交重启，请检查本地存储后人工核对。')
      throw new Error('无法保存恢复额度，未提交重启')
    }
    return { event, policy, pending }
  })
}

async function failAction(event: FaultEventDetail, reason: string) {
  const now = new Date().toISOString()
  event.status = 'failed'
  event.handover = reason
  event.timeline = upsertFaultTimeline(event.timeline, 'recover', {
    status: 'failed', finishedAt: now, detail: reason
  })
  event.timeline = upsertFaultTimeline(event.timeline, 'result', {
    status: 'failed', startedAt: now, finishedAt: now, detail: reason
  })
  await saveAndEmit(event)
}

export async function executeFaultRecovery(input: FaultRecoverInput) {
  if (!input || typeof input !== 'object') throw new Error('执行参数无效')
  return submitRecovery(input, false)
}

async function submitRecovery(input: FaultRecoverInput, automatic: boolean) {
  const { event, policy, pending } = await reserveRecovery(input, automatic)
  const confirmedName = automatic && event.env === 'prod' ? event.connectionName : input.confirmedName
  let succeeded = false
  try {
    const result = await executeDockerAction({
      previewId: pending.dockerPreviewId,
      ...(input.approvalId ? { approvalId: input.approvalId } : {}),
      ...(confirmedName ? { confirmedName } : {})
    })
    succeeded = result.ok
  } catch {
    // 远端可能已经执行，不能返还额度或重试，也不向界面暴露底层错误。
  }
  const failure = '恢复执行失败或结果未知，已计入本次尝试。请人工核对容器状态。'
  await auditRecovery(event, policy, automatic, succeeded ? null : new Error(failure))
    .catch(() => console.error('故障恢复审计写入失败'))
  const result = await whileStatus(event.id, 'recovering', async latest => {
    if (!succeeded) {
      await failAction(latest, failure)
      return { ok: false, message: failure }
    }
    const now = new Date().toISOString()
    latest.status = 'verifying'
    latest.verification = { ...verificationDefaults(policy), detail: '重启完成，开始观察' }
    latest.timeline = upsertFaultTimeline(latest.timeline, 'recover', {
      status: 'succeeded', finishedAt: now, detail: '容器已重启，已计次'
    })
    latest.timeline = upsertFaultTimeline(latest.timeline, 'verify', {
      status: 'running', startedAt: now, detail: '观察窗口 ' + policy.health.windowSec + ' 秒'
    })
    await saveAndEmit(latest)
    return { ok: true, message: '容器已重启，正在验证服务状态' }
  })
  if (!result) return { ok: false, message: '事件已停止，请人工核对已提交的重启动作' }
  if (result.ok) {
    void verifyFaultEvent(event.id, policy).catch(() => console.error('恢复验证状态保存失败，请人工核对'))
  }
  return result
}

export async function autoRecoverFaultEvent(eventId: string): Promise<{ started: boolean; message: string }> {
  try {
    const preview = await prepareRecovery(eventId, true)
    const result = await submitRecovery({ eventId, previewId: preview.previewId, requireConfirm: false }, true)
    return { started: result.ok, message: result.message }
  } catch (error) {
    const message = errorMessage(error)
    const reason = /^(策略未允许|此来源|证据不足|疑似有状态|恢复冷却中|今日恢复次数|策略已变化|事件证据已变化)/.test(message)
      ? message : '自动恢复未能确认执行状态'
    await whileStatus(eventId, 'waiting-confirm', async event => {
      event.handover = reason + '，请人工核对。'
      event.timeline = upsertFaultTimeline(event.timeline, 'recover', { status: 'pending', detail: event.handover })
      await saveAndEmit(event)
    })
    return { started: false, message: reason }
  }
}

/* -------------------------------- 验证 -------------------------------- */

/** 观察任务与验证共用的健康探测。 */
export async function probePolicyTarget(
  policy: StoredFaultPolicy,
  containerId: string
): Promise<{ ok: boolean; detail: string; unavailable?: boolean }> {
  const { target } = await resolveSshTarget(policy.connectionId)
  const client = await connectSshClient(target)
  try {
    if (policy.health.type === 'http' && policy.health.url) {
      const code = await probeHttpHealth(client, policy.health.url)
      if (code === null) return { ok: false, detail: 'HTTP 探针无响应', unavailable: true }
      return { ok: code >= 200 && code < 400, detail: `HTTP ${code}` }
    }
    const containers = await listDockerContainers(client)
    const container = matchContainer(containers, containerId)
    const sample = containerFacts(container)
    if (!sample.running) {
      return { ok: false, detail: `容器状态 ${container.state}` }
    }
    // 启动中不算恢复；无 healthcheck 也不能当健康，避免误判
    if (container.health === 'starting') {
      return { ok: false, detail: '容器健康检查启动中' }
    }
    if (container.health === 'unhealthy') {
      return { ok: false, detail: '容器健康状态 unhealthy' }
    }
    if (container.health === 'none') {
      return { ok: false, detail: '容器没有 healthcheck，无法确认恢复', unavailable: true }
    }
    if (!sample.healthy) {
      return { ok: false, detail: '无法识别容器健康状态', unavailable: true }
    }
    return { ok: true, detail: '容器健康 healthy' }
  } finally {
    client.end()
  }
}

/** 超过截止点后忽略底层尚未结束的探测。只读连接由原探测器负责关闭。 */
async function boundedProbe(policy: StoredFaultPolicy, containerId: string, deadline: number) {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const timeout = new Promise<null>(resolve => {
      timer = setTimeout(() => resolve(null), Math.max(0, deadline - Date.now()))
    })
    const probe = await Promise.race([probePolicyTarget(policy, containerId), timeout])
    if (probe && Date.now() < deadline) return probe
  } catch {
    return { ok: false, detail: '探测不可用，请核对连接和权限', unavailable: true }
  } finally {
    clearTimeout(timer)
  }
  return { ok: false, detail: '探测超出观察窗口，未采用迟到结果', unavailable: true }
}

async function verifyFaultEvent(eventId: string, policy: StoredFaultPolicy): Promise<void> {
  const deadline = Date.now() + policy.health.windowSec * 1000
  const interval = Math.max(1, policy.health.pollSec) * 1000
  let observed = false
  while (Date.now() < deadline) {
    const current = await getFaultEvent(eventId)
    if (!current || current.status !== 'verifying') return
    const probe = await boundedProbe(policy, current.targetContainerId, deadline)
    const at = new Date().toISOString()
    if (!probe.unavailable) observed = true
    const proceed = await whileStatus(eventId, 'verifying', async latest => {
      latest.verification = {
        ...latest.verification, attempts: latest.verification.attempts + 1,
        lastProbeAt: at, detail: probe.detail
      }
      if (probe.ok) {
        latest.status = 'recovered'
        latest.handover = null
        latest.verification.result = 'recovered'
        latest.timeline = upsertFaultTimeline(latest.timeline, 'verify', {
          status: 'succeeded', finishedAt: at, detail: probe.detail
        })
        latest.timeline = upsertFaultTimeline(latest.timeline, 'result', {
          status: 'succeeded', startedAt: at, finishedAt: at, detail: '已恢复'
        })
      }
      await saveAndEmit(latest)
      return !probe.ok
    })
    if (!proceed) return
    const remaining = deadline - Date.now()
    if (remaining > 0) await delay(Math.min(interval, remaining))
  }

  await whileStatus(eventId, 'verifying', async latest => {
    latest.verification.result = observed ? 'not-recovered' : 'uncertain'
    latest.status = 'failed'
    latest.handover = observed
      ? '观察窗口内未通过健康检查，请人工接管并检查容器日志。'
      : '无法完成健康检查，恢复结果不确定，请人工核对容器状态。'
    const at = new Date().toISOString()
    latest.timeline = upsertFaultTimeline(latest.timeline, 'verify', {
      status: 'failed', finishedAt: at, detail: latest.verification.detail
    })
    latest.timeline = upsertFaultTimeline(latest.timeline, 'result', {
      status: 'failed', startedAt: at, finishedAt: at, detail: latest.handover
    })
    await saveAndEmit(latest)
  })
}

/* -------------------------------- 停止 -------------------------------- */

export async function stopFaultEvent(input: { eventId: string; reason: string }, expected?: FaultEventDetail): Promise<void> {
  return mutate(async () => {
    const event = await getFaultEventDetail(input?.eventId)
    if (expected && JSON.stringify(expected) !== JSON.stringify(event)) throw Error('事件已变化')
    if (isTerminalFaultStatus(event.status)) throw new Error('事件已结束，不能再次停止')
    const reason = typeof input.reason === 'string' ? input.reason.trim().slice(0, 300) : ''
    if (event.status === 'verifying' || event.status === 'recovering') {
      event.verification = { ...event.verification, result: 'stopped', detail: '已停止跟踪，请人工核对远端状态' }
    }
    event.status = 'stopped'
    event.handover = reason || '用户主动停止，转人工处理'
    event.timeline = event.timeline.map((step) =>
      step.status === 'running'
        ? { ...step, status: 'skipped' as const, finishedAt: new Date().toISOString(), detail: '已停止' }
        : step
    )
    event.timeline = upsertFaultTimeline(event.timeline, 'result', {
      status: 'skipped',
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      detail: event.handover
    })
    await saveAndEmit(event)
  })
}

/* -------------------------------- 策略 -------------------------------- */

export async function listFaultPolicies(): Promise<FaultPolicy[]> {
  return listStoredPublicPolicies()
}

/** 观察任务用：返回启用中的内部策略（含计数日期）。 */
export async function listMonitoredPolicies(): Promise<StoredFaultPolicy[]> {
  return (await listStoredFaultPolicies()).filter((policy) => policy.enabled)
}

async function validatePolicyTargets(
  connectionId: string,
  input: NormalizedFaultPolicyInput,
  expectedRevision?:string
): Promise<void> {
  if (!input.enabled) return
  const { target } = await resolveSshTarget(connectionId,expectedRevision)
  const client = await connectSshClient(target)
  try {
    const containers = await listDockerContainers(client)
    for (const item of input.targets) {
      const container = matchContainer(containers, item.containerId)
      if (container.name !== item.containerName) {
        throw new Error(`目标容器 ${item.containerName} 名称已变化，请刷新后重新选择`)
      }
      // 停止的容器 Status 文本不含健康信息，必须看配置层是否声明 healthcheck
      const inspect = await inspectDockerContainer(client, container.id)
      if (input.health.type === 'compose' && !inspect.hasHealthcheck) {
        throw new Error(
          `容器 ${container.name} 未配置 healthcheck，请改用 HTTP 探针或先在容器中配置健康检查`
        )
      }
      if (input.autoRecover) {
        if (looksStatefulImage(container.image) || inspect.mounts.length > 0) {
          throw new Error(`容器 ${container.name} 疑似有状态服务，不能启用自动恢复`)
        }
      }
    }
  } finally {
    client.end()
  }
}

export async function saveFaultPolicy(input: FaultPolicyInput, guard?: {revision?:string; connectionRevision:string; check:()=>void}): Promise<FaultPolicy> {
  const normalized = assertFaultPolicyInput(input)
  const { connection } = await resolveSshTarget(normalized.connectionId,guard?.connectionRevision)

  // 生产连接保存策略必须输入连接名；主进程逐字比对
  if (connection.env === 'prod' && normalized.confirmedName !== connection.name) {
    throw new Error('生产连接需输入连接名确认')
  }

  const before = await currentPolicy(connection.id)
  if (guard && guard.revision !== before?.updatedAt) throw Error('策略已变化')
  await validatePolicyTargets(connection.id, normalized,guard?.connectionRevision)

  return mutate(async () => {
    const existing = await currentPolicy(connection.id)
    if (before?.id !== existing?.id || before?.updatedAt !== existing?.updatedAt) {
      throw new Error('策略在校验期间已变化，请刷新后再保存')
    }
    const now = new Date(Math.max(Date.now(), (Date.parse(existing?.updatedAt ?? '') || 0) + 1)).toISOString()
    const base = existing
      ? normalizePolicyCounter(existing)
      : {
          id: randomUUID(),
          usedToday: 0,
          counterDate: now.slice(0, 10),
          lastTriggeredAt: null
        }

    const stored: StoredFaultPolicy = {
      id: base.id,
      connectionId: connection.id,
      connectionName: connection.name,
      env: connection.env,
      enabled: normalized.enabled,
      targets: normalized.targets,
      health: normalized.health,
      autoRecover: normalized.autoRecover,
      cooldownMin: normalized.cooldownMin,
      maxPerDay: normalized.maxPerDay,
      prodAutoConfirmedAt:
        connection.env === 'prod' && normalized.autoRecover
          ? (existing?.prodAutoConfirmedAt ?? now)
          : null,
      lastTriggeredAt: base.lastTriggeredAt,
      usedToday: base.usedToday,
      updatedAt: now,
      counterDate: base.counterDate
    }

    guard?.check()
    await saveStoredPolicy(stored)
    const { counterDate: _counterDate, ...policy } = stored
    return policy
  })
}

export async function removeFaultPolicy(policyId: string): Promise<void> {
  const id = typeof policyId === 'string' ? policyId.trim() : ''
  if (!id) throw new Error('策略 ID 不能为空')
  await mutate(() => removeStoredPolicy(id))
}

/** 供观察任务读取单条策略。 */
export async function getStoredPolicyByConnection(
  connectionId: string
): Promise<StoredFaultPolicy | null> {
  return getStoredFaultPolicyByConnection(connectionId)
}
