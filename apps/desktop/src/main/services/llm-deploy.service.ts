import { randomBytes, randomUUID } from 'node:crypto'
import type {
  AiModelInput,
  Environment,
  LlmDeployPlan,
  LlmDeployReceipt,
  LlmDeployRecord,
  LlmLogsSummary,
  LlmNormalizedSpec,
  LlmProbeReport,
  LlmRecoveryInfo,
  LlmRegisterProviderReceipt,
  LlmStopReceipt,
  LlmUninstallReceipt,
  LlmVerifyResult,
  LlmVerifySummary
} from '../../shared/api'
import { invokeLlmHostTemplate } from '../connectors/llm-deploy.connector'
import type { SshTarget } from '../connectors/ssh.connector'
import {
  archiveLlmSpecVersion,
  getLlmDeployRecord,
  listLlmDeployRecords,
  nextLlmDeployVersion,
  readLlmSpecVersion,
  saveLlmDeployRecord
} from '../models/llm-deploy.repository'
import { readAiModelSettings } from '../models/ai-model-settings.store'
import { getSecret, removeSecret, setSecret } from '../models/secret.store'
import {
  assertProviderId,
  findProvider,
  maskSecretPreview,
  normalizeModels
} from '../ai/model-settings'
import { aiModelSettingsService } from './ai-model-settings.service'
import { deployTargetRevision } from './deploy.service'
import { withDeploymentLock } from './deployment-lock'
import {
  assessLlmProbe,
  assertConnectionId,
  assertEndpointMode,
  assertOnlyKeys,
  assertPositiveInt,
  containerNameFor,
  formatLlmPlanApprovalDetail,
  llmSecretId,
  llmSpecHash,
  OLLAMA_PLACEHOLDER_KEY,
  sha256Json,
  validatePlanInput,
  validateProbeParams,
  type ProbeFacts
} from './llm-deploy.model'
import { sshEvidence } from './ssh-evidence'
import { resolveSshTarget } from './ssh.service'
import { closeManagedTunnel, isManagedTunnelActive, openManagedTunnel } from './tunnel.service'

const PLAN_TTL_MS = 5 * 60_000
const MAX_PENDING_PLANS = 32

interface StoredLlmPlan {
  plan: LlmDeployPlan
  spec: LlmNormalizedSpec
  targetRev: string
  rollbackSpec?: LlmNormalizedSpec
}

const pendingPlans = new Map<string, StoredLlmPlan>()

export function clearPendingLlmPlans(): void {
  pendingPlans.clear()
}

/** 纯只读窥视大模型私有计划池：不消费、不续期。 */
export function peekLlmDeployPlan(planId: string, planHash: string): {
  plan: LlmDeployPlan
  targetRev: string
  hasRollback: boolean
} | null {
  const entry = pendingPlans.get(planId)
  if (!entry || entry.plan.planHash !== planHash || entry.plan.expiresAt <= Date.now()) return null
  return {
    plan: structuredClone(entry.plan),
    targetRev: entry.targetRev,
    hasRollback: Boolean(entry.rollbackSpec || entry.plan.rollbackVersion !== undefined)
  }
}

function computePlanHash(entry: Omit<StoredLlmPlan, 'plan'> & { plan: Omit<LlmDeployPlan, 'planHash'> }): string {
  return sha256Json({
    plan: entry.plan,
    spec: entry.spec,
    targetRev: entry.targetRev,
    rollbackSpec: entry.rollbackSpec ?? null
  })
}

function storePlan(entry: Omit<StoredLlmPlan, 'plan'> & { plan: Omit<LlmDeployPlan, 'planHash'> }): LlmDeployPlan {
  const now = Date.now()
  for (const [id, item] of pendingPlans) {
    if (item.plan.expiresAt <= now) pendingPlans.delete(id)
  }
  if (pendingPlans.size >= MAX_PENDING_PLANS) {
    throw new Error('待审批大模型部署计划过多，请稍后重试')
  }
  const planHash = computePlanHash(entry)
  const plan: LlmDeployPlan = { ...entry.plan, planHash }
  pendingPlans.set(plan.planId, { ...entry, plan })
  const timer = setTimeout(() => pendingPlans.delete(plan.planId), PLAN_TTL_MS)
  timer.unref?.()
  return structuredClone(plan)
}

async function resolveTarget(connectionId: string, revision: string) {
  if (!revision) throw new Error('缺少授权连接修订，请重新选择 SSH 任务范围')
  const { connection, target } = await resolveSshTarget(connectionId, revision)
  return {
    connection,
    target,
    targetRev: deployTargetRevision(connection)
  }
}

function parseVerifySummary(data: Record<string, unknown>): { summary: LlmVerifySummary; suspicious: boolean } {
  const raw = (data.verify && typeof data.verify === 'object' ? data.verify : data) as Record<string, unknown>
  let preview: string | null = null
  let suspicious = false
  if (typeof raw.sampleOutputPreview === 'string' && raw.sampleOutputPreview) {
    const clean = sshEvidence(raw.sampleOutputPreview, 128)
    preview = clean.text || null
    suspicious = clean.suspicious
  }
  return {
    suspicious,
    summary: {
      containerRunning: raw.containerRunning === true,
      modelsEndpointOk: raw.modelsEndpointOk === true,
      expectedModelPresent: raw.expectedModelPresent === true,
      inferenceOk: raw.inferenceOk === true,
      latencyMs: typeof raw.latencyMs === 'number' && Number.isFinite(raw.latencyMs) ? raw.latencyMs : null,
      sampleOutputPreview: preview
    }
  }
}

