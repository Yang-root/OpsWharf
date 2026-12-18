import { observeProgress } from './task-progress'
import type { ProgressListener } from '../../shared/task-progress'
import { missingHostIndicators } from '../../shared/host-metrics'
import { randomUUID } from 'node:crypto'
import type {
  DiagnosisEvidence,
  DiagnosisReport,
  DiagnosisRunInput,
  DiagnosisStep,
  DiagnosisTarget,
  SshMetrics
} from '../../shared/api'
import { appendAiAudit, summarizeAuditArgs } from '../ai/audit'
import { readConnections, type StoredConnection } from '../models/connection.repository'
import { runQuery } from './query.service'
import {
  GROUP_METRICS,
  groupConclusion,
  buildConclusion,
  triageReason,
  evaluateFindings,
  extractLogSignals,
  extractMetricsSignals,
  extractQuerySignals,
  matchLogLines
} from './diagnosis.model'
import {
  DIAGNOSIS_STEP_IDS,
  groupTargets,
  findDiagnosisPlaybook,
  listDiagnosisPlaybooks,
  resolveDiagnosisSteps,
  type DiagnosisPlaybook,
  type DiagnosisStepDefinition,
  type SqlDialect
} from './diagnosis-templates'
import type { Client } from 'ssh2'
import { readClientLogTail, readConnectionLogTail, readConnectionMetrics, type SshLogTail } from './ssh.service'

export { listDiagnosisPlaybooks }

const SQL_TYPES = new Set(['mysql', 'postgres'])

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

function resolveConnection(
  connections: readonly StoredConnection[],
  id: string | undefined,
  kind: 'ssh' | 'sql'
): StoredConnection | null {
  if (!id) return null
  const connection = connections.find((item) => item.id === id)
  if (!connection) throw new Error(`连接不存在：${id}`)
  if (kind === 'ssh' && connection.type !== 'ssh') {
    throw new Error(`连接「${connection.name}」不是 SSH 类型`)
  }
  if (kind === 'sql' && !SQL_TYPES.has(connection.type)) {
    throw new Error(`连接「${connection.name}」不是 MySQL / PostgreSQL 类型`)
  }
  return connection
}

function targetOf(connection: StoredConnection): DiagnosisTarget {
  return {
    connectionId: connection.id,
    name: connection.name,
    type: connection.type,
    host: connection.host,
    port: connection.port
  }
}

function metricsSummary(signals: Record<string, number>): string {
  const parts: string[] = []
  if (signals.load1 !== undefined) parts.push(`负载 ${signals.load1.toFixed(2)}`)
  if (signals.loadPerCpu !== undefined) parts.push(`每核 ${signals.loadPerCpu.toFixed(2)}`)
  if (signals.memoryPercent !== undefined) parts.push(`内存 ${Number(signals.memoryPercent.toFixed(1))}%`)
  if (signals.diskPercent !== undefined) parts.push(`磁盘 ${Number(signals.diskPercent.toFixed(1))}%`)
  return parts.length > 0 ? parts.join('，') : '指标缺失'
}

function querySummary(stepId: string, signals: Record<string, number>, rowCount: number): string {
  if (stepId === DIAGNOSIS_STEP_IDS.dbStatus) {
    const parts: string[] = []
    if (signals.connectionPercent !== undefined) {
      parts.push(
        `连接 ${signals.currentConnections ?? '—'}/${signals.maxConnections ?? '—'}（${
          signals.connectionPercent
        }%）`
      )
    }
    if (signals.threadsConnected !== undefined) parts.push(`已连接 ${signals.threadsConnected}`)
    if (signals.threadsRunning !== undefined) parts.push(`运行 ${signals.threadsRunning}`)
    if (signals.activeCount !== undefined) parts.push(`活动会话 ${signals.activeCount}`)
    if (signals.slowQueries !== undefined) parts.push(`慢查询累计 ${signals.slowQueries}`)
    return parts.length > 0 ? parts.join('，') : `返回 ${rowCount} 行`
  }

  if (stepId === DIAGNOSIS_STEP_IDS.dbCapacity) {
    if (signals.connectionPercent === undefined) return `返回 ${rowCount} 行`
    return `连接 ${signals.currentConnections ?? '—'}/${signals.maxConnections ?? '—'}（${
      signals.connectionPercent
    }%）`
  }

  if (stepId === DIAGNOSIS_STEP_IDS.dbActivity) {
    return `活动会话 ${signals.activeCount ?? rowCount} 个，长查询 ${
      signals.longQueryCount ?? 0
    } 个`
  }

  if (stepId === DIAGNOSIS_STEP_IDS.dbLocks) {
    return `锁等待 ${signals.lockWaitCount ?? rowCount} 个`
  }

  return `返回 ${rowCount} 行`
}

