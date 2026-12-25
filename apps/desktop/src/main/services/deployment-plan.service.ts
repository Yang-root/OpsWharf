import { createHash, randomUUID } from 'node:crypto'
import type { ComposeDeployInput, DeploymentPlan, DeployDetail, DeploySummary } from '../../shared/api'
import { assertProjectName, listDockerComposePsRecords, listLocalDockerContainers } from '../connectors/docker.connector'
import { connectSshClient } from '../connectors/ssh.connector'
import { listDeployRecords, nextDeployVersion, readComposeVersion } from '../models/deploy.repository'
import { assertComposeContent, assertDeployEnv, assertDeployHealth, assertDeployTimeout,
  deployContentHash, requestedHostPorts, evaluateAgentServices } from './deploy.model'
import { prepareDeploy, executeDeploy, deployTargetRevision, getDeployDetail, cancelDeploy,
  waitForDeploy, recordRecovery } from './deploy.service'
import { resolveSshTarget } from './ssh.service'
import { withDeploymentLock } from './deployment-lock'
import { applyInit, initOptions, inspectInit, type DockerInitPlan } from './docker-init.service'
import { probeDeployHost } from './deploy-probe.service'

type Payload =
  | { kind: 'docker-init'; init: DockerInitPlan }
  | { kind: 'compose'; input: ComposeDeployInput; rollbackOf?: string; restore?: { version: number; content: string } }

type Stored = { plan: DeploymentPlan; payload: Payload; target: string }
const plans = new Map<string, Stored>()
const ttl = 5 * 60_000

function hash({ plan, payload, target }: Stored) {
  return createHash('sha256').update(JSON.stringify({ ...plan, planHash: '', target, payload })).digest('hex')
}

function remember(record: Stored) {
  for (const [id, entry] of plans) if (entry.plan.expiresAt <= Date.now()) plans.delete(id)
  if (plans.size >= 32) throw Error('待审批计划过多，请稍后重试')
  record.plan.planHash = hash(record)
  plans.set(record.plan.planId, record)
  const expiry = setTimeout(() => plans.delete(record.plan.planId), ttl)
  expiry.unref()
  return structuredClone(record.plan)
}

/** 纯只读窥视私有计划池：不消费、不续期，供 135 预演核验使用。 */
export function peekDeploymentPlan(planId: string, planHash: string): {
  plan: DeploymentPlan
  targetRevision: string
  composeContent?: string
  envKeys?: string[]
  hasRollback: boolean
  dockerInitSatisfied?: boolean
  dockerInitPackages?: string[]
  dockerInitDaemonChanged?: boolean
} | null {
  const entry = plans.get(planId)
  if (!entry || entry.plan.planHash !== planHash || entry.plan.expiresAt <= Date.now()) return null
  if (entry.payload.kind === 'compose') {
    return {
      plan: structuredClone(entry.plan),
      targetRevision: entry.target,
      composeContent: entry.payload.input.composeContent,
      envKeys: entry.payload.input.env.map((v) => v.key),
      hasRollback: Boolean(entry.payload.restore || entry.payload.rollbackOf)
    }
  }
  const { expected } = entry.payload.init
  const satisfied =
    expected.packages.length === 0 &&
    expected.before === expected.after &&
    expected.enabled &&
    expected.active
  return {
    plan: structuredClone(entry.plan),
    targetRevision: entry.target,
    hasRollback: false,
    dockerInitSatisfied: satisfied,
    dockerInitPackages: [...expected.packages],
    dockerInitDaemonChanged: expected.before !== expected.after
  }
}

async function targetInfo(connectionId: string, revision: string) {
  if (!revision) throw Error('请重新选择 SSH 任务范围')
  const { connection } = await resolveSshTarget(connectionId, revision)
  return {
    target: deployTargetRevision(connection),
    base: { connectionId, connectionName: connection.name, revision, env: connection.env,
      planId: randomUUID(), planHash: '', expiresAt: Date.now() + ttl }
  }
}