function asProbeFacts(data: Record<string, unknown>): ProbeFacts {
  const host = (data.host ?? {}) as Record<string, unknown>
  const docker = (data.docker ?? {}) as Record<string, unknown>
  const gpu = (data.gpu ?? {}) as Record<string, unknown>
  const toolkit = (data.toolkit ?? {}) as Record<string, unknown>
  const disk = (data.disk ?? {}) as Record<string, unknown>
  const port = (data.port ?? {}) as Record<string, unknown>
  const network = (data.network ?? {}) as Record<string, unknown>
  const offlineDir = (data.offlineDir ?? {}) as Record<string, unknown>
  const tokenFile = (data.tokenFile ?? {}) as Record<string, unknown>
  const devices = Array.isArray(gpu.devices)
    ? gpu.devices
        .filter((d): d is Record<string, unknown> => Boolean(d) && typeof d === 'object')
        .map((d, idx) => ({
          index: typeof d.index === 'number' ? d.index : idx,
          name: typeof d.name === 'string' ? d.name : 'unknown',
          driverVersion: typeof d.driverVersion === 'string' ? d.driverVersion : null,
          memoryTotalMiB: typeof d.memoryTotalMiB === 'number' ? d.memoryTotalMiB : null,
          memoryFreeMiB: typeof d.memoryFreeMiB === 'number' ? d.memoryFreeMiB : null
        }))
    : []
  const portState =
    port.state === 'listening' || port.state === 'not_listening' ? port.state : 'unknown'
  return {
    host: {
      os: typeof host.os === 'string' ? host.os : null,
      version: typeof host.version === 'string' ? host.version : null,
      arch: typeof host.arch === 'string' ? host.arch : null,
      kernel: typeof host.kernel === 'string' ? host.kernel : null,
      cpuCount: typeof host.cpuCount === 'number' ? host.cpuCount : null,
      memoryAvailableKiB: typeof host.memoryAvailableKiB === 'number' ? host.memoryAvailableKiB : null,
      homeWritable: typeof host.homeWritable === 'boolean' ? host.homeWritable : null,
      pythonVersion: typeof host.pythonVersion === 'string' ? host.pythonVersion : null
    },
    docker: {
      cliInstalled: typeof docker.cliInstalled === 'boolean' ? docker.cliInstalled : null,
      daemonVersion: typeof docker.daemonVersion === 'string' ? docker.daemonVersion : null,
      nvidiaRuntime: typeof docker.nvidiaRuntime === 'boolean' ? docker.nvidiaRuntime : null
    },
    gpu: {
      count: typeof gpu.count === 'number' ? gpu.count : devices.length,
      devices
    },
    toolkit: {
      installed: typeof toolkit.installed === 'boolean' ? toolkit.installed : null,
      cdiConfigured: typeof toolkit.cdiConfigured === 'boolean' ? toolkit.cdiConfigured : null
    },
    disk: {
      path: typeof disk.path === 'string' ? disk.path : '',
      freeKiB: typeof disk.freeKiB === 'number' ? disk.freeKiB : null,
      writable: typeof disk.writable === 'boolean' ? disk.writable : null
    },
    port: {
      port: typeof port.port === 'number' ? port.port : 0,
      state: portState,
      ...(port.ownedByManagedService === true ? { ownedByManagedService: true } : {})
    },
    network: {
      checked: network.checked === true,
      endpoint: typeof network.endpoint === 'string' ? network.endpoint : null,
      reachable: typeof network.reachable === 'boolean' ? network.reachable : null
    },
    offlineDir: {
      checked: offlineDir.checked === true,
      path: typeof offlineDir.path === 'string' ? offlineDir.path : null,
      exists: typeof offlineDir.exists === 'boolean' ? offlineDir.exists : null,
      valid: typeof offlineDir.valid === 'boolean' ? offlineDir.valid : null,
      reason: typeof offlineDir.reason === 'string' ? offlineDir.reason : null
    },
    ...(tokenFile.checked === true
      ? {
          tokenFile: {
            checked: true,
            path: typeof tokenFile.path === 'string' ? tokenFile.path : null,
            valid: typeof tokenFile.valid === 'boolean' ? tokenFile.valid : null,
            reason: typeof tokenFile.reason === 'string' ? tokenFile.reason : null
          }
        }
      : {})
  }
}

export async function probeLlmHost(
  rawInput: unknown,
  revision: string,
  signal: AbortSignal,
  serviceNameForPortOwnership?: string
): Promise<LlmProbeReport> {
  const params = validateProbeParams(rawInput)
  const { target } = await resolveTarget(params.connectionId, revision)
  const data = await invokeLlmHostTemplate(
    target,
    {
      action: 'probe',
      spec: {
        framework: params.framework,
        port: params.port,
        modelSource: params.modelSource,
        offlineModelDir: params.offlineModelDir,
        modelCacheRoot: params.modelCacheRoot,
        hfMirror: params.hfMirror,
        ...(params.hostTokenFile ? { hostTokenFile: params.hostTokenFile } : {}),
        ...(serviceNameForPortOwnership ? { serviceName: serviceNameForPortOwnership } : {})
      }
    },
    25_000,
    signal
  )
  const facts = asProbeFacts(data)
  const assessed = assessLlmProbe(facts, params)
  return {
    connectionId: params.connectionId,
    revision,
    checkedAt: new Date().toISOString(),
    evidenceRef: `llm:${randomUUID()}`,
    framework: params.framework,
    ...facts,
    ...assessed
  }
}

async function resolveVerifiedRollbackSpec(
  connectionId: string,
  serviceName: string,
  targetRev: string,
  rollbackVersion: number,
  currentNextVersion: number
): Promise<LlmNormalizedSpec> {
  if (rollbackVersion < 1 || rollbackVersion >= currentNextVersion) {
    throw new Error('回滚版本号无效')
  }
  const prior = (await listLlmDeployRecords(200, true)).find(
    (row) =>
      row.connectionId === connectionId &&
      row.serviceName === serviceName &&
      row.version === rollbackVersion
  )
  if (!prior || prior.healthStatus !== 'passed' || !['succeeded', 'stopped'].includes(prior.deployStatus)) {
    throw new Error('指定的回滚版本缺少已通过健康验收的历史成功记录')
  }
  const archived = await readLlmSpecVersion(connectionId, serviceName, rollbackVersion)
  if (
    !archived ||
    archived.targetRevision !== targetRev ||
    llmSpecHash(archived.spec, targetRev) !== prior.specHash
  ) {
    throw new Error('回滚归档与历史回执或当前目标修订不匹配，拒绝恢复')
  }
  return archived.spec
}

async function assertLatestServiceRecord(
  connectionId: string,
  serviceName: string,
  record: LlmDeployRecord,
  actionLabel: string
): Promise<void> {
  const sameService = (await listLlmDeployRecords(200)).filter(
    (row) => row.connectionId === connectionId && row.serviceName === serviceName
  )
  const newer = sameService.find((row) => row.version > record.version)
  if (newer) {
    throw new Error(
      `仅允许对服务最新部署执行${actionLabel}，当前记录 v${record.version} 已非最新（最新为 v${newer.version}，deployId=${newer.id}）`
    )
  }
}

async function supersedeOlderDeployments(
  connectionId: string,
  serviceName: string,
  activeDeployId: string,
  activeVersion: number
): Promise<void> {
  const older = (await listLlmDeployRecords(200)).filter(
    (row) =>
      row.connectionId === connectionId &&
      row.serviceName === serviceName &&
      row.id !== activeDeployId &&
      row.deployStatus === 'succeeded'
  )
  for (const row of older) {
    if (row.managedTunnelId) {
      await closeManagedTunnel(row.managedTunnelId).catch(() => {})
    }
    row.deployStatus = 'stopped'
    row.managedTunnelId = undefined
    row.managedTunnelPort = undefined
    row.summary = `已被同服务新版本 v${activeVersion} 替代，旧托管隧道已回收`
    await saveLlmDeployRecord(row)
  }
}