function auditStep(step: DiagnosisStep, playbookId: string): void {
  void appendAiAudit({
    at: new Date().toISOString(),
    source: 'diagnosis',
    tool: `diagnosis:${step.id}`,
    ...(step.connectionId ? { connectionId: step.connectionId } : {}),
    status: step.status === 'error' ? 'error' : 'ok',
    durationMs: step.durationMs,
    args: summarizeAuditArgs({ playbookId }),
    ...(step.error ? { error: step.error } : {})
  })
}

interface StepResult {
  status: DiagnosisStep['status']
  summary: string
  signals?: Record<string, number>
  evidence?: DiagnosisEvidence
}

async function executeSshMetrics(connection: StoredConnection): Promise<StepResult> {
  const metrics = await readConnectionMetrics(connection.id, connection.updatedAt)
  return describeMetrics(metrics)
}

function describeMetrics(metrics: SshMetrics): StepResult {
  const missing = missingHostIndicators(metrics)
  const signals = extractMetricsSignals(metrics)
  return {
    status: !GROUP_METRICS.some(key => signals[key] !== undefined) ? 'error' : missing ? 'warn' : 'ok',
    summary: [metricsSummary(signals), missing].filter(Boolean).join('，'),
    signals,
    evidence: { kind: 'metrics', metrics }
  }
}

function describeLog(source: 'system' | 'auth', tail: SshLogTail): StepResult {
  const signals = extractLogSignals(source, tail.lines)
  const matched = matchLogLines(source, tail.lines)

  if (tail.lines.length === 0) {
    return {
      status: 'warn',
      summary: '未读取到日志（文件不存在或权限不足）',
      signals
    }
  }

  const label = source === 'auth' ? '认证失败' : '错误'
  return {
    status: matched.length > 0 ? 'warn' : 'ok',
    summary:
      matched.length > 0
        ? `读取 ${tail.lines.length} 行，命中 ${matched.length} 行${label}线索`
        : `读取 ${tail.lines.length} 行，未命中异常关键字`,
    signals,
    evidence: {
      kind: 'log',
      source,
      lines: tail.lines,
      matched: matched.slice(0, 40),
      totalLines: tail.totalLines,
      truncated: tail.truncated
    }
  }
}

async function executeSql(
  connectionId: string,
  dialect: SqlDialect,
  step: DiagnosisStepDefinition,
  sql: string
): Promise<StepResult> {
  const result = await runQuery({ connectionId, sql })
  const signals = extractQuerySignals(step.id, dialect, result.columns, result.rows)
  const evidence: DiagnosisEvidence = {
    kind: 'query',
    columns: result.columns,
    rows: result.rows,
    rowCount: result.rowCount,
    truncated: result.truncated
  }
  return {
    status: 'ok',
    summary: querySummary(step.id, signals, result.rowCount),
    signals,
    evidence
  }
}

/** 事件只允许采集资源指标或容量，不能扩展为日志与活动 SQL。 */
export async function collectIncidentSignals(connection: StoredConnection): Promise<Record<string, number>> {
  if (connection.type === 'ssh') return (await executeSshMetrics(connection)).signals ?? {}
  const dialect = connection.type
  if (dialect !== 'mysql' && dialect !== 'postgres') throw new Error('不支持的连接')
  const id = dialect === 'mysql' ? DIAGNOSIS_STEP_IDS.dbCapacity : DIAGNOSIS_STEP_IDS.dbStatus
  const step = findDiagnosisPlaybook('db-lock')?.steps.find(s => s.id === id)
  if (!step?.sql) throw new Error('容量检查不可用')
  return (await executeSql(connection.id, dialect, step, step.sql[dialect])).signals ?? {}
}