export async function planDockerInit(connectionId: string, revision: string, signal: AbortSignal,
  size?: unknown, count?: unknown, mirror?: unknown) {
  const { base, target } = await targetInfo(connectionId, revision)
  const report = await probeDeployHost({ connectionId }, revision)
  const init = await inspectInit(report, initOptions(report, size, count, mirror), signal)
  const { expected, options } = init
  const changes = [
    expected.packages.length ? options.manager + ' 使用已配置仓库安装 ' + expected.packages.join('、') : '已安装，跳过软件包安装',
    expected.before === expected.after ? '保留 daemon.json' :
      (expected.before === 'absent' ? '新建' : '备份并合并') + ' daemon.json，重启可能中断容器',
    ...(options.registryMirror ? ['保留现有镜像源并确保包含 ' + options.registryMirror] : []),
    ...(options.logMaxSizeMB ? ['json-file 最大 ' + options.logMaxSizeMB + ' MiB × ' + options.logMaxFiles] : []),
    expected.enabled ? '已启用开机启动' : '启用 Docker 开机启动',
    expected.active ? '服务当前运行中' : '启动 Docker 服务'
  ]
  return remember({ target, payload: { kind: 'docker-init', init }, plan: {
    ...base, kind: 'docker-init', changes,
    steps: ['核对系统、权限和配置指纹', '安装缺失组件', '校验并应用配置', '验证服务、引擎及 Compose'],
    rollback: '验证失败时尝试恢复原配置并验活。不会卸载软件包或关闭服务，残留变更需人工核对。'
  } })
}

export async function planCompose(raw: ComposeDeployInput, revision: string, rollbackVersion?: unknown, rollbackOf?: string) {
  const source = rollbackOf ? await scopedDetail(raw.connectionId, rollbackOf, revision) : undefined
  if (source && (source.status !== 'failed' || source.recovery?.status === 'rolled_back' ||
    source.targetRevision !== revision || rollbackVersion === undefined)) throw Error('仅允许恢复同目标尚未恢复的失败部署')
  const input: ComposeDeployInput = {
    connectionId: raw.connectionId, project: assertProjectName(source?.project ?? raw.project),
    composeContent: source ? '' : assertComposeContent(raw.composeContent), env: assertDeployEnv(raw.env),
    health: assertDeployHealth(raw.health), timeoutMs: assertDeployTimeout(raw.timeoutMs)
  }
  const { connectionId, project } = input
  const { base, target } = await targetInfo(connectionId, revision)
  const report = await probeDeployHost({ connectionId }, revision)
  if (report.blockers.length) throw Error(report.blockers.join('；'))
  const version = await nextDeployVersion(connectionId, project)
  if (source && version !== source.version + 1) throw Error('项目已存在更新的版本，请核对部署历史')
  const payload: Extract<Payload, { kind: 'compose' }> = { kind: 'compose', input }
  if (rollbackVersion !== undefined) {
    if (typeof rollbackVersion !== 'number' || !Number.isInteger(rollbackVersion) || rollbackVersion < 1 ||
        rollbackVersion >= version) throw Error('回滚版本无效')
    const prior = (await listDeployRecords(200, true)).find(row => row.connectionId === connectionId &&
      row.project === project && row.version === rollbackVersion)
    if (!prior || prior.status !== 'succeeded' || prior.healthStatus !== 'passed') throw Error('回滚版本缺少成功核验记录')
    const content = await readComposeVersion(connectionId, project, rollbackVersion)
    if (!content || deployContentHash({ ...input, composeContent: content, targetRevision: target }) !== prior.contentHash) {
      throw Error('回滚归档、目标、环境变量或核验参数与原回执不匹配')
    }
    if (source) {
      input.composeContent = assertComposeContent(content)
      payload.rollbackOf = source.id
    } else payload.restore = { version: rollbackVersion, content }
  }
  return remember({ target, payload, plan: {
    ...base, kind: 'compose', project, version,
    steps: ['核对主机与版本', '上传临时配置并校验 Compose 和端口', 'compose up -d --no-build --remove-orphans --pull missing', '观察容器与健康检查'],
    changes: ['项目 ' + project + ' v' + version + '，可能重建容器、删除孤立容器',
      '环境变量键：' + (input.env.map(v => v.key).join(', ') || '无'),
      (input.health.type === 'compose' ? 'Compose 服务状态' : 'HTTP ' + input.health.url) +
      '，观察 ' + input.health.windowMs / 1000 + ' 秒，部署超时 ' + input.timeoutMs / 1000 + ' 秒'],
    rollback: source ? '手动恢复失败部署 ' + source.id + ' 至已核验的 v' + rollbackVersion +
      ' 配置，不恢复数据卷或保证可变标签内容，恢复失败由人工接管。' :
      payload.restore ? '健康检查明确失败后重新部署已核验的 v' + payload.restore.version +
      ' 配置，不恢复卷数据或保证可变镜像标签内容。失败时人工接管。' : '未授权自动回滚，失败后人工核对。'
  } })
}

export interface PlanAuthorization {
  connectionId: string
  revision: string
  planId: string
  planHash: string
  kind: DeploymentPlan['kind']
  signal: AbortSignal
  check: (includesRecovery?:boolean) => void
  approve: (plan: DeploymentPlan, detail: string, approvalId: string) => Promise<boolean>
}