export async function planLlmDeploy(
  rawInput: unknown,
  revision: string,
  signal: AbortSignal
): Promise<LlmDeployPlan> {
  const input = validatePlanInput(rawInput)
  const { connection, targetRev } = await resolveTarget(input.connectionId, revision)
  const probe = await probeLlmHost(
    {
      connectionId: input.connectionId,
      framework: input.framework,
      accelerator: input.accelerator,
      port: input.port,
      modelSource: input.modelSource,
      ...(input.offlineModelDir ? { offlineModelDir: input.offlineModelDir } : {}),
      modelCacheRoot: input.modelCacheRoot,
      ...(input.framework === 'vllm' && input.params.tensorParallelSize
        ? { tensorParallelSize: input.params.tensorParallelSize }
        : {}),
      ...(input.hfMirror ? { hfMirror: input.hfMirror } : {}),
      ...(input.hostTokenFile ? { hostTokenFile: input.hostTokenFile } : {})
    },
    revision,
    signal,
    input.serviceName
  )
  if (probe.blockers.length > 0 || !probe.resolvedAccelerator) {
    throw new Error(`预检未通过，无法生成部署计划：${probe.blockers.join('；')}`)
  }

  const version = await nextLlmDeployVersion(input.connectionId, input.serviceName)
  let rollbackSpec: LlmNormalizedSpec | undefined
  if (input.rollbackVersion !== undefined) {
    rollbackSpec = await resolveVerifiedRollbackSpec(
      input.connectionId,
      input.serviceName,
      targetRev,
      input.rollbackVersion,
      version
    )
  }

  const spec: LlmNormalizedSpec = {
    serviceName: input.serviceName,
    framework: input.framework,
    accelerator: probe.resolvedAccelerator,
    image: input.image,
    customImage: input.customImage,
    model: input.model,
    servedModelName: input.servedModelName,
    modelSource: input.modelSource,
    ...(input.offlineModelDir ? { offlineModelDir: input.offlineModelDir } : {}),
    modelCacheRoot: input.modelCacheRoot,
    port: input.port,
    bindHost: '127.0.0.1',
    ...(input.hfMirror ? { hfMirror: input.hfMirror } : {}),
    ...(input.hostTokenFile ? { hostTokenFile: input.hostTokenFile } : {}),
    params: input.params,
    startupTimeoutSec: input.startupTimeoutSec
  }

  const warnings = [...probe.warnings]
  if (input.customImage) {
    warnings.push(`使用非默认自定义镜像 ${input.image}，审批时将强制触发高风险二次确认`)
  }
  if (input.hostTokenFile) {
    warnings.push('私有模型仓库 Token 文件仅以 :ro 只读挂载进短生命周期拉取容器，长驻推理容器不挂载')
  }

  const planBase: Omit<LlmDeployPlan, 'planHash'> = {
    planId: randomUUID(),
    expiresAt: Date.now() + PLAN_TTL_MS,
    connectionId: input.connectionId,
    connectionName: connection.name,
    revision,
    env: connection.env,
    serviceName: input.serviceName,
    version,
    framework: input.framework,
    resolvedAccelerator: probe.resolvedAccelerator,
    image: input.image,
    customImage: input.customImage,
    model: input.model,
    servedModelName: input.servedModelName,
    modelSource: input.modelSource,
    port: input.port,
    bindHost: '127.0.0.1',
    params: input.params,
    startupTimeoutSec: input.startupTimeoutSec,
    ...(input.rollbackVersion !== undefined ? { rollbackVersion: input.rollbackVersion } : {}),
    steps: [
      '锁内复核完整目标修订、版本号、镜像与端口归属',
      '拉取受管镜像与模型权重（私有 Token 仅 :ro 直挂临时拉取容器）',
      `按 ${containerNameFor(input.serviceName)} 切换启动受管推理容器（仅监听 127.0.0.1:${input.port}）`,
      '执行 /v1/models 模型核对 + 1 次测试推理健康验收'
    ],
    changes: [
      `服务 ${input.serviceName} v${version}（容器 ${containerNameFor(input.serviceName)}）`,
      `缓存隔离目录：${input.modelCacheRoot}/services/${input.serviceName}/`,
      input.framework === 'vllm'
        ? '主进程自动生成 sk-ow- 随机 VLLM_API_KEY 并加密存入本机 safeStorage，不写入 CLI 参数或落盘配置'
        : 'Ollama 数据卷挂载 /root/.ollama，服务端默认无鉴权，仅监听 127.0.0.1'
    ],
    warnings,
    rollback: rollbackSpec
      ? `健康检查明确失败后自动恢复至已核验的 v${input.rollbackVersion} 配置并复验；结果未知或取消转人工接管，原失败不改判成功。`
      : '未授权自动回滚；失败或结果未知时保留现场证据并转人工核对，严禁自动重放。'
  }

  return storePlan({ plan: planBase, spec, targetRev, rollbackSpec })
}

export interface LlmApplyAuthorization {
  connectionId: string
  revision: string
  planId: string
  planHash: string
  signal: AbortSignal
  check: (includesRollback?: boolean) => void
  approve: (args: {
    title: string
    detail: string
    approvalId: string
    env: Environment
    highRisk: boolean
  }) => Promise<boolean>
}