async function executeStep(
  step: DiagnosisStepDefinition,
  connection: StoredConnection,
  dialect: SqlDialect | null
): Promise<StepResult> {
  if (step.kind === 'ssh-metrics') return executeSshMetrics(connection)
  if (step.kind === 'ssh-log') {
    const source = step.logSource ?? 'system'
    return describeLog(source, await readConnectionLogTail(connection.id, source))
  }
  if (!dialect) throw new Error('缺少数据库方言，无法执行 SQL 步骤')
  const sql = step.sql?.[dialect]
  if (!sql) throw new Error(`步骤「${step.title}」不支持当前数据库类型`)
  return executeSql(connection.id, dialect, step, sql)
}

/**
 * 执行诊断剧本：先校验连接，再按固定顺序串行采集。
 * 所有步骤只读；单步失败只标记该步，不中断后续步骤。
 */
export async function runDiagnosis(input: DiagnosisRunInput, onProgress?: ProgressListener): Promise<DiagnosisReport> {
  const playbook = findDiagnosisPlaybook(input.playbookId)
  if (!playbook) throw new Error('诊断剧本不存在')

  const ids = groupTargets(playbook.id, input)
  const connections = await readConnections()
  if (ids) {
    const hosts = ids.map(id => {
      const host = resolveConnection(connections, id, 'ssh')
      if (!host) throw new Error('缺少 SSH 连接')
      return host
    })
    return runHostGroup(hosts, playbook.name, onProgress)
  }
  const ssh = resolveConnection(connections, input.sshConnectionId, 'ssh')
  const sql = resolveConnection(connections, input.sqlConnectionId, 'sql')

  if (playbook.requires.includes('ssh') && !ssh) {
    throw new Error('请选择 SSH 连接')
  }
  if (playbook.requires.includes('sql') && !sql) {
    throw new Error('请选择数据库连接')
  }

  return runPlan(playbook, ssh, sql, executeStep, onProgress)
}

/** 故障取证期间复用当前客户端；缺失的采样不得改用另一条连接补取。 */
export async function diagnoseCollectedHost(
  connection: StoredConnection, client: Client, sample: SshMetrics | null
): Promise<DiagnosisReport> {
  const playbook = findDiagnosisPlaybook('host-resource')
  if (!playbook || connection.type !== 'ssh') throw new Error('主机排查目标或剧本无效')
  return runPlan(playbook, connection, null, async step => {
    if (step.kind === 'ssh-metrics') {
      if (!sample) throw new Error('本次取证未取得主机指标')
      return describeMetrics(sample)
    }
    if (step.kind !== 'ssh-log' || !step.logSource) throw new Error('故障排查不支持此步骤')
    return describeLog(step.logSource, await readClientLogTail(client, step.logSource))
  })
}

