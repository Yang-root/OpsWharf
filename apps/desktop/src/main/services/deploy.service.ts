import { randomUUID } from 'node:crypto'
import type { Client, SFTPWrapper } from 'ssh2'
import type {
  ComposeDeployInput,
  DeployComposeVersionInput,
  DeployDetail,
  DeployEnvVar,
  DeployEvent,
  DeployExecuteInput,
  DeployExecuteResult,
  DeployHealthInput,
  DeployPreview,
  DeployQueryInput,
  DeployStatus,
  DeploySummary,
  Environment
} from '../../shared/api'
import { appendAiAudit } from '../ai/audit'
import {
  archiveComposeVersion,
  getDeployRecord,
  listDeployRecords,
  nextDeployVersion,
  readComposeVersion,
  recoverInterruptedDeployments,
  saveDeployRecord
} from '../models/deploy.repository'
import type { StoredConnection } from '../models/connection.repository'
import {
  assertProjectName,
  listDockerComposePsRecords,
  listDockerContainers,
  listLocalDockerContainers,
  probeDockerDaemon,
  probeHttpHealth,
  runComposeConfig,
  startComposeUp,
  toFriendlyDockerMessage
} from '../connectors/docker.connector'
import {
  connectSshClient,
  openSftp,
  resolveSftpPath,
  startSshScript,
  writeSshFile,
  type SshScriptResult,
  type SshTarget
} from '../connectors/ssh.connector'
import {
  assertComposeContent,
  assertDeployEnv,
  assertDeployHealth,
  assertDeployTimeout,
  assertResolvedDeployPath,
  buildDeploySteps,
  deployContentHash,
  deployPreviewRelativeDir,
  deployRelativeDir,
  DEPLOY_PREVIEW_TTL_MS,
  evaluateComposeHealth,
  evaluateAgentServices,
  evaluateHttpHealth,
  findPortConflicts,
  parseComposeConfig,
  parseDfAvailableKb,
  requestedHostPorts,
  usedHostPorts,
  pollHealth,
  renderEnvFile,
  skipPendingSteps,
  updateDeployStep,
  type ComposeValidationResult
} from './deploy.model'
import { resolveSshTarget } from './ssh.service'
import { claimDeployment } from './deployment-lock'

const LOG_TAIL_LIMIT = 32 * 1024

export function deployTargetRevision(c: StoredConnection): string {
  return JSON.stringify([c.id, c.type, c.host, c.port, c.username, c.hostKeyFingerprint ?? '', c.updatedAt])
}

interface PendingDeploy {
  validation: ComposeValidationResult
  check?: () => void
  targetRevision: string
  preview: DeployPreview
  origin: 'ui' | 'agent'
  connectionName: string
  env: Environment
  composeContent: string
  envVars: DeployEnvVar[]
  health: DeployHealthInput
  timeoutMs: number
  expiresAtMs: number
}

interface DeployRuntime {
  summary: DeploySummary
  logs: string
}

const pendingDeploys = new Map<string, PendingDeploy>()
const deployments = new Map<string, DeployRuntime>()
const activeDeploys = new Map<string, { cancel: () => void }>()
const deployTasks = new Map<string, Promise<void>>()
let recoveryPromise: Promise<number> | null = null

let eventSink: ((event: DeployEvent) => void) | null = null

/** T7 控制器注册后，把部署事件广播到渲染进程。 */
export function setDeployEventSink(sink: ((event: DeployEvent) => void) | null): void {
  eventSink = sink
}