async function runSingleDeployInLock(args: {
  connectionId: string
  connectionName: string
  env: Environment
  target: SshTarget
  targetRev: string
  version: number
  planId: string
  planHash: string
  approvalId: string
  spec: LlmNormalizedSpec
  signal: AbortSignal
  restorePrevOnFailure?: boolean
  rollbackOf?: string
  rollbackVersion?: number
}): Promise<{ record: LlmDeployRecord; receipt: LlmDeployReceipt; restoredPrev: boolean }> {
  const deployId = randomUUID()
  const startedAt = new Date().toISOString()
  const specHash = llmSpecHash(args.spec, args.targetRev)
  const containerName = containerNameFor(args.spec.serviceName)

  let vllmApiKey: string | undefined
  if (args.spec.framework === 'vllm') {
    vllmApiKey = `sk-ow-${randomBytes(24).toString('base64url')}`
    await setSecret(llmSecretId(deployId), vllmApiKey)
  }

  const record: LlmDeployRecord = {
    id: deployId,
    connectionId: args.connectionId,
    connectionName: args.connectionName,
    env: args.env,
    targetRevision: args.targetRev,
    serviceName: args.spec.serviceName,
    containerName,
    version: args.version,
    specHash,
    planId: args.planId,
    planHash: args.planHash,
    approvalId: args.approvalId,
    spec: args.spec,
    deployStatus: 'running',
    healthStatus: 'skipped',
    ...(args.rollbackOf ? { rollbackOf: args.rollbackOf } : {}),
    startedAt,
    finishedAt: null,
    durationMs: null,
    summary: '正在拉取镜像/模型并启动受管推理服务'
  }

  try {
    await saveLlmDeployRecord(record, true)
  } catch (err) {
    if (vllmApiKey) await removeSecret(llmSecretId(deployId)).catch(() => {})
    throw err
  }

  const evidenceRef = `llm:${randomUUID()}`
  try {
    const data = await invokeLlmHostTemplate(
      args.target,
      {
        action: 'pull_and_start',
        deployId,
        version: args.version,
        ...(args.rollbackVersion !== undefined ? { rollbackVersion: args.rollbackVersion } : {}),
        spec: args.spec as unknown as Record<string, unknown>,
        restorePrevOnFailure: args.restorePrevOnFailure === true,
        ...(vllmApiKey ? { runtimeSecret: { vllmApiKey } } : {})
      },
      (args.spec.startupTimeoutSec + 60) * 1000,
      args.signal
    )

    const finishedAt = new Date().toISOString()
    const durationMs = Math.max(0, Date.parse(finishedAt) - Date.parse(startedAt))
    const { summary: verify } = parseVerifySummary(data)

    if (data.status === 'succeeded' && data.healthStatus === 'passed' && data.verified === true) {
      await archiveLlmSpecVersion(args.connectionId, args.spec.serviceName, {
        version: args.version,
        specHash,
        targetRevision: args.targetRev,
        spec: args.spec
      })
      record.deployStatus = 'succeeded'
      record.healthStatus = 'passed'
      record.verify = verify
      record.finishedAt = finishedAt
      record.durationMs = durationMs
      record.summary = `服务 ${args.spec.serviceName} v${args.version} 启动并通过 /v1/models 与测试推理验证（延迟 ${verify.latencyMs ?? '—'} ms）`
      await saveLlmDeployRecord(record)
      // 新版本部署成功：回收同服务历史成功记录的旧托管隧道并置为历史 stopped 状态
      await supersedeOlderDeployments(args.connectionId, args.spec.serviceName, deployId, args.version)
      return {
        record,
        restoredPrev: false,
        receipt: {
          planId: args.planId,
          planHash: args.planHash,
          approvalId: args.approvalId,
          deployId,
          serviceName: args.spec.serviceName,
          version: args.version,
          framework: args.spec.framework,
          status: 'succeeded',
          deployStatus: 'succeeded',
          healthStatus: 'passed',
          verified: true,
          verify,
          ...(args.rollbackOf ? { rollbackOf: args.rollbackOf } : {}),
          evidenceRef,
          summary: record.summary
        }
      }
    }

    if (data.status === 'failed' && data.healthFailureConfirmed === true) {
      // 确认失败（非 manual_takeover）立即清理本次新建的孤儿密钥
      if (vllmApiKey) await removeSecret(llmSecretId(deployId)).catch(() => {})
      record.deployStatus = 'failed'
      record.healthStatus = data.healthStatus === 'failed' ? 'failed' : 'skipped'
      record.healthFailureConfirmed = true
      record.verify = verify
      record.finishedAt = finishedAt
      record.durationMs = durationMs
      record.summary =
        typeof data.error === 'string' && data.error
          ? data.error
          : '受管推理服务启动或健康检查明确失败'
      await saveLlmDeployRecord(record)
      return {
        record,
        restoredPrev: data.restoredPrev === true,
        receipt: {
          planId: args.planId,
          planHash: args.planHash,
          approvalId: args.approvalId,
          deployId,
          serviceName: args.spec.serviceName,
          version: args.version,
          framework: args.spec.framework,
          status: 'failed',
          deployStatus: 'failed',
          healthStatus: record.healthStatus,
          verified: false,
          verify,
          ...(args.rollbackOf ? { rollbackOf: args.rollbackOf } : {}),
          evidenceRef,
          summary: record.summary
        }
      }
    }

    // 非明确终态统一收敛 manual_takeover，不删除密钥，不重放
    record.deployStatus = 'manual_takeover'
    record.healthStatus = 'skipped'
    record.finishedAt = finishedAt
    record.durationMs = durationMs
    record.recovery = {
      status: 'manual_takeover',
      reason: '部署回执未确认终态，请核对远端容器与端口状态，严禁自动重放'
    }
    record.summary = record.recovery.reason
    await saveLlmDeployRecord(record)
    return {
      record,
      restoredPrev: false,
      receipt: {
        planId: args.planId,
        planHash: args.planHash,
        approvalId: args.approvalId,
        deployId,
        serviceName: args.spec.serviceName,
        version: args.version,
        framework: args.spec.framework,
        status: 'manual_takeover',
        deployStatus: 'manual_takeover',
        healthStatus: 'skipped',
        verified: false,
        ...(args.rollbackOf ? { rollbackOf: args.rollbackOf } : {}),
        recovery: record.recovery,
        evidenceRef,
        summary: record.summary
      }
    }
  } catch {
    const finishedAt = new Date().toISOString()
    const durationMs = Math.max(0, Date.parse(finishedAt) - Date.parse(startedAt))
    const reason = args.signal.aborted
      ? '部署任务已取消，远端可能仍在变更，请人工核对容器现场，禁止自动重放'
      : '部署执行超时或连接中断，结果未知，请人工核对远端容器现场，禁止自动重放'
    record.deployStatus = 'manual_takeover'
    record.healthStatus = 'skipped'
    record.finishedAt = finishedAt
    record.durationMs = durationMs
    record.recovery = { status: 'manual_takeover', reason }
    record.summary = reason
    await saveLlmDeployRecord(record)
    return {
      record,
      restoredPrev: false,
      receipt: {
        planId: args.planId,
        planHash: args.planHash,
        approvalId: args.approvalId,
        deployId,
        serviceName: args.spec.serviceName,
        version: args.version,
        framework: args.spec.framework,
        status: 'manual_takeover',
        deployStatus: 'manual_takeover',
        healthStatus: 'skipped',
        verified: false,
        ...(args.rollbackOf ? { rollbackOf: args.rollbackOf } : {}),
        recovery: record.recovery,
        evidenceRef,
        summary: reason
      }
    }
  }
}