async function runPlan(
  playbook: DiagnosisPlaybook,
  ssh: StoredConnection | null,
  sql: StoredConnection | null,
  execute: typeof executeStep,
  onProgress?: ProgressListener
): Promise<DiagnosisReport> {
  const dialect = sql && SQL_TYPES.has(sql.type) ? (sql.type as SqlDialect) : null
  const stepsToRun = resolveDiagnosisSteps(playbook, dialect)
  const startedAt = new Date().toISOString()
  const started = Date.now()
  const steps: DiagnosisStep[] = []

  const notify = observeProgress(onProgress, stepsToRun.length)
  notify(steps)
  const omitted: string[] = []
  for (const definition of stepsToRun) {
    const reason = playbook.id === 'adaptive-triage' ? triageReason(definition.id, steps) : ''
    if (reason === null) {
      omitted.push(definition.title)
      notify(steps, stepsToRun.length - omitted.length)
      continue
    }
    const needSsh = definition.kind !== 'sql'
    const connection = needSsh ? ssh : sql
    if (!connection) {
      steps.push({
        id: definition.id,
        title: definition.title,
        kind: definition.kind,
        connectionId: null,
        connectionName: '未选择',
        status: 'skipped',
        durationMs: 0,
        summary: '缺少可用连接，已跳过'
      })
      notify(steps, stepsToRun.length - omitted.length)
      continue
    }

    const stepStarted = Date.now()
    try {
      const result = await execute(definition, connection, dialect)
      const step: DiagnosisStep = {
        id: definition.id,
        title: definition.title,
        kind: definition.kind,
        connectionId: connection.id,
        connectionName: connection.name,
        status: result.status,
        durationMs: Date.now() - stepStarted,
        summary: reason ? reason + '，追加检查。' + result.summary : result.summary,
        ...(result.signals ? { signals: result.signals } : {}),
        ...(result.evidence ? { evidence: result.evidence } : {})
      }
      steps.push(step)
      auditStep(step, playbook.id)
    } catch (cause) {
      const step: DiagnosisStep = {
        id: definition.id,
        title: definition.title,
        kind: definition.kind,
        connectionId: connection.id,
        connectionName: connection.name,
        status: 'error',
        durationMs: Date.now() - stepStarted,
        summary: '执行失败',
        error: errorMessage(cause)
      }
      steps.push(step)
      auditStep(step, playbook.id)
    }
    notify(steps, stepsToRun.length - omitted.length)
  }

  const findings = evaluateFindings(steps)
  const highlighted = new Set(
    findings
      .filter((item) => item.severity !== 'info')
      .flatMap((item) => item.evidenceStepIds)
  )
  const finalSteps = steps.map((step) =>
    step.status === 'ok' && highlighted.has(step.id) ? { ...step, status: 'warn' as const } : step
  )

  const targets = [
    playbook.requires.includes('ssh') ? ssh : null,
    playbook.requires.includes('sql') ? sql : null
  ]
    .filter((item): item is StoredConnection => item !== null)
    .map(targetOf)

  return {
    id: randomUUID(),
    playbookId: playbook.id,
    playbookName: playbook.name,
    startedAt,
    durationMs: Date.now() - started,
    targets,
    steps: finalSteps,
    findings,
    conclusion: buildConclusion(findings, finalSteps) +
      (omitted.length ? ' 未触发追加检查（' + omitted.join('、') + '）。' : ''),
    scopeConnectionIds: targets.map((item) => item.connectionId)
  }
}

async function runHostGroup(hosts: StoredConnection[], playbookName: string, onProgress?: ProgressListener): Promise<DiagnosisReport> {
  const started = Date.now()
  const steps: DiagnosisStep[] = new Array(hosts.length)
  const notify = observeProgress(onProgress, hosts.length)
  notify([])
  let cursor = 0
  async function collect() {
    while (cursor < hosts.length) {
      const index = cursor++
      const host = hosts[index]
      const start = Date.now()
      const step: DiagnosisStep = {
        id: 'ssh-metrics-' + (index + 1), kind: 'ssh-metrics', title: '主机资源指标',
        connectionId: host.id, connectionName: (index + 1) + ' · ' + host.name,
        durationMs: 0, status: 'error', summary: '指标采集失败'
      }
      try {
        const metrics = await readConnectionMetrics(host.id, host.updatedAt)
        const source = extractMetricsSignals(metrics)
        const signals: Record<string, number> = {}
        for (const key of GROUP_METRICS) {
          if (Number.isFinite(source[key]) && source[key] >= 0) signals[key] = source[key]
        }
        const count = Object.keys(signals).length
        if (!count) {
          step.error = '没有可比较的资源指标'
        } else {
          step.signals = signals
          step.evidence = { kind: 'metrics', metrics }
          const partial = count < GROUP_METRICS.length
          step.summary = (partial ? '部分缺失，' : '') + metricsSummary(signals)
          step.status = partial || evaluateFindings([step]).length ? 'warn' : 'ok'
        }
      } catch {
        step.error = '无法读取资源指标，请检查 SSH 连接和权限'
      }
      step.durationMs = Date.now() - start
      steps[index] = step
      notify(steps.filter(Boolean))
      auditStep(step, 'host-group')
    }
  }
  await Promise.all([collect(), collect()])
  return {
    id: randomUUID(), playbookId: 'host-group', playbookName,
    startedAt: new Date(started).toISOString(), durationMs: Date.now() - started,
    targets: hosts.map(targetOf), scopeConnectionIds: hosts.map(host => host.id),
    steps, findings: evaluateFindings(steps), conclusion: groupConclusion(steps)
  }
}