function approvalText({ plan, payload }: Stored) {
  const lines = ['目标：' + plan.connectionName + '（' + plan.env + '） ' + plan.connectionId,
    '计划：' + plan.planId, '计划哈希：' + plan.planHash, '有效期至 ' + new Date(plan.expiresAt).toISOString(),
    ...plan.steps, ...plan.changes, plan.rollback]
  if (payload.kind === 'compose') {
    lines.push('----- Compose 全文 -----', payload.input.composeContent)
    if (payload.restore) lines.push('----- 恢复配置 -----', payload.restore.content)
  }
  return lines.join('\n')
}

export async function applyDeployment(auth: PlanAuthorization) {
  const entry = plans.get(auth.planId)
  if (!entry || entry.plan.connectionId !== auth.connectionId || entry.plan.kind !== auth.kind ||
      entry.plan.revision !== auth.revision || auth.planHash !== entry.plan.planHash) {
    throw Error('计划无效、过期或目标不匹配，请重新规划')
  }
  // 确认前即消费，避免两次并发请求复用授权。
  plans.delete(auth.planId)
  const { plan, payload, target } = entry
  function check() {
    auth.signal.throwIfAborted()
    auth.check(payload.kind==='compose' && !!(payload.restore || payload.rollbackOf))
    if (plan.expiresAt <= Date.now() || hash({ plan, payload, target }) !== auth.planHash) {
      throw Error('部署计划已过期或发生变化，请重新规划')
    }
  }
  check()
  const approvalId = randomUUID()
  if (!await auth.approve(structuredClone(plan), approvalText(entry), approvalId)) {
    throw Error('用户拒绝执行部署或审批超时')
  }
  check()
  return withDeploymentLock(plan.connectionId, async owner => {
    const current = await targetInfo(plan.connectionId, plan.revision)
    if (current.target !== target || current.base.env !== plan.env || current.base.connectionName !== plan.connectionName) {
      throw Error('目标已变化，请重新规划')
    }
    check()
    const meta = { planId: plan.planId, planHash: plan.planHash, approvalId }
    if (payload.kind === 'docker-init') {
      const result = await applyInit(plan.connectionId, plan.revision, payload.init, auth.signal, check)
      return { ...meta, ...result }
    }
    const { input, restore } = payload
    const run = async (content: string, rollbackOf?: string) => {
      // 主动作审批限时启动，批准的恢复动作与当前执行共用锁和取消信号。
      const gate = rollbackOf ? () => { auth.signal.throwIfAborted(); auth.check(true) } : check
      gate()
      const preview = await prepareDeploy({ ...input, composeContent: content },
        { origin: 'agent', revision: plan.revision, check: gate })
      if (preview.version !== Number(plan.version) + (rollbackOf ? 1 : 0) ||
          preview.connectionId !== plan.connectionId || preview.project !== input.project ||
          preview.contentHash !== deployContentHash({ ...input, composeContent: content, targetRevision: target })) {
        throw Error('目标、项目、内容或版本已变化，请重新预览')
      }
      await verifyPorts(input, preview.ports, plan.revision)
      gate()
      const { deployId } = await executeDeploy({ previewId: preview.previewId, approvalId,
        confirmedName: plan.connectionName }, { owner, planHash: plan.planHash, rollbackOf: rollbackOf ?? payload.rollbackOf })
      const stop = () => { void cancelDeploy(deployId).catch(() => {}) }
      auth.signal.addEventListener('abort', stop, { once: true })
      try {
        if (auth.signal.aborted) stop()
        await waitForDeploy(deployId)
        return await getDeployDetail(deployId)
      } finally { auth.signal.removeEventListener('abort', stop) }
    }
    const original = await run(input.composeContent)
    if (payload.rollbackOf) {
      const passed = original.status === 'succeeded' && original.healthStatus === 'passed'
      await recordRecovery(payload.rollbackOf, {
        status: passed ? 'rolled_back' : 'manual_takeover', deployId: original.id,
        reason: passed ? '手动恢复配置并重新验活通过' : '手动回滚未确认成功，请人工接管'
      })
    }
    if (original.status !== 'succeeded' || original.healthStatus !== 'passed') {
      let recovery: NonNullable<DeploySummary['recovery']> = {
        status: 'manual_takeover', reason: '执行未确认成功，请核对原部署，勿重复提交'
      }
      if (restore && original.status === 'failed' && original.healthStatus === 'failed' &&
          original.healthFailureConfirmed && !auth.signal.aborted) {
        try {
          const recovered = await run(restore.content, original.id)
          recovery = recovered.status === 'succeeded' && recovered.healthStatus === 'passed'
            ? { status: 'rolled_back', deployId: recovered.id, reason: '原部署失败，已恢复指定配置并重新验活' }
            : { status: 'manual_takeover', deployId: recovered.id, reason: '恢复部署未通过核验，请人工接管' }
        } catch {
          recovery.reason = '回滚无法完成，请核对目标、权限及部署历史'
        }
      }
      await recordRecovery(original.id, recovery)
      original.recovery = recovery
    }
    return { ...meta, ...deploymentReceipt(original), planHash: plan.planHash }
  })
}