export async function applyLlmDeploy(auth: LlmApplyAuthorization): Promise<LlmDeployReceipt> {
  const entry = pendingPlans.get(auth.planId)
  if (
    !entry ||
    entry.plan.connectionId !== auth.connectionId ||
    entry.plan.revision !== auth.revision ||
    entry.plan.planHash !== auth.planHash
  ) {
    throw new Error('部署计划无效、过期或目标不匹配，请重新规划')
  }
  // 弹审批前即单次消费，防止并发复用同一计划
  pendingPlans.delete(auth.planId)

  const includesRollback = Boolean(entry.rollbackSpec)
  const ensure = () => {
    auth.signal.throwIfAborted()
    auth.check(includesRollback)
    const { planHash: _ignored, ...planWithoutHash } = entry.plan
    if (
      entry.plan.expiresAt <= Date.now() ||
      computePlanHash({
        plan: planWithoutHash,
        spec: entry.spec,
        targetRev: entry.targetRev,
        rollbackSpec: entry.rollbackSpec
      }) !== auth.planHash
    ) {
      throw new Error('大模型部署计划已过期或发生变化，请重新规划')
    }
  }
  ensure()

  const approvalId = randomUUID()
  const highRisk = entry.plan.env === 'prod' || entry.plan.customImage
  const approved = await auth.approve({
    title: `部署大模型服务「${entry.plan.serviceName}」v${entry.plan.version}（${entry.plan.framework}）`,
    detail: formatLlmPlanApprovalDetail(entry.plan),
    approvalId,
    env: entry.plan.env,
    highRisk
  })
  if (!approved) {
    throw new Error('用户拒绝执行大模型部署或审批超时')
  }
  ensure()

  return withDeploymentLock(entry.plan.connectionId, async () => {
    const current = await resolveTarget(entry.plan.connectionId, entry.plan.revision)
    if (
      current.targetRev !== entry.targetRev ||
      current.connection.env !== entry.plan.env ||
      current.connection.name !== entry.plan.connectionName
    ) {
      throw new Error('目标连接配置或修订已变化，请重新规划')
    }
    const nextVersion = await nextLlmDeployVersion(entry.plan.connectionId, entry.plan.serviceName)
    if (nextVersion !== entry.plan.version) {
      throw new Error('服务部署版本号已变化，请重新规划')
    }
    ensure()

    const primary = await runSingleDeployInLock({
      connectionId: entry.plan.connectionId,
      connectionName: entry.plan.connectionName,
      env: entry.plan.env,
      target: current.target,
      targetRev: entry.targetRev,
      version: entry.plan.version,
      planId: entry.plan.planId,
      planHash: entry.plan.planHash,
      approvalId,
      spec: entry.spec,
      signal: auth.signal,
      restorePrevOnFailure: false
    })

    if (
      primary.receipt.status === 'failed' &&
      primary.record.healthFailureConfirmed &&
      entry.rollbackSpec &&
      !auth.signal.aborted
    ) {
      auth.check(true)
      const rollbackVersion = await nextLlmDeployVersion(entry.plan.connectionId, entry.plan.serviceName)
      const recovered = await runSingleDeployInLock({
        connectionId: entry.plan.connectionId,
        connectionName: entry.plan.connectionName,
        env: entry.plan.env,
        target: current.target,
        targetRev: entry.targetRev,
        version: rollbackVersion,
        planId: entry.plan.planId,
        planHash: entry.plan.planHash,
        approvalId,
        spec: entry.rollbackSpec,
        signal: auth.signal,
        rollbackOf: primary.record.id,
        rollbackVersion: entry.plan.rollbackVersion
      })
      const recovery: LlmRecoveryInfo =
        recovered.receipt.status === 'succeeded' && recovered.receipt.healthStatus === 'passed'
          ? {
              status: 'rolled_back',
              deployId: recovered.record.id,
              reason: `原部署失败，已自动恢复至历史已核验版本 v${entry.plan.rollbackVersion} 并重新验活通过`
            }
          : {
              status: 'manual_takeover',
              deployId: recovered.record.id,
              reason: '自动恢复未通过健康验收，请人工接管并核对远端状态'
            }
      primary.record.recovery = recovery
      await saveLlmDeployRecord(primary.record)
      primary.receipt.recovery = recovery
      primary.receipt.summary = recovery.reason
    }

    return primary.receipt
  })
}

async function loadScopedRecord(connectionId: string, deployId: string, revision: string) {
  const { connection, target, targetRev } = await resolveTarget(connectionId, revision)
  const record = await getLlmDeployRecord(deployId)
  if (!record || record.connectionId !== connectionId || record.targetRevision !== targetRev) {
    throw new Error('部署记录不存在或目标连接修订已变化')
  }
  return { connection, target, targetRev, record }
}

export async function getLlmStatus(
  rawInput: unknown,
  revision: string
): Promise<Record<string, unknown>> {
  const raw = assertOnlyKeys(rawInput, ['connectionId', 'deployId', 'serviceName', 'limit'], '状态查询参数')
  const connectionId = assertConnectionId(raw.connectionId)
  const { targetRev } = await resolveTarget(connectionId, revision)
  if (typeof raw.deployId === 'string' && raw.deployId.trim()) {
    const { record } = await loadScopedRecord(connectionId, raw.deployId.trim(), revision)
    return {
      record: summarizeRecord(record),
      note: '以上为本地持久化的历史与受管状态，不代替实时健康检查；实时健康请调用 ops_llm_verify。'
    }
  }
  const limit = assertPositiveInt(raw.limit, 'limit', 1, 20) ?? 10
  const serviceName = typeof raw.serviceName === 'string' && raw.serviceName.trim() ? raw.serviceName.trim() : undefined
  const all = (await listLlmDeployRecords(200)).filter(
    (r) => r.connectionId === connectionId && r.targetRevision === targetRev && (!serviceName || r.serviceName === serviceName)
  )
  return {
    total: all.length,
    records: all.slice(0, limit).map(summarizeRecord),
    note: '以上为本地持久化部署记录，不代替实时健康检查；实时健康请调用 ops_llm_verify。'
  }
}

function summarizeRecord(record: LlmDeployRecord) {
  return {
    deployId: record.id,
    serviceName: record.serviceName,
    containerName: record.containerName,
    version: record.version,
    framework: record.spec.framework,
    accelerator: record.spec.accelerator,
    image: record.spec.image,
    model: record.spec.model,
    servedModelName: record.spec.servedModelName,
    port: record.spec.port,
    bindHost: record.spec.bindHost,
    deployStatus: record.deployStatus,
    healthStatus: record.healthStatus,
    verify: record.verify,
    rollbackOf: record.rollbackOf,
    recovery: record.recovery,
    linkedProviderId: record.linkedProviderId,
    tunnelActive: record.managedTunnelId ? isManagedTunnelActive(record.managedTunnelId) : false,
    managedTunnelPort: record.managedTunnelPort,
    startedAt: record.startedAt,
    finishedAt: record.finishedAt,
    summary: record.summary
  }
}

export async function verifyLlmDeploy(
  connectionId: string,
  deployId: string,
  revision: string,
  signal: AbortSignal
): Promise<LlmVerifyResult> {
  const { target, record } = await loadScopedRecord(connectionId, deployId, revision)
  const vllmApiKey =
    record.spec.framework === 'vllm'
      ? (await getSecret(llmSecretId(deployId))) ?? undefined
      : undefined
  const data = await invokeLlmHostTemplate(
    target,
    {
      action: 'verify',
      expectedDeployId: deployId,
      spec: record.spec as unknown as Record<string, unknown>,
      ...(vllmApiKey ? { runtimeSecret: { vllmApiKey } } : {})
    },
    45_000,
    signal
  )
  const { summary: summaryInfo, suspicious } = parseVerifySummary(data)
  const ok =
    data.ok === true &&
    summaryInfo.containerRunning &&
    summaryInfo.modelsEndpointOk &&
    summaryInfo.expectedModelPresent &&
    summaryInfo.inferenceOk
  return {
    deployId,
    ok,
    ...summaryInfo,
    untrusted: true,
    suspicious,
    evidenceRef: `llm:${randomUUID()}`,
    checkedAt: new Date().toISOString(),
    summary: ok
      ? `实时复验通过：容器运行中，/v1/models 与测试推理均正常（延迟 ${summaryInfo.latencyMs ?? '—'} ms），历史记录保持不变`
      : `实时复验未通过：${typeof data.error === 'string' && data.error ? data.error : '容器或推理接口未就绪'}，历史记录保持不变`
  }
}

