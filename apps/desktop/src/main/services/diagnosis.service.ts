import { randomUUID } from 'node:crypto'
import type {
  DiagnosisEvidence,
  DiagnosisReport,
  DiagnosisRunInput,
  DiagnosisStep,
  DiagnosisTarget
} from '../../shared/api'
import { appendAiAudit, summarizeAuditArgs } from '../ai/audit'
import { readConnections, type StoredConnection } from '../models/connection.repository'
import { runQuery } from './query.service'
import {
  buildConclusion,
  evaluateFindings,
  extractLogSignals,
  extractMetricsSignals,
  extractQuerySignals,
  matchLogLines
} from './diagnosis.model'
import {
  DIAGNOSIS_STEP_IDS,
  findDiagnosisPlaybook,
  listDiagnosisPlaybooks,
  resolveDiagnosisSteps,
  type DiagnosisStepDefinition,
  type SqlDialect
} from './diagnosis-templates'
import { readConnectionLogTail, readConnectionMetrics } from './ssh.service'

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
  if (signals.memoryPercent !== undefined) parts.push(`内存 ${signals.memoryPercent}%`)
  if (signals.diskPercent !== undefined) parts.push(`磁盘 ${signals.diskPercent}%`)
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

async function executeSshMetrics(connectionId: string): Promise<StepResult> {
  const metrics = await readConnectionMetrics(connectionId)
  const signals = extractMetricsSignals(metrics)
  return {
    status: 'ok',
    summary: metricsSummary(signals),
    signals,
    evidence: { kind: 'metrics', metrics }
  }
}

async function executeSshLog(
  connectionId: string,
  source: 'system' | 'auth'
): Promise<StepResult> {
  const tail = await readConnectionLogTail(connectionId, source)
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

async function executeStep(
  step: DiagnosisStepDefinition,
  connection: StoredConnection,
  dialect: SqlDialect | null
): Promise<StepResult> {
  if (step.kind === 'ssh-metrics') return executeSshMetrics(connection.id)
  if (step.kind === 'ssh-log') {
    return executeSshLog(connection.id, step.logSource ?? 'system')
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
export async function runDiagnosis(input: DiagnosisRunInput): Promise<DiagnosisReport> {
  const playbook = findDiagnosisPlaybook(input.playbookId)
  if (!playbook) throw new Error('诊断剧本不存在')

  const connections = await readConnections()
  const ssh = resolveConnection(connections, input.sshConnectionId, 'ssh')
  const sql = resolveConnection(connections, input.sqlConnectionId, 'sql')

  if (playbook.requires.includes('ssh') && !ssh) {
    throw new Error('请选择 SSH 连接')
  }
  if (playbook.requires.includes('sql') && !sql) {
    throw new Error('请选择数据库连接')
  }

  const dialect = sql && SQL_TYPES.has(sql.type) ? (sql.type as SqlDialect) : null
  const stepsToRun = resolveDiagnosisSteps(playbook, dialect)
  const startedAt = new Date().toISOString()
  const started = Date.now()
  const steps: DiagnosisStep[] = []

  for (const definition of stepsToRun) {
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
      continue
    }

    const stepStarted = Date.now()
    try {
      const result = await executeStep(definition, connection, dialect)
      const step: DiagnosisStep = {
        id: definition.id,
        title: definition.title,
        kind: definition.kind,
        connectionId: connection.id,
        connectionName: connection.name,
        status: result.status,
        durationMs: Date.now() - stepStarted,
        summary: result.summary,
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
    conclusion: buildConclusion(findings, finalSteps),
    scopeConnectionIds: targets.map((item) => item.connectionId)
  }
}
