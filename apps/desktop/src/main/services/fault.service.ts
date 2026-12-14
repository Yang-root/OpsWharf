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
import { runDiagnosis } from './diagnosis.service'
import { executeDockerAction, prepareDockerAction } from './docker.service'
import { resolveSshTarget } from './ssh.service'
import type { StoredConnection } from '../models/connection.repository'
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
  evidenceHash: string
  expiresAtMs: number
  plan: NonNullable<FaultEventDetail['plan']>
}

const pendingPreviews = new Map<string, PendingFaultPreview>()
const eventListeners = new Set<(event: FaultEventSummary) => void>()
const recoveringEvents = new Set<string>()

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
    error: message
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

  // 同目标未结束事件只更新，不重复建立
  const active = (await listStoredFaultEvents({ connectionId, limit: 200 })).find(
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
  connection: StoredConnection,
  containerId: string,
  options: FaultDiagnoseInput
): Promise<EvidenceBundle> {
  const evidence: FaultEvidenceItem[] = []
  const target = await resolveSshTarget(connection.id)
  const client = await connectSshClient(target.target)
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
        evidence.push({
          id: 'logs',
          title: '容器日志',
          source: 'docker',
          status: 'ok',
          collectedAt: new Date().toISOString(),
          summary: `最近 ${LOG_TAIL} 行${logs.truncated ? '（已截断）' : ''}`,
          detail: truncateDetail(logs.text)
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
        summary:
          metrics.memoryTotal && metrics.memoryUsed !== null
            ? `内存已用 ${Math.round((metrics.memoryUsed / metrics.memoryTotal) * 100)}%`
            : '指标已采集',
        detail: truncateDetail(JSON.stringify(metrics))
      })
    } catch (error) {
      evidence.push(failedEvidence('metrics', '主机指标', 'ssh-metrics', error))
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

  if (options.runDiagnosisPlaybook) {
    try {
      const report = await runDiagnosis({ playbookId: 'host-resource', sshConnectionId: connection.id })
      evidence.push({
        id: 'diagnosis',
        title: '诊断剧本',
        source: 'diagnosis',
        status: 'ok',
        collectedAt: new Date().toISOString(),
        summary: report.conclusion,
        detail: truncateDetail(
          JSON.stringify({
            steps: report.steps.map((step) => ({ title: step.title, status: step.status, summary: step.summary })),
            findings: report.findings.map((item) => ({ severity: item.severity, title: item.title }))
          })
        )
      })
    } catch (error) {
      evidence.push(failedEvidence('diagnosis', '诊断剧本', 'diagnosis', error))
    }
  }

  return { container, inspect, metrics, evidence, recentDeploys }
}

function diskInfo(metrics: SshMetrics | null): { free: number | null; percent: number | null } {
  if (!metrics || metrics.diskTotal === null || metrics.diskUsed === null || metrics.diskTotal <= 0) {
    return { free: null, percent: null }
  }
  return {
    free: Math.max(0, metrics.diskTotal - metrics.diskUsed),
    percent: (metrics.diskUsed / metrics.diskTotal) * 100
  }
}