export async function getLlmLogs(
  connectionId: string,
  deployId: string,
  revision: string,
  signal: AbortSignal,
  tail = 100
): Promise<LlmLogsSummary> {
  const boundedTail = assertPositiveInt(tail, 'tail', 20, 500) ?? 100
  const { target, record } = await loadScopedRecord(connectionId, deployId, revision)
  const data = await invokeLlmHostTemplate(
    target,
    {
      action: 'logs',
      expectedDeployId: deployId,
      tail: boundedTail,
      spec: record.spec as unknown as Record<string, unknown>
    },
    20_000,
    signal
  )
  const rawTail = typeof data.tailSummary === 'string' ? data.tailSummary : ''
  const clean = sshEvidence(rawTail, 2048)
  return {
    deployId,
    serviceName: record.serviceName,
    lineCount: typeof data.lineCount === 'number' ? data.lineCount : 0,
    errorLines: typeof data.errorLines === 'number' ? data.errorLines : 0,
    oomDetected: data.oomDetected === true,
    tailSummary: clean.text,
    evidenceRef: `llm:${randomUUID()}`,
    untrusted: true,
    suspicious: clean.suspicious
  }
}

export interface LlmDirectWriteAuth {
  connectionId: string
  revision: string
  signal: AbortSignal
  check: () => void
  approve: (args: {
    title: string
    detail: string
    approvalId: string
    env: Environment
    highRisk: boolean
  }) => Promise<boolean>
}

export async function stopLlmDeploy(
  deployId: string,
  auth: LlmDirectWriteAuth
): Promise<LlmStopReceipt> {
  auth.check()
  const { connection, targetRev, record } = await loadScopedRecord(auth.connectionId, deployId, auth.revision)
  await assertLatestServiceRecord(auth.connectionId, record.serviceName, record, '停止')
  if (record.deployStatus !== 'succeeded') {
    throw new Error(`当前部署状态为 ${record.deployStatus}，仅运行中的已成功部署允许停止`)
  }
  const planId = randomUUID()
  const planHash = sha256Json({
    op: 'stop',
    deployId,
    connectionId: auth.connectionId,
    targetRev,
    specHash: record.specHash
  })
  const approvalId = randomUUID()
  const approved = await auth.approve({
    title: `停止大模型服务「${record.serviceName}」v${record.version}`,
    detail: [
      `目标：${connection.name}（${connection.env}） ${connection.id}`,
      `容器：${record.containerName}（deployId=${deployId}）`,
      `计划哈希：${planHash}`,
      '影响：停止受管推理容器并释放本机监听端口，同步关闭关联托管隧道；保留模型缓存与历史归档。',
      '恢复：如需再次启用，请重新规划部署。'
    ].join('\n'),
    approvalId,
    env: connection.env,
    highRisk: true
  })
  if (!approved) throw new Error('用户拒绝停止大模型服务或审批超时')
  auth.check()

  return withDeploymentLock(auth.connectionId, async () => {
    const current = await loadScopedRecord(auth.connectionId, deployId, auth.revision)
    await assertLatestServiceRecord(auth.connectionId, current.record.serviceName, current.record, '停止')
    if (
      current.targetRev !== targetRev ||
      current.record.specHash !== record.specHash ||
      current.record.deployStatus !== 'succeeded'
    ) {
      throw new Error('目标状态或规格在审批期间已漂移，已中止停止操作')
    }
    auth.check()
    const evidenceRef = `llm:${randomUUID()}`
    let tunnelClosed = false
    if (current.record.managedTunnelId) {
      tunnelClosed = await closeManagedTunnel(current.record.managedTunnelId).catch(() => false)
    }
    try {
      const data = await invokeLlmHostTemplate(
        current.target,
        {
          action: 'stop',
          expectedDeployId: deployId,
          spec: current.record.spec as unknown as Record<string, unknown>
        },
        45_000,
        auth.signal
      )
      if (data.status === 'succeeded' && data.verified === true) {
        current.record.deployStatus = 'stopped'
        current.record.managedTunnelId = undefined
        current.record.managedTunnelPort = undefined
        current.record.summary = `服务 ${current.record.serviceName} 已停止并验证端口释放`
        await saveLlmDeployRecord(current.record)
        return {
          planId,
          planHash,
          approvalId,
          deployId,
          serviceName: current.record.serviceName,
          status: 'succeeded',
          deployStatus: 'stopped',
          verified: true,
          portReleased: data.portReleased === true,
          tunnelClosed,
          evidenceRef,
          summary: current.record.summary
        }
      }
    } catch {
      // fall through to manual_takeover
    }
    current.record.deployStatus = 'manual_takeover'
    current.record.summary = '停止操作未确认完成，请人工核对远端容器与端口，禁止自动重放'
    await saveLlmDeployRecord(current.record)
    return {
      planId,
      planHash,
      approvalId,
      deployId,
      serviceName: current.record.serviceName,
      status: 'manual_takeover',
      deployStatus: 'manual_takeover',
      verified: false,
      portReleased: false,
      tunnelClosed,
      evidenceRef,
      summary: current.record.summary
    }
  })
}

export async function rollbackLlmDeploy(
  deployId: string,
  rollbackVersion: number,
  auth: LlmDirectWriteAuth
): Promise<LlmDeployReceipt> {
  auth.check()
  const { connection, targetRev, record: source } = await loadScopedRecord(
    auth.connectionId,
    deployId,
    auth.revision
  )
  if (source.deployStatus !== 'failed' || source.recovery?.status === 'rolled_back') {
    throw new Error('仅允许回滚同目标尚未恢复的失败部署')
  }
  const nextVersion = await nextLlmDeployVersion(auth.connectionId, source.serviceName)
  if (nextVersion !== source.version + 1) {
    throw new Error('服务已存在更新的部署版本，请核对部署历史')
  }
  const targetSpec = await resolveVerifiedRollbackSpec(
    auth.connectionId,
    source.serviceName,
    targetRev,
    rollbackVersion,
    nextVersion
  )

  const planId = randomUUID()
  const planHash = sha256Json({
    op: 'rollback',
    deployId,
    rollbackVersion,
    connectionId: auth.connectionId,
    targetRev,
    sourceSpecHash: source.specHash,
    targetSpec
  })
  const approvalId = randomUUID()
  const approved = await auth.approve({
    title: `回滚大模型服务「${source.serviceName}」至 v${rollbackVersion}`,
    detail: [
      `目标：${connection.name}（${connection.env}） ${connection.id}`,
      `失败部署：${deployId}（v${source.version}） → 恢复至已核验历史版本 v${rollbackVersion}`,
      `计划哈希：${planHash}`,
      `镜像：${targetSpec.image}，模型：${targetSpec.model}，端口：127.0.0.1:${targetSpec.port}`,
      '影响：新建恢复版本部署并重新执行 /v1/models 与测试推理验证；原失败记录保留 failed，不恢复外部数据卷改动。'
    ].join('\n'),
    approvalId,
    env: connection.env,
    highRisk: true
  })
  if (!approved) throw new Error('用户拒绝执行大模型回滚或审批超时')
  auth.check()

  return withDeploymentLock(auth.connectionId, async () => {
    const current = await loadScopedRecord(auth.connectionId, deployId, auth.revision)
    const lockedNextVersion = await nextLlmDeployVersion(auth.connectionId, current.record.serviceName)
    if (
      current.targetRev !== targetRev ||
      current.record.specHash !== source.specHash ||
      current.record.deployStatus !== 'failed' ||
      current.record.recovery?.status === 'rolled_back' ||
      lockedNextVersion !== current.record.version + 1
    ) {
      throw new Error('目标记录或版本状态已漂移，已中止回滚')
    }
    auth.check()

    const outcome = await runSingleDeployInLock({
      connectionId: auth.connectionId,
      connectionName: connection.name,
      env: connection.env,
      target: current.target,
      targetRev,
      version: lockedNextVersion,
      planId,
      planHash,
      approvalId,
      spec: targetSpec,
      signal: auth.signal,
      rollbackOf: current.record.id,
      rollbackVersion
    })

    const passed = outcome.receipt.status === 'succeeded' && outcome.receipt.healthStatus === 'passed'
    const recovery: LlmRecoveryInfo = {
      status: passed ? 'rolled_back' : 'manual_takeover',
      deployId: outcome.record.id,
      reason: passed
        ? `手动恢复至 v${rollbackVersion} 并重新验活通过`
        : '手动回滚未确认通过健康验收，请人工接管'
    }
    // recovery 仅记录在原失败部署记录上；恢复部署成功时新回执不附带 recovery（满足 acp-outcome 强校验）
    current.record.recovery = recovery
    await saveLlmDeployRecord(current.record)
    if (!passed) {
      outcome.receipt.recovery = recovery
    }
    return outcome.receipt
  })
}