async function verifyPorts(input: ComposeDeployInput, published: string[], revision: string) {
  const ports = requestedHostPorts(published.filter(p => !p.endsWith('/udp'))).map(Number)
  const report = await probeDeployHost({ connectionId: input.connectionId, ports }, revision)
  const blockers = report.blockers.filter(s => !s.startsWith('TCP 端口已监听'))
  if (blockers.length) throw Error(blockers.join('；'))
  const busy = report.ports.filter(p => p.state === 'listening')
  if (!busy.length) return
  const { target } = await resolveSshTarget(input.connectionId, revision)
  const client = await connectSshClient(target)
  try {
    const containers = await listLocalDockerContainers(client)
    for (const { port } of busy) {
      const binding = new RegExp(':' + port + '->\\d+/tcp(?:,|$)')
      const owners = containers.filter(c => binding.test(c.ports))
      if (!owners.length || owners.some(c => c.project !== input.project)) {
        throw Error('TCP 端口 ' + port + ' 已占用，无法确认属于本项目')
      }
    }
  } finally { client.end() }
}

function deploymentReceipt(row: DeployDetail) {
  return { deployId: row.id, project: row.project, version: row.version, status: row.status,
    healthStatus: row.healthStatus, recovery: row.recovery, planHash: row.planHash,
    rollbackOf: row.rollbackOf, steps: row.steps.map(({ id, status }) => ({ id, status })),
    summary: row.recovery?.reason ?? ('部署状态 ' + row.status + '，健康检查 ' + row.healthStatus) }
}

async function scopedDetail(connectionId: string, deployId: string, revision: string) {
  const row = await getDeployDetail(deployId)
  if (row.connectionId !== connectionId || (row.targetRevision && row.targetRevision !== revision)) throw Error('部署记录不存在或目标已变化')
  return row
}

export async function deploymentStatus(connectionId: string, deployId: string, revision: string) {
  return deploymentReceipt(await scopedDetail(connectionId, deployId, revision))
}

export async function deploymentLogs(connectionId: string, deployId: string, revision: string) {
  const row = await scopedDetail(connectionId, deployId, revision)
  // 远端任意文本可能包含密钥，只回传已知类别计数和本地详情引用。
  const lines = row.logs.split(/\r?\n/).filter(Boolean)
  return { ...deploymentReceipt(row), lineCount: lines.length,
    errorLines: lines.filter(line => /error|failed|denied|unhealthy/i.test(line)).length,
    logRef: { type: 'deployment', deployId: row.id } }
}

export async function verifyDeployment(connectionId: string, deployId: string, revision: string, signal: AbortSignal,localSocket=true) {
  const row = await scopedDetail(connectionId, deployId, revision)
  if (row.targetRevision !== revision || !row.expectedServices?.length || row.status === 'running') {
    throw Error('当前记录缺少可复验的目标、服务清单或终态')
  }
  const expected = row.expectedServices
  return withDeploymentLock(connectionId, async () => {
    if (await nextDeployVersion(connectionId, row.project) !== row.version + 1) throw Error('项目已有新部署，请核对最新记录')
    const { target } = await resolveSshTarget(connectionId, revision)
    signal.throwIfAborted()
    const client = await connectSshClient(target)
    try {
      for (let i = 0; i < 2; i++) {
        signal.throwIfAborted()
        const rows = await listDockerComposePsRecords(client, row.project, localSocket)
        if (!evaluateAgentServices(rows, expected).ok) {
          return { deployId, ok: false, summary: '当前项目服务缺失或容器健康状态未通过' }
        }
        if (i === 0) await new Promise(resolve => setTimeout(resolve, 1000))
      }
      signal.throwIfAborted()
      return { deployId, ok: true, summary: '当前 Compose 项目容器连续两次通过，未复验 HTTP 或版本一致性，原回执保持不变' }
    } finally { client.end() }
  })
}