/** 采集证据并做确定性判定；采集失败不阻断判定，但形成证据缺口。 */
export async function diagnoseFaultEvent(input: FaultDiagnoseInput): Promise<FaultEventDetail> {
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

  let bundle: EvidenceBundle
  try {
    const resolved = await resolveSshTarget(event.connectionId)
    bundle = await collectEvidence(resolved.connection, event.targetContainerId, input)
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
    return saveAndEmit(event)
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
    return saveAndEmit(event)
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
  return saveAndEmit(event)
}

/* -------------------------------- 恢复 -------------------------------- */

const STATEFUL_FINDING = 'stateful-risk'
const MISSING_HEALTH_FINDING = 'missing-health-signal'

function eventHasFinding(event: FaultEventDetail, id: string): boolean {
  return event.findings.some((item) => item.id === id)
}

async function assertRecoveryAllowed(
  event: FaultEventDetail,
  policy: StoredFaultPolicy | null
): Promise<StoredFaultPolicy> {
  if (!policy || !policy.enabled) {
    throw new Error('请先在故障处理策略中启用该连接的健康观察')
  }
  if (!policy.targets.some((item) => item.containerId === event.targetContainerId)) {
    throw new Error('目标容器不在策略范围内，拒绝恢复')
  }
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
  const event = await getFaultEventDetail(input?.eventId)
  if (event.status !== 'waiting-confirm') {
    throw new Error(`当前状态为 ${event.status}，不能生成恢复预览`)
  }

  const policy = await assertRecoveryAllowed(event, await currentPolicy(event.connectionId))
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
  const expiresAtMs = Date.now() + FAULT_PREVIEW_TTL_MS
  pendingPreviews.set(previewId, {
    previewId,
    eventId: event.id,
    dockerPreviewId: dockerPreview.previewId,
    evidenceHash,
    expiresAtMs,
    plan
  })

  event.plan = plan
  event.timeline = upsertFaultTimeline(event.timeline, 'recover', {
    status: 'pending',
    detail: '等待确认恢复'
  })
  await saveAndEmit(event)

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

async function startRecovery(
  event: FaultEventDetail,
  pending: PendingFaultPreview,
  confirmedName: string | undefined,
  approvalId: string | undefined,
  auto: boolean
): Promise<{ ok: boolean; message: string }> {
  const policy = await assertRecoveryAllowed(event, await currentPolicy(event.connectionId))
  if (recoveringEvents.has(event.id)) throw new Error('该事件正在恢复中')
  recoveringEvents.add(event.id)

  assertFaultTransition(event.status, 'recovering')
  event.status = 'recovering'
  event.approvalId = approvalId ?? null
  event.autoRecovered = auto
  event.timeline = upsertFaultTimeline(event.timeline, 'recover', {
    status: 'running',
    startedAt: new Date().toISOString(),
    detail: auto ? '由策略自动执行' : '用户确认执行'
  })
  await saveAndEmit(event)

  try {
    const result = await executeDockerAction({
      previewId: pending.dockerPreviewId,
      ...(approvalId ? { approvalId } : {}),
      ...(confirmedName ? { confirmedName } : {})
    })
    if (!result.ok) throw new Error(result.message || '容器重启失败')

    const triggered = markPolicyTriggered(policy)
    await updateStoredFaultPolicy(triggered)
    await auditRecovery(event, policy, auto, null)
  } catch (error) {
    await auditRecovery(event, policy, auto, error).catch(() => {})
    event.status = 'failed'
    event.handover = `恢复执行失败：${errorMessage(error)}。请人工核对容器状态。`
    event.timeline = upsertFaultTimeline(event.timeline, 'recover', {
      status: 'failed',
      finishedAt: new Date().toISOString(),
      detail: errorMessage(error)
    })
    event.timeline = upsertFaultTimeline(event.timeline, 'result', {
      status: 'failed',
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      detail: '恢复执行失败'
    })
    recoveringEvents.delete(event.id)
    await saveAndEmit(event)
    return { ok: false, message: event.handover ?? '恢复执行失败' }
  }

  event.status = 'verifying'
  event.verification = {
    windowMs: policy.health.windowSec * 1000,
    intervalMs: policy.health.pollSec * 1000,
    attempts: 0,
    lastProbeAt: null,
    result: null,
    detail: '重启完成，开始观察'
  }
  event.timeline = upsertFaultTimeline(event.timeline, 'recover', {
    status: 'succeeded',
    finishedAt: new Date().toISOString(),
    detail: '容器已重启'
  })
  event.timeline = upsertFaultTimeline(event.timeline, 'verify', {
    status: 'running',
    startedAt: new Date().toISOString(),
    detail: `观察窗口 ${policy.health.windowSec} 秒`
  })
  await saveAndEmit(event)

  recoveringEvents.delete(event.id)
  void verifyFaultEvent(event.id, policy)
  return { ok: true, message: '容器已重启，正在验证服务状态' }
}

export async function executeFaultRecovery(
  input: FaultRecoverInput,
  auto = false
): Promise<{ ok: boolean; message: string }> {
  if (!input || typeof input !== 'object') throw new Error('执行参数无效')
  const previewId = typeof input.previewId === 'string' ? input.previewId : ''
  const pending = previewId ? pendingPreviews.get(previewId) : null
  if (!pending) throw new Error('恢复预览不存在或已执行，请重新生成')
  if (pending.eventId !== input.eventId) throw new Error('恢复预览与事件不匹配')
  if (Date.now() > pending.expiresAtMs) {
    pendingPreviews.delete(previewId)
    throw new Error('恢复预览已过期，请重新生成')
  }
  pendingPreviews.delete(previewId)

  const event = await getFaultEventDetail(input.eventId)
  if (event.status !== 'waiting-confirm') {
    throw new Error(`当前状态为 ${event.status}，不能执行恢复`)
  }
  const evidenceHash = computeFaultEvidenceHash(event, event.plan)
  if (evidenceHash !== pending.evidenceHash) {
    throw new Error('事件证据已变化，请重新生成恢复预览')
  }

  return startRecovery(event, pending, input.confirmedName, input.approvalId, auto)
}

/** 策略自动恢复入口：只允许 monitor 事件、无证据缺口与有状态风险。 */
export async function autoRecoverFaultEvent(
  eventId: string
): Promise<{ started: boolean; message: string }> {
  const event = await getFaultEventDetail(eventId)
  if (event.status !== 'waiting-confirm') return { started: false, message: '事件不在待确认状态' }
  const policy = await currentPolicy(event.connectionId)
  if (!policy || !policyAllowsAutoRecover(policy, event.targetContainerId, event.env)) {
    return { started: false, message: '策略未允许自动恢复' }
  }
  if (eventHasFinding(event, STATEFUL_FINDING)) {
    return { started: false, message: '疑似有状态容器，禁止自动恢复' }
  }
  if (eventHasFinding(event, MISSING_HEALTH_FINDING) || evidenceFailureCount(event.evidence) > 0) {
    return { started: false, message: '证据不足，已转人工' }
  }

  const preview = await prepareFaultRecovery({ eventId })
  const pending = pendingPreviews.get(preview.previewId)
  if (!pending) return { started: false, message: '恢复预览生成失败' }
  await executeFaultRecovery(
    {
      eventId,
      previewId: preview.previewId,
      requireConfirm: false,
      ...(event.env === 'prod' ? { confirmedName: event.connectionName } : {})
    },
    true
  )
  return { started: true, message: '已按策略自动恢复' }
}

/* -------------------------------- 验证 -------------------------------- */

/** 观察任务与验证共用的健康探测。 */
export async function probePolicyTarget(
  policy: StoredFaultPolicy,
  containerId: string
): Promise<{ ok: boolean; detail: string }> {
  const { target } = await resolveSshTarget(policy.connectionId)
  const client = await connectSshClient(target)
  try {
    if (policy.health.type === 'http' && policy.health.url) {
      const code = await probeHttpHealth(client, policy.health.url)
      if (code === null) return { ok: false, detail: 'HTTP 探针无响应' }
      return { ok: code >= 200 && code < 400, detail: `HTTP ${code}` }
    }
    const containers = await listDockerContainers(client)
    const container = matchContainer(containers, containerId)
    if (container.state !== 'running') {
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
      return { ok: false, detail: '容器没有 healthcheck，无法确认恢复' }
    }
    return { ok: true, detail: `容器健康 ${container.health}` }
  } finally {
    client.end()
  }
}

async function probeHealth(event: FaultEventDetail, policy: StoredFaultPolicy): Promise<{
  ok: boolean
  detail: string
}> {
  return probePolicyTarget(policy, event.targetContainerId)
}

/** 异步验证：只有观察窗口内健康通过才记 recovered。 */
async function verifyFaultEvent(eventId: string, policy: StoredFaultPolicy): Promise<void> {
  const deadline = Date.now() + policy.health.windowSec * 1000
  const interval = Math.max(1, policy.health.pollSec) * 1000
  let attempts = 0
  let sawSuccessfulProbe = false
  let lastDetail = ''

  while (Date.now() < deadline) {
    const current = await getFaultEvent(eventId)
    if (!current || current.status !== 'verifying') return

    attempts += 1
    let ok = false
    try {
      const probe = await probeHealth(current, policy)
      ok = probe.ok
      lastDetail = probe.detail
      sawSuccessfulProbe = true
    } catch (error) {
      lastDetail = errorMessage(error)
    }

    current.verification = {
      windowMs: policy.health.windowSec * 1000,
      intervalMs: interval,
      attempts,
      lastProbeAt: new Date().toISOString(),
      result: null,
      detail: lastDetail
    }
    await saveAndEmit(current)

    if (ok) {
      const latest = await getFaultEvent(eventId)
      if (!latest || latest.status !== 'verifying') return
      latest.verification = { ...latest.verification, result: 'recovered', detail: lastDetail }
      latest.status = 'recovered'
      latest.handover = null
      latest.timeline = upsertFaultTimeline(latest.timeline, 'verify', {
        status: 'succeeded',
        finishedAt: new Date().toISOString(),
        detail: lastDetail
      })
      latest.timeline = upsertFaultTimeline(latest.timeline, 'result', {
        status: 'succeeded',
        startedAt: new Date().toISOString(),
        finishedAt: new Date().toISOString(),
        detail: '已恢复'
      })
      await saveAndEmit(latest)
      return
    }

    await delay(interval)
  }

  const latest = await getFaultEvent(eventId)
  if (!latest || latest.status !== 'verifying') return
  latest.verification = {
    ...latest.verification,
    attempts,
    result: sawSuccessfulProbe ? 'not-recovered' : 'uncertain',
    detail: lastDetail || '观察窗口结束仍未通过'
  }
  latest.status = 'failed'
  latest.handover = sawSuccessfulProbe
    ? '重启后观察窗口内健康检查未通过，请人工接管并检查容器日志。'
    : '无法完成健康检查，恢复结果不确定，请人工核对容器状态。'
  latest.timeline = upsertFaultTimeline(latest.timeline, 'verify', {
    status: 'failed',
    finishedAt: new Date().toISOString(),
    detail: latest.verification.detail
  })
  latest.timeline = upsertFaultTimeline(latest.timeline, 'result', {
    status: 'failed',
    startedAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    detail: latest.handover
  })
  await saveAndEmit(latest)
}

/* -------------------------------- 停止 -------------------------------- */

export async function stopFaultEvent(input: { eventId: string; reason: string }): Promise<void> {
  const event = await getFaultEventDetail(input?.eventId)
  if (isTerminalFaultStatus(event.status)) throw new Error('事件已结束，不能再次停止')
  const reason = typeof input.reason === 'string' ? input.reason.trim().slice(0, 300) : ''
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
  input: NormalizedFaultPolicyInput
): Promise<void> {
  if (!input.enabled) return
  const { target } = await resolveSshTarget(connectionId)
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

export async function saveFaultPolicy(input: FaultPolicyInput): Promise<FaultPolicy> {
  const normalized = assertFaultPolicyInput(input)
  const { connection } = await resolveSshTarget(normalized.connectionId)

  // 生产连接保存策略必须输入连接名；主进程逐字比对
  if (connection.env === 'prod' && normalized.confirmedName !== connection.name) {
    throw new Error('生产连接需输入连接名确认')
  }

  await validatePolicyTargets(connection.id, normalized)

  const existing = await currentPolicy(connection.id)
  const now = new Date().toISOString()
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

  await saveStoredPolicy(stored)
  const { counterDate: _counterDate, ...policy } = stored
  return policy
}

export async function removeFaultPolicy(policyId: string): Promise<void> {
  const id = typeof policyId === 'string' ? policyId.trim() : ''
  if (!id) throw new Error('策略 ID 不能为空')
  await removeStoredPolicy(id)
}

/** 策略计数在服务重启后仍需保留；启动时只做中断恢复。 */
export async function refreshStoredPolicy(policy: StoredFaultPolicy): Promise<void> {
  await updateStoredFaultPolicy(policy)
}

/** 供观察任务读取单条策略。 */
export async function getStoredPolicyByConnection(
  connectionId: string
): Promise<StoredFaultPolicy | null> {
  return getStoredFaultPolicyByConnection(connectionId)
}