function emit(event: DeployEvent): void {
  eventSink?.(event)
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function tail(current: string, chunk: string): string {
  const next = current + chunk
  return next.length > LOG_TAIL_LIMIT ? next.slice(-LOG_TAIL_LIMIT) : next
}

function cloneSummary(summary: DeploySummary): DeploySummary {
  return { ...summary, steps: summary.steps.map((step) => ({ ...step })) }
}

/** 启动恢复只执行一次；不自动续跑，running 记录统一改为 interrupted。 */
export async function initializeDeployService(): Promise<void> {
  if (!recoveryPromise) recoveryPromise = recoverInterruptedDeployments()
  await recoveryPromise
}

/* ------------------------------ SFTP 与远程路径 ------------------------------ */

/** 逐级创建目录；已存在时 SFTP 会报错，最终以 realpath 校验为准。 */
async function ensureRemoteDir(sftp: SFTPWrapper, path: string): Promise<void> {
  const parts = path.replace(/\/+$/, '').split('/').filter(Boolean)
  let current = path.startsWith('/') ? '' : '.'
  for (const part of parts) {
    current = `${current}/${part}`
    const target = current
    await new Promise<void>((resolve) => {
      sftp.mkdir(target, { mode: 0o700 }, () => resolve())
    })
  }
}

function removeRemoteFile(sftp: SFTPWrapper, path: string): Promise<void> {
  return new Promise((resolve) => {
    sftp.unlink(path, () => resolve())
  })
}

function removeRemoteDir(sftp: SFTPWrapper, path: string): Promise<void> {
  return new Promise((resolve) => {
    sftp.rmdir(path, () => resolve())
  })
}

async function validateComposeOnRemote(
  client: Client,
  sftp: SFTPWrapper,
  dir: string,
  project: string,
  composeContent: string,
  env: DeployEnvVar[],
  localSocket: boolean
): Promise<ComposeValidationResult> {
  const file = `${dir}/compose.yaml`
  const envFile = `${dir}/.env`
  try {
    await writeSshFile(sftp, file, composeContent, 0o600)
    await writeSshFile(sftp, envFile, renderEnvFile(env), 0o600)
    const raw = await runComposeConfig(client, { project, dir, file, envFile, localSocket })
    return parseComposeConfig(raw)
  } finally {
    await removeRemoteFile(sftp, file)
    await removeRemoteFile(sftp, envFile)
    await removeRemoteDir(sftp, dir)
  }
}

/** R5：端口冲突与磁盘空间只做预览告警，不阻断；读取失败不伪装成通过。 */
async function collectPreflightWarnings(
  client: Client,
  requestedPorts: string[],
  localSocket: boolean
): Promise<string[]> {
  const warnings: string[] = []

  try {
    const containers = await (localSocket ? listLocalDockerContainers : listDockerContainers)(client)
    const conflicts = findPortConflicts(
      requestedHostPorts(requestedPorts),
      usedHostPorts(containers.map((item) => item.ports))
    )
    for (const port of conflicts) {
      warnings.push(`端口 ${port} 已被现有容器占用，compose up 可能失败`)
    }
  } catch {
    warnings.push('无法读取现有容器端口，端口冲突未检查')
  }

  try {
    let stdout = ''
    const handle = startSshScript(client, {
      command: 'df -kP "$HOME"',
      timeoutMs: 8_000,
      onOutput: (stream, chunk) => {
        if (stream === 'stdout') stdout += chunk
      }
    })
    const result = await handle.done
    if (result.exitCode === 0) {
      const availableKb = parseDfAvailableKb(stdout)
      if (availableKb !== null && availableKb < 1_048_576) {
        warnings.push(
          `磁盘可用空间不足 1 GB（当前 ${Math.round(availableKb / 1024)} MB），部署可能失败`
        )
      }
    }
  } catch {
    // 磁盘检查失败不阻断预览；真正的写入失败会在上传步骤暴露
  }

  return warnings
}

async function validateComposeForPreview(
  target: SshTarget,
  connectionId: string,
  project: string,
  previewId: string,
  composeContent: string,
  env: DeployEnvVar[],
  localSocket: boolean,
  check?: () => void
): Promise<ComposeValidationResult> {
  const client = await connectSshClient(target)
  try {
    const sftp = await openSftp(client)
    if (!sftp) throw new Error('SFTP 不可用，无法校验 Compose')

    const home = await resolveSftpPath(sftp, '.')
    const relative = deployPreviewRelativeDir(connectionId, project, previewId)
    const dir = `${home.replace(/\/+$/, '')}/${relative}`
    check?.()
    await ensureRemoteDir(sftp, dir)

    const resolved = await resolveSftpPath(sftp, dir)
    assertResolvedDeployPath(home, relative, resolved)
    check?.()
    const validation = await validateComposeOnRemote(
      client,
      sftp,
      resolved,
      project,
      composeContent,
      env,
      localSocket
    )
    const preflight = await collectPreflightWarnings(client, validation.ports, localSocket)
    return { ...validation, warnings: [...validation.warnings, ...preflight] }
  } finally {
    client.end()
  }
}

/* -------------------------------- 预览与执行 -------------------------------- */

export async function prepareDeploy(
  input: ComposeDeployInput,
  options: { origin?: 'ui' | 'agent'; revision?: string; check?: () => void } = {}
): Promise<DeployPreview> {
  if (!input || typeof input !== 'object') throw new Error('部署参数无效')
  const connectionId = typeof input.connectionId === 'string' ? input.connectionId.trim() : ''
  if (!connectionId) throw new Error('连接 ID 不能为空')

  const project = assertProjectName(typeof input.project === 'string' ? input.project : '')
  const composeContent = assertComposeContent(input.composeContent)
  const env = assertDeployEnv(input.env)
  const health = assertDeployHealth(input.health)
  const timeoutMs = assertDeployTimeout(input.timeoutMs)
  const origin = options.origin === 'agent' ? 'agent' : 'ui'

  // resolveSshTarget 同时校验连接存在、类型为 SSH、且已保存凭据
  const { connection, target } = await resolveSshTarget(connectionId, options.revision)
  options.check?.()
  const previewId = randomUUID()
  const config = await validateComposeForPreview(
    target,
    connection.id,
    project,
    previewId,
    composeContent,
    env,
    origin === 'agent',
    options.check
  )

  const contentHash = deployContentHash({
    targetRevision: deployTargetRevision(connection),
    connectionId: connection.id,
    project,
    composeContent,
    env,
    health,
    timeoutMs
  })
  const expiresAtMs = Date.now() + DEPLOY_PREVIEW_TTL_MS
  const preview: DeployPreview = {
    previewId,
    expiresAt: new Date(expiresAtMs).toISOString(),
    connectionId: connection.id,
    connectionName: connection.name,
    env: connection.env,
    project,
    version: await nextDeployVersion(connection.id, project),
    composeContent,
    images: config.images,
    ports: config.ports,
    envKeys: env.map((item) => item.key),
    warnings: config.warnings,
    health,
    timeoutMs,
    contentHash
  }

  prunePending()
  pendingDeploys.set(previewId, {
    validation: config,
    check: options.check,
    targetRevision: deployTargetRevision(connection),
    preview,
    origin,
    connectionName: connection.name,
    env: connection.env,
    composeContent,
    envVars: env,
    health,
    timeoutMs,
    expiresAtMs
  })
  if (origin === 'agent') setTimeout(() => pendingDeploys.delete(previewId), DEPLOY_PREVIEW_TTL_MS).unref()

  return preview
}

function prunePending(): void {
  const now = Date.now()
  for (const [id, item] of pendingDeploys) {
    if (item.expiresAtMs <= now) pendingDeploys.delete(id)
  }
}

async function resolvePreviewTarget(pending: PendingDeploy) {
  const resolved = await resolveSshTarget(pending.preview.connectionId)
  const { connection } = resolved
  if (
    connection.name !== pending.connectionName ||
    connection.env !== pending.env ||
    deployTargetRevision(connection) !== pending.targetRevision
  ) {
    throw new Error('连接信息已变更，请重新预览')
  }
  return resolved
}

export async function executeDeploy(input: DeployExecuteInput, plan?: {
  owner: symbol; planHash: string; rollbackOf?: string
}): Promise<DeployExecuteResult> {
  if (!input || typeof input !== 'object' || typeof input.previewId !== 'string') {
    throw new Error('执行参数无效')
  }
  const pending = input.previewId ? pendingDeploys.get(input.previewId) : null
  if (!pending) throw new Error('预览不存在或已执行，请重新确认')
  if (Date.now() > pending.expiresAtMs) {
    pendingDeploys.delete(input.previewId)
    throw new Error('预览已过期，请重新确认')
  }

  // 一次性使用：无论后续校验是否通过，同一个 preview 都不能再次部署
  pendingDeploys.delete(input.previewId)

  if (pending.origin === 'agent' && !input.approvalId) {
    throw new Error('Agent 部署缺少审批标识')
  }
  if (pending.origin === 'agent' && !plan) throw Error('Agent 部署缺少已审批的计划')

  const { connection } = await resolvePreviewTarget(pending)
  if (connection.env === 'prod' && input.confirmedName !== connection.name) {
    throw new Error('生产连接需输入连接名确认')
  }

  // 复核哈希：预览与执行之间不允许任何内容在内存中被替换
  const recomputedHash = deployContentHash({
    targetRevision: deployTargetRevision(connection),
    connectionId: pending.preview.connectionId,
    project: pending.preview.project,
    composeContent: pending.composeContent,
    env: pending.envVars,
    health: pending.health,
    timeoutMs: pending.timeoutMs
  })
  if (recomputedHash !== pending.preview.contentHash) {
    throw new Error('部署内容哈希不一致，请重新预览')
  }

  const deployId = randomUUID()
  const summary: DeploySummary = {
    expectedServices: pending.validation.services,
    ...(plan && { planHash: plan.planHash, rollbackOf: plan.rollbackOf, targetRevision: connection.updatedAt }),
    id: deployId,
    connectionId: connection.id,
    connectionName: connection.name,
    env: connection.env,
    project: pending.preview.project,
    version: pending.preview.version,
    contentHash: pending.preview.contentHash,
    status: 'running',
    healthStatus: 'skipped',
    steps: buildDeploySteps(),
    origin: pending.origin,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    durationMs: null,
    approvalId: input.approvalId ?? null
  }
  const runtime: DeployRuntime = { summary, logs: '' }
  // 确认预览版本并持久化成功后，才允许启动部署。
  pending.check?.()
  const lock = claimDeployment(connection.id, plan?.owner)
  try {
    await saveDeployRecord({ ...summary, logs: '' }, true)
  } catch (error) {
    lock.release()
    throw error
  }
  deployments.set(deployId, runtime)
  emit({ deployId, type: 'update', status: 'running' })

  const task = runDeploy(runtime, pending, connection).catch((error) => {
    console.error('部署后台任务异常', errorMessage(error))
  })
  deployTasks.set(deployId, task)
  void task.finally(() => { lock.release(); deployTasks.delete(deployId) })

  return { deployId }
}

function setStep(
  runtime: DeployRuntime,
  id: string,
  status: DeploySummary['steps'][number]['status'],
  detail?: string
): void {
  const at = new Date().toISOString()
  runtime.summary.steps = updateDeployStep(runtime.summary.steps, id, status, at, detail)
  const step = runtime.summary.steps.find((item) => item.id === id)
  emit({
    deployId: runtime.summary.id,
    type: 'update',
    status: runtime.summary.status,
    ...(step ? { step } : {})
  })
}

function failCurrentStep(runtime: DeployRuntime, message: string): void {
  runtime.summary.status = 'failed'
  const running = runtime.summary.steps.find((step) => step.status === 'running')
  if (running) setStep(runtime, running.id, 'failed', message.slice(0, 500))
  else setStep(runtime, 'precheck', 'failed', message.slice(0, 500))
}

async function runDeploy(
  runtime: DeployRuntime,
  pending: PendingDeploy,
  connection: StoredConnection
): Promise<void> {
  const startedAtMs = Date.now()
  let client: Client | null = null
  let sftp: SFTPWrapper | null = null
  let envFile: string | null = null
  let cancelRequested = false
  let upCancel: (() => void) | null = null

  // 整个部署周期都可取消：预检 / 上传阶段只置标志，compose up 阶段直接终止通道
  activeDeploys.set(runtime.summary.id, {
    cancel: () => {
      cancelRequested = true
      upCancel?.()
    }
  })

  try {
    setStep(runtime, 'precheck', 'running')
    // 分配版本和写入运行记录均会让出执行权，建立远程会话前再核对一次。
    const { target } = await resolvePreviewTarget(pending)
    pending.check?.()
    const sshClient = await connectSshClient(target)
    client = sshClient
    const sessionSftp = await openSftp(sshClient)
    if (!sessionSftp) throw new Error('SFTP 不可用，无法上传部署配置')
    sftp = sessionSftp

    const home = await resolveSftpPath(sessionSftp, '.')
    const project = pending.preview.project
    const relative = deployRelativeDir(connection.id, project, runtime.summary.version)
    const expectedDir = `${home.replace(/\/+$/, '')}/${relative}`

    const daemonVersion = await probeDockerDaemon(sshClient, pending.origin === 'agent')
    setStep(runtime, 'precheck', 'succeeded', `Docker ${daemonVersion}`)

    if (cancelRequested) {
      runtime.summary.status = 'cancelled'
      return
    }

    setStep(runtime, 'upload', 'running')
    pending.check?.()
    // 归档失败不应继续远端上传；版本文件同时承担「按版本重新部署」的数据源
    await archiveComposeVersion(
      connection.id,
      project,
      runtime.summary.version,
      pending.composeContent
    )
    await ensureRemoteDir(sessionSftp, expectedDir)
    const resolvedDir = await resolveSftpPath(sessionSftp, expectedDir)
    assertResolvedDeployPath(home, relative, resolvedDir)
    const composeFile = `${resolvedDir}/compose.yaml`
    envFile = `${resolvedDir}/.env`
    await writeSshFile(sessionSftp, composeFile, pending.composeContent, 0o600)
    await writeSshFile(sessionSftp, envFile, renderEnvFile(pending.envVars), 0o600)
    if (pending.origin === 'agent' && !cancelRequested) {
      pending.check?.()
      const config = parseComposeConfig(await runComposeConfig(sshClient,
        { project, dir: resolvedDir, file: composeFile, envFile, localSocket: true }))
      if (config.warnings.length) throw Error('需人工核对高风险配置：' + config.warnings.join('；'))
      for (const field of ['services', 'images', 'ports'] as const) {
        if (JSON.stringify(config[field]) !== JSON.stringify(pending.validation[field])) {
          throw Error('实际服务、镜像或端口与校验结果不同，请重新规划')
        }
      }
    }
    setStep(runtime, 'upload', 'succeeded', `已上传到 ${relative}`)

    if (cancelRequested) {
      runtime.summary.status = 'cancelled'
      return
    }

    setStep(runtime, 'deploy', 'running')
    pending.check?.()
    const handle = startComposeUp(
      sshClient,
      { project, dir: resolvedDir, file: composeFile, envFile, localSocket: pending.origin === 'agent', pullMissing: pending.origin === 'agent' },
      pending.timeoutMs,
      (_stream, chunk) => {
        runtime.logs = tail(runtime.logs, chunk)
        emit({ deployId: runtime.summary.id, type: 'output', chunk })
      }
    )
    upCancel = handle.cancel

    let up: SshScriptResult
    try {
      up = await handle.done
    } finally {
      upCancel = null
    }

    if (up.cancelled) {
      runtime.summary.status = 'cancelled'
      setStep(runtime, 'deploy', 'failed', '部署已取消，远端可能仍处于中间状态')
    } else if (up.timedOut || up.exitCode === null || up.signal) {
      runtime.summary.status = 'failed'
      setStep(runtime, 'deploy', 'failed', '部署超时或回执缺失，命令可能仍在目标机执行')
    } else if (up.exitCode !== 0) {
      runtime.summary.status = 'failed'
      const raw = `${up.stdout}\n${up.stderr}`.trim()
      const detail = raw ? toFriendlyDockerMessage(raw) : '部署命令执行失败'
      setStep(runtime, 'deploy', 'failed', detail.slice(0, 500))
    } else {
      setStep(runtime, 'deploy', 'succeeded')
      if (cancelRequested) runtime.summary.status = 'cancelled'
    }

    if (runtime.summary.status === 'running') {
      setStep(runtime, 'health', 'running')
      // 容器可能在 compose up 返回后立刻退出；单次探到 running 不代表稳定，
      // 连续两次通过才算健康，避免把启动即崩溃的部署误判为成功。
      let stableComposePasses = 0
      let confirmed = false
      const probe = async () => {
        confirmed = false
        try {
          const rows = await listDockerComposePsRecords(sshClient, project, pending.origin === 'agent')
          let evaluation = pending.origin === 'agent'
            ? evaluateAgentServices(rows, pending.validation.services)
            : evaluateComposeHealth(rows)
          if (!evaluation.ok) {
            confirmed = pending.validation.services.every(name => rows.some(row => row.service === name)) &&
              rows.some(row => row.health === 'unhealthy' ||
              (row.state === 'exited' && row.exitCode !== null && row.exitCode !== 0) || row.state === 'dead')
          } else if (pending.health.type === 'http') {
            const code = await probeHttpHealth(sshClient, pending.health.url ?? '')
            evaluation = evaluateHttpHealth(code)
            confirmed = code !== null && !evaluation.ok
          }
          if (!evaluation.ok) {
            stableComposePasses = 0
            return evaluation
          }
          if (++stableComposePasses < 2) return { ok: false, detail: '服务容器已启动，等待稳定确认' }
          return evaluation
        } catch {
          stableComposePasses = 0
          return { ok: false, detail: '无法核对服务状态，请检查连接' }
        }
      }

      const health = await pollHealth(
        probe,
        { windowMs: pending.health.windowMs, intervalMs: pending.health.intervalMs },
        { shouldStop: () => cancelRequested }
      )

      if (health.cancelled || cancelRequested) {
        runtime.summary.status = 'cancelled'
        setStep(runtime, 'health', 'failed', '健康检查已取消')
      } else if (health.passed) {
        runtime.summary.healthStatus = 'passed'
        runtime.summary.status = 'succeeded'
        setStep(runtime, 'health', 'succeeded', health.detail)
      } else {
        runtime.summary.status = 'failed'
        runtime.summary.healthStatus = 'failed'
        runtime.summary.healthFailureConfirmed = confirmed
        setStep(runtime, 'health', 'failed', health.detail)
      }
    }
  } catch (error) {
    failCurrentStep(runtime, errorMessage(error))
  } finally {
    const at = new Date().toISOString()
    if (runtime.summary.status === 'succeeded') {
      runtime.summary.steps = updateDeployStep(
        runtime.summary.steps,
        'result',
        'succeeded',
        at,
        '部署完成 · 健康检查通过'
      )
    } else {
      runtime.summary.steps = skipPendingSteps(
        runtime.summary.steps,
        at,
        runtime.summary.status === 'cancelled' ? '部署已取消，已跳过' : undefined
      )
    }

    // 环境变量值不落盘：部署结束（成功、失败、取消）都尽力删除远端 .env
    if (sftp && envFile) await removeRemoteFile(sftp, envFile)
    if (client) client.end()
    activeDeploys.delete(runtime.summary.id)

    runtime.summary.finishedAt = at
    runtime.summary.durationMs = Math.max(0, Date.now() - startedAtMs)
    deployments.set(runtime.summary.id, runtime)
    try {
      await saveDeployRecord({ ...runtime.summary, logs: runtime.logs })
    } catch (error) {
      console.error('部署历史写入失败', errorMessage(error))
      if (runtime.summary.planHash) {
        runtime.summary.status = 'interrupted'
        runtime.summary.healthFailureConfirmed = false
        runtime.summary.steps = updateDeployStep(runtime.summary.steps, 'result', 'failed', at, '部署历史写入失败，请人工核对')
      }
    }
    await appendDeployAudit(runtime, connection, pending.timeoutMs)
    emit({ deployId: runtime.summary.id, type: 'update', status: runtime.summary.status })
  }
}

const STATUS_LABEL: Record<DeployStatus, string> = {
  running: '执行中',
  succeeded: '部署完成',
  failed: '部署失败',
  cancelled: '已取消',
  interrupted: '已中断'
}

async function appendDeployAudit(
  runtime: DeployRuntime,
  connection: StoredConnection,
  timeoutMs: number
): Promise<void> {
  const summary = runtime.summary
  const ok = summary.status === 'succeeded'
  const failedStep = summary.steps.find((step) => step.status === 'failed')
  const error = ok
    ? undefined
    : failedStep?.detail || STATUS_LABEL[summary.status]

  await appendAiAudit({
    at: summary.finishedAt ?? new Date().toISOString(),
    source: summary.origin === 'agent' ? 'agent' : 'user',
    tool: 'ops_docker_deploy',
    connectionId: connection.id,
    status: ok ? 'ok' : 'error',
    durationMs: summary.durationMs ?? 0,
    // 只记元数据，不写 Compose 全文、环境变量值与部署输出
    args: JSON.stringify({
      connectionName: summary.connectionName,
      env: summary.env,
      project: summary.project,
      version: summary.version,
      contentHash: summary.contentHash.slice(0, 12),
      timeoutMs,
      healthStatus: summary.healthStatus,
      steps: summary.steps.map((step) => ({ id: step.id, status: step.status }))
    }),
    ...(error ? { error } : {}),
    approval: summary.origin === 'agent' ? 'allowed' : 'not_required',
    confirmedBy: '用户'
  })
}

export async function cancelDeploy(deployId: string): Promise<void> {
  const active = activeDeploys.get(deployId)
  if (!active) throw new Error('部署不存在或已结束')
  active.cancel()
}

export async function recordRecovery(deployId: string, recovery: NonNullable<DeploySummary['recovery']>) {
  const detail = await getDeployDetail(deployId)
  if (detail.status === 'running') throw Error('原部署尚无终态')
  await saveDeployRecord({ ...detail, recovery })
  const runtime = deployments.get(deployId)
  if (runtime) runtime.summary.recovery = recovery
  emit({ deployId, type: 'update', status: detail.status })
}

/** Agent 工具与测试等待后台部署结束。 */
export async function waitForDeploy(deployId: string): Promise<void> {
  await deployTasks.get(deployId)
}

export async function listDeploySummaries(input?: DeployQueryInput): Promise<DeploySummary[]> {
  await initializeDeployService()
  const connectionId = typeof input?.connectionId === 'string' ? input.connectionId : ''
  const project = typeof input?.project === 'string' ? input.project : ''
  const requested =
    typeof input?.limit === 'number' && Number.isFinite(input.limit)
      ? Math.trunc(input.limit)
      : 50
  const limit = Math.min(Math.max(requested, 1), 200)

  const stored = await listDeployRecords(200)
  const live = new Map(
    [...deployments.entries()].map(([id, item]) => [id, cloneSummary(item.summary)])
  )
  const merged = stored.map((item) => live.get(item.id) ?? item)
  for (const [id, summary] of live) {
    if (!stored.some((item) => item.id === id)) merged.push(summary)
  }

  return merged
    .filter(
      (item) =>
        (!connectionId || item.connectionId === connectionId) &&
        (!project || item.project === project)
    )
    .sort((a, b) => (b.startedAt ?? '').localeCompare(a.startedAt ?? ''))
    .slice(0, limit)
}

/** 读取归档 Compose；仅用于界面「按版本重新部署」，不返回环境变量值。 */
export async function getDeployComposeVersion(
  input: DeployComposeVersionInput
): Promise<string | null> {
  const connectionId =
    typeof input?.connectionId === 'string' ? input.connectionId.trim() : ''
  if (!connectionId) throw new Error('连接 ID 不能为空')
  const project = assertProjectName(input?.project)
  const version = input?.version
  if (!Number.isInteger(version) || version < 1 || version > 99_999) {
    throw new Error('部署版本号非法')
  }
  return readComposeVersion(connectionId, project, version)
}

export async function getDeployDetail(deployId: string): Promise<DeployDetail> {
  const runtime = deployments.get(deployId)
  if (runtime) return { ...cloneSummary(runtime.summary), logs: runtime.logs }

  await initializeDeployService()
  const record = await getDeployRecord(deployId)
  if (!record) throw new Error('部署记录不存在')
  return record
}

/** 仅供测试清理内存状态；持久化历史由仓储自行管理。 */
export function resetDeployStateForTest(): void {
  pendingDeploys.clear()
  deployments.clear()
  activeDeploys.clear()
  deployTasks.clear()
  recoveryPromise = null
}