export async function uninstallLlmDeploy(
  deployId: string,
  purgeWeights: boolean,
  auth: LlmDirectWriteAuth
): Promise<LlmUninstallReceipt> {
  auth.check()
  const { connection, targetRev, record } = await loadScopedRecord(auth.connectionId, deployId, auth.revision)
  await assertLatestServiceRecord(auth.connectionId, record.serviceName, record, '卸载')
  if (record.deployStatus === 'uninstalled') {
    throw new Error('该部署记录已处于已卸载状态')
  }
  const planId = randomUUID()
  const planHash = sha256Json({
    op: 'uninstall',
    deployId,
    purgeWeights,
    connectionId: auth.connectionId,
    targetRev,
    specHash: record.specHash
  })
  const approvalId = randomUUID()
  const approved = await auth.approve({
    title: `卸载大模型服务「${record.serviceName}」v${record.version}`,
    detail: [
      `目标：${connection.name}（${connection.env}） ${connection.id}`,
      `容器：${record.containerName}（deployId=${deployId}）`,
      `计划哈希：${planHash}`,
      purgeWeights
        ? `清理模式：purgeWeights=true，将删除本服务隔离缓存子目录 ${record.spec.modelCacheRoot}/services/${record.serviceName}/（严禁触碰任何 offlineModelDir，若被其他受管容器引用则拒绝删除）。`
        : '清理模式：purgeWeights=false，仅移除受管容器与托管隧道，保留模型缓存目录。',
      '边界：绝不卸载宿主 Docker、显卡驱动或第三方容器。'
    ].join('\n'),
    approvalId,
    env: connection.env,
    highRisk: true
  })
  if (!approved) throw new Error('用户拒绝卸载大模型服务或审批超时')
  auth.check()

  return withDeploymentLock(auth.connectionId, async () => {
    const current = await loadScopedRecord(auth.connectionId, deployId, auth.revision)
    await assertLatestServiceRecord(auth.connectionId, current.record.serviceName, current.record, '卸载')
    if (
      current.targetRev !== targetRev ||
      current.record.specHash !== record.specHash ||
      current.record.deployStatus === 'uninstalled'
    ) {
      throw new Error('目标状态在审批期间已漂移，已中止卸载')
    }
    auth.check()
    const evidenceRef = `llm:${randomUUID()}`
    let tunnelClosed = false
    if (current.record.managedTunnelId) {
      tunnelClosed = await closeManagedTunnel(current.record.managedTunnelId).catch(() => false)
    }
    try {
      const data = await invokeLlmHostTemplate(
        current.target,
        {
          action: 'uninstall',
          expectedDeployId: deployId,
          purgeWeights,
          spec: current.record.spec as unknown as Record<string, unknown>
        },
        60_000,
        auth.signal
      )
      if (data.status === 'succeeded' && data.verified === true && data.containerRemoved === true) {
        await removeSecret(llmSecretId(deployId)).catch(() => {})
        const linkedNotice = current.record.linkedProviderId
          ? `该部署曾接入 059 提供商「${current.record.linkedProviderId}」，请在「设置 → AI 助手」核对或移除该配置。`
          : undefined
        current.record.deployStatus = 'uninstalled'
        current.record.managedTunnelId = undefined
        current.record.managedTunnelPort = undefined
        current.record.summary = `服务 ${current.record.serviceName} 已卸载${data.weightsPurged ? '并清理服务隔离缓存' : '（保留模型缓存）'}`
        await saveLlmDeployRecord(current.record)
        return {
          planId,
          planHash,
          approvalId,
          deployId,
          serviceName: current.record.serviceName,
          status: 'succeeded',
          deployStatus: 'uninstalled',
          verified: true,
          containerRemoved: true,
          weightsPurged: data.weightsPurged === true,
          tunnelClosed,
          ...(linkedNotice ? { linkedProviderNotice: linkedNotice } : {}),
          evidenceRef,
          summary: current.record.summary
        }
      }
    } catch {
      // fall through to manual_takeover
    }
    current.record.deployStatus = 'manual_takeover'
    current.record.summary = '卸载未确认完成，请人工核对远端容器与目录，禁止自动重放'
    await saveLlmDeployRecord(current.record)
    return {
      planId,
      planHash,
      approvalId,
      deployId,
      serviceName: current.record.serviceName,
      status: 'manual_takeover',
      deployStatus: 'manual_takeover',
      verified: false,
      containerRemoved: false,
      weightsPurged: false,
      tunnelClosed,
      evidenceRef,
      summary: current.record.summary
    }
  })
}

export async function registerLlmProvider(
  rawInput: unknown,
  auth: LlmDirectWriteAuth & { moduleAdmin: boolean }
): Promise<LlmRegisterProviderReceipt> {
  auth.check()
  const raw = assertOnlyKeys(
    rawInput,
    [
      'connectionId',
      'deployId',
      'providerId',
      'label',
      'endpointMode',
      'localTunnelPort',
      'contextWindow',
      'maxTokens',
      'input',
      'activate'
    ],
    '059 接入参数'
  )
  const deployId = typeof raw.deployId === 'string' && raw.deployId.trim() ? raw.deployId.trim() : ''
  if (!deployId) throw new Error('缺少 deployId')
  const providerId = typeof raw.providerId === 'string' ? raw.providerId.trim() : ''
  assertProviderId(providerId, 'custom')
  const endpointMode = assertEndpointMode(raw.endpointMode)
  const localTunnelPort = assertPositiveInt(raw.localTunnelPort, 'localTunnelPort', 1024, 65535)
  const contextWindow = assertPositiveInt(raw.contextWindow, 'contextWindow', 256, 10_000_000)
  const maxTokens = assertPositiveInt(raw.maxTokens, 'maxTokens', 64, 10_000_000)
  const inputModalities: AiModelInput[] =
    raw.input === undefined
      ? ['text']
      : Array.isArray(raw.input) && raw.input.every((v) => v === 'text' || v === 'image') && raw.input.length > 0
        ? [...new Set(raw.input as AiModelInput[])]
        : (() => {
            throw new Error('input 仅允许 text / image 且不能为空')
          })()
  const activate = raw.activate === true
  if (raw.activate !== undefined && typeof raw.activate !== 'boolean') {
    throw new Error('activate 必须是布尔值')
  }
  if (activate && !auth.moduleAdmin) {
    throw new Error('激活切换当前 AI 模型需要模块管理权限（moduleAdmin），请在任务范围中授权或仅登记不激活')
  }

  const { connection, targetRev, record } = await loadScopedRecord(auth.connectionId, deployId, auth.revision)
  await assertLatestServiceRecord(auth.connectionId, record.serviceName, record, '接入 059')
  if (record.deployStatus !== 'succeeded' || record.healthStatus !== 'passed') {
    throw new Error('仅允许将已运行且通过健康验收的大模型部署接入 059 多模型配置')
  }
  const existingSettings = await readAiModelSettings()
  const existingProvider = findProvider(existingSettings, providerId)
  if (existingProvider && record.linkedProviderId !== providerId) {
    throw new Error(`提供商「${providerId}」已存在且非本部署受管，拒绝静默覆盖`)
  }
  const label =
    typeof raw.label === 'string' && raw.label.trim()
      ? raw.label.trim()
      : `${record.spec.framework.toUpperCase()} · ${record.serviceName}`
  normalizeModels([
    {
      id: record.spec.servedModelName,
      ...(contextWindow ? { contextWindow } : {}),
      ...(maxTokens ? { maxTokens } : {}),
      input: inputModalities
    }
  ])

  const planId = randomUUID()
  const planHash = sha256Json({
    op: 'register_provider',
    deployId,
    providerId,
    label,
    endpointMode,
    localTunnelPort: localTunnelPort ?? 0,
    activate,
    targetRev,
    specHash: record.specHash
  })
  const authNotice =
    record.spec.framework === 'ollama'
      ? 'Ollama 服务端默认无鉴权，本机 059 配置使用无敏感含义的占位 Key（ollama-local），且仅经 127.0.0.1 托管 SSH 隧道访问。'
      : 'vLLM 端点使用主进程自动生成的 sk-ow- 高熵随机密钥加密存储于本机 safeStorage，全程不落明文。'
  const tunnelNotice = '本接入使用主进程托管 SSH 本地回环隧道（127.0.0.1），应用重启后隧道将断开，需要重新建立连接。'

  const approvalId = randomUUID()
  const approved = await auth.approve({
    title: `接入本地大模型「${label}」至 OpsWharf（059）`,
    detail: [
      `目标部署：${connection.name}（${connection.env}） · ${record.serviceName} v${record.version}`,
      `提供商 ID：${providerId}，模型 ID：${record.spec.servedModelName}，协议：openai-completions`,
      `计划哈希：${planHash}`,
      `通道模式：${endpointMode}（127.0.0.1:${localTunnelPort ?? '自动分配'} → 远端 127.0.0.1:${record.spec.port}）`,
      `是否切换为当前模型：${activate ? '是（本轮结束后延迟重载生效，不中断当前回复）' : '否（仅登记，不切换当前活跃模型）'}`,
      authNotice,
      tunnelNotice
    ].join('\n'),
    approvalId,
    env: connection.env,
    highRisk: true
  })
  if (!approved) throw new Error('用户拒绝接入 059 模型配置或审批超时')
  auth.check()

  return withDeploymentLock(auth.connectionId, async () => {
    const current = await loadScopedRecord(auth.connectionId, deployId, auth.revision)
    await assertLatestServiceRecord(auth.connectionId, current.record.serviceName, current.record, '接入 059')
    if (
      current.targetRev !== targetRev ||
      current.record.specHash !== record.specHash ||
      current.record.deployStatus !== 'succeeded' ||
      current.record.healthStatus !== 'passed'
    ) {
      throw new Error('目标部署状态在审批期间已漂移，已中止 059 接入')
    }
    auth.check()

    let apiKey: string
    if (current.record.spec.framework === 'vllm') {
      const secret = await getSecret(llmSecretId(deployId))
      if (!secret) throw new Error('缺少该 vLLM 部署的本机加密密钥，无法接入 059')
      apiKey = secret
    } else {
      apiKey = OLLAMA_PLACEHOLDER_KEY
    }

    if (current.record.managedTunnelId) {
      await closeManagedTunnel(current.record.managedTunnelId).catch(() => {})
    }
    const tunnel = await openManagedTunnel({
      connectionId: auth.connectionId,
      expectedRevision: auth.revision,
      remoteHost: '127.0.0.1',
      remotePort: current.record.spec.port,
      localPort: localTunnelPort
    })

    const baseURL = `http://127.0.0.1:${tunnel.localPort}/v1`
    let saved: { updatedAt: string }
    try {
      saved = await aiModelSettingsService.saveManagedProvider(
        {
          providerId,
          label,
          api: 'openai-completions',
          baseURL,
          models: [
            {
              id: current.record.spec.servedModelName,
              ...(contextWindow ? { contextWindow } : {}),
              ...(maxTokens ? { maxTokens } : {}),
              input: inputModalities
            }
          ],
          apiKey
        },
        {
          allowOverwriteProviderId: current.record.linkedProviderId,
          check: auth.check
        }
      )
    } catch (err) {
      await closeManagedTunnel(tunnel.id).catch(() => {})
      throw err
    }

    if (activate) {
      try {
        await aiModelSettingsService.activate(
          { providerId, modelId: current.record.spec.servedModelName },
          { revision: saved.updatedAt, check: auth.check }
        )
      } catch (err) {
        await closeManagedTunnel(tunnel.id).catch(() => {})
        current.record.linkedProviderId = providerId
        current.record.managedTunnelId = undefined
        current.record.managedTunnelPort = undefined
        await saveLlmDeployRecord(current.record)
        throw new Error(
          `提供商「${providerId}」已写入配置但未激活、托管隧道已关闭，请重新接入或在设置页核对（${err instanceof Error ? err.message : String(err)}）`
        )
      }
    }

    current.record.linkedProviderId = providerId
    current.record.managedTunnelId = tunnel.id
    current.record.managedTunnelPort = tunnel.localPort
    await saveLlmDeployRecord(current.record)

    return {
      planId,
      planHash,
      approvalId,
      deployId,
      status: 'succeeded',
      deployStatus: 'succeeded',
      verified: true,
      providerId,
      label,
      modelId: current.record.spec.servedModelName,
      baseURL,
      endpointMode,
      tunnelId: tunnel.id,
      keyConfigured: true,
      keyPreview: maskSecretPreview(apiKey),
      authNotice,
      tunnelNotice,
      activated: activate,
      effective: activate ? 'next_start' : 'saved',
      summary: `已通过托管隧道 ${baseURL} 将 ${providerId}/${current.record.spec.servedModelName} 接入 OpsWharf（059）${activate ? '，将在本轮结束后延迟重载生效' : '，未切换当前活跃模型'}。${tunnelNotice}`
    }
  })
}
