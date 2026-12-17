import type {
  DiagnosisFinding,
  DiagnosisLogSource,
  DiagnosisSeverity,
  DiagnosisStep,
  QueryCell,
  SshMetrics
} from '../../shared/api'
import { DIAGNOSIS_STEP_IDS, type SqlDialect } from './diagnosis-templates'

/** 长查询阈值：活动会话持续 10 秒以上。 */
export const LONG_QUERY_SECONDS = 10

const SYSTEM_ERROR_PATTERN = /error|critical|panic|fatal|oom|out of memory|killed process/i
const AUTH_FAILURE_PATTERN =
  /failed password|authentication failure|invalid user|pam_unix.*authentication failure/i

interface LogLines {
  lines: string[]
  totalLines: number
  truncated: boolean
}

/** 去掉 \r 与末尾空行，只保留最近 maxLines 行。 */
export function splitLogLines(raw: string, maxLines = 200): LogLines {
  const all = raw
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .filter((line) => line.trim().length > 0)
  const totalLines = all.length
  const truncated = totalLines > maxLines
  return {
    lines: truncated ? all.slice(totalLines - maxLines) : all,
    totalLines,
    truncated
  }
}

/** 按固定日志来源匹配异常行，不解析或执行日志内容。 */
export function matchLogLines(source: DiagnosisLogSource, lines: readonly string[]): string[] {
  const pattern = source === 'auth' ? AUTH_FAILURE_PATTERN : SYSTEM_ERROR_PATTERN
  return lines.filter((line) => pattern.test(line))
}

export function extractLogSignals(
  source: DiagnosisLogSource,
  lines: readonly string[]
): Record<string, number> {
  const matched = matchLogLines(source, lines)
  return source === 'auth'
    ? { logLineCount: lines.length, authFailureCount: matched.length }
    : { logLineCount: lines.length, logErrorCount: matched.length }
}

function ratio(used: number | null, total: number | null): number | null {
  if (used === null || total === null || total <= 0) return null
  return Math.round((used / total) * 1000) / 10
}

/** 主机指标信号；缺失值不写入，规则会自动跳过。 */
export function extractMetricsSignals(metrics: SshMetrics): Record<string, number> {
  const signals: Record<string, number> = {}
  if (metrics.load1 !== null && Number.isFinite(metrics.load1)) {
    signals.load1 = metrics.load1
    if (metrics.cpuCount !== null && metrics.cpuCount > 0) {
      signals.loadPerCpu = Math.round((metrics.load1 / metrics.cpuCount) * 100) / 100
    }
  }
  const memory = ratio(metrics.memoryUsed, metrics.memoryTotal)
  if (memory !== null) signals.memoryPercent = memory
  const disk = ratio(metrics.diskUsed, metrics.diskTotal)
  if (disk !== null) signals.diskPercent = disk
  if (metrics.uptimeSeconds !== null && metrics.uptimeSeconds >= 0) {
    signals.hostUptimeSeconds = metrics.uptimeSeconds
  }
  return signals
}

function columnIndex(columns: readonly string[], name: string): number {
  return columns.findIndex((column) => column.toLowerCase() === name.toLowerCase())
}

function cellNumber(row: readonly QueryCell[], index: number): number | null {
  if (index < 0) return null
  const value = row[index]
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

function rowNumber(
  columns: readonly string[],
  row: readonly QueryCell[],
  name: string
): number | null {
  return cellNumber(row, columnIndex(columns, name))
}

function withConnectionPercent(
  signals: Record<string, number>,
  max: number | null,
  current: number | null
): void {
  if (max !== null) signals.maxConnections = max
  if (current !== null) signals.currentConnections = current
  if (max !== null && current !== null && max > 0) {
    signals.connectionPercent = Math.round((current / max) * 1000) / 10
  }
}

function mysqlStatusSignals(
  columns: readonly string[],
  rows: readonly QueryCell[][]
): Record<string, number> {
  const nameIndex = columnIndex(columns, 'Variable_name')
  const valueIndex = columnIndex(columns, 'Value')
  const nameAt = nameIndex >= 0 ? nameIndex : 0
  const valueAt = valueIndex >= 0 ? valueIndex : 1
  const map = new Map<string, number>()
  for (const row of rows) {
    const name = row[nameAt]
    if (typeof name !== 'string') continue
    const value = cellNumber(row, valueAt)
    if (value !== null) map.set(name.toUpperCase(), value)
  }

  const signals: Record<string, number> = {}
  const uptime = map.get('UPTIME')
  if (uptime !== undefined) signals.dbUptimeSeconds = uptime
  const connected = map.get('THREADS_CONNECTED')
  if (connected !== undefined) signals.threadsConnected = connected
  const running = map.get('THREADS_RUNNING')
  if (running !== undefined) signals.threadsRunning = running
  const slow = map.get('SLOW_QUERIES')
  if (slow !== undefined) signals.slowQueries = slow
  return signals
}

function postgresStatusSignals(
  columns: readonly string[],
  rows: readonly QueryCell[][]
): Record<string, number> {
  const first = rows[0]
  if (!first) return {}
  const signals: Record<string, number> = {}
  const max = rowNumber(columns, first, 'max_connections')
  const current = rowNumber(columns, first, 'current_connections')
  withConnectionPercent(signals, max, current)
  const active = rowNumber(columns, first, 'active_connections')
  if (active !== null) signals.activeCount = active
  const uptime = rowNumber(columns, first, 'uptime_seconds')
  if (uptime !== null) signals.dbUptimeSeconds = uptime
  return signals
}

/** 把固定 SQL 的结果转成可判定信号；无法识别的列直接跳过。 */
export function extractQuerySignals(
  stepId: string,
  dialect: SqlDialect,
  columns: readonly string[],
  rows: readonly QueryCell[][]
): Record<string, number> {
  if (stepId === DIAGNOSIS_STEP_IDS.dbStatus) {
    return dialect === 'mysql'
      ? mysqlStatusSignals(columns, rows)
      : postgresStatusSignals(columns, rows)
  }

  if (stepId === DIAGNOSIS_STEP_IDS.dbCapacity) {
    const first = rows[0]
    if (!first) return {}
    const signals: Record<string, number> = {}
    withConnectionPercent(
      signals,
      rowNumber(columns, first, 'max_connections'),
      rowNumber(columns, first, 'current_connections')
    )
    return signals
  }

  if (stepId === DIAGNOSIS_STEP_IDS.dbActivity) {
    const durationIndex = columnIndex(columns, 'duration_seconds')
    let longQueryCount = 0
    if (durationIndex >= 0) {
      for (const row of rows) {
        const duration = cellNumber(row, durationIndex)
        if (duration !== null && duration >= LONG_QUERY_SECONDS) longQueryCount += 1
      }
    }
    return { activeCount: rows.length, longQueryCount }
  }

  if (stepId === DIAGNOSIS_STEP_IDS.dbLocks) {
    return { lockWaitCount: rows.length }
  }

  return {}
}

interface HighRule {
  key: string
  label: string
  warning: number
  critical: number
  unit: string
  titles: [string, string]
  advice: string
}

interface LowRule {
  key: string
  label: string
  threshold: number
  title: string
  advice: string
}

export const HIGH_RULES: readonly HighRule[] = [
  {
    key: 'memoryPercent',
    label: '内存使用率',
    warning: 80,
    critical: 90,
    unit: '%',
    titles: ['主机内存使用率偏高', '主机内存使用率过高'],
    advice: '检查异常进程、缓存与 swap 使用情况'
  },
  {
    key: 'diskPercent',
    label: '磁盘使用率',
    warning: 80,
    critical: 90,
    unit: '%',
    titles: ['主机磁盘使用率偏高', '主机磁盘使用率过高'],
    advice: '清理日志与临时文件，评估归档或扩容'
  },
  {
    key: 'loadPerCpu',
    label: '每核负载',
    warning: 1,
    critical: 2,
    unit: '',
    titles: ['CPU 负载偏高', 'CPU 负载过高'],
    advice: '对比 CPU 核数，排查高 CPU 进程'
  },
  {
    key: 'authFailureCount',
    label: '认证失败次数',
    warning: 5,
    critical: 20,
    unit: ' 次',
    titles: ['认证失败偏多', '认证失败密集'],
    advice: '检查来源 IP、账号锁定与登录爆破风险'
  },
  {
    key: 'logErrorCount',
    label: '系统日志错误数',
    warning: 10,
    critical: 50,
    unit: ' 条',
    titles: ['系统日志错误偏多', '系统日志错误密集'],
    advice: '查看错误上下文与关联服务的运行状态'
  },
  {
    key: 'connectionPercent',
    label: '数据库连接使用率',
    warning: 75,
    critical: 90,
    unit: '%',
    titles: ['数据库连接接近上限', '数据库连接耗尽风险'],
    advice: '检查连接池配置、空闲连接与未释放连接'
  },
  {
    key: 'longQueryCount',
    label: '长查询数量',
    warning: 1,
    critical: 5,
    unit: ' 个',
    titles: ['存在长查询', '长查询堆积'],
    advice: '结合活动会话查看执行计划与阻塞情况'
  },
  {
    key: 'lockWaitCount',
    label: '锁等待数量',
    warning: 1,
    critical: 5,
    unit: ' 个',
    titles: ['存在锁等待', '锁等待堆积'],
    advice: '检查长事务与阻塞源，确认后再处理'
  }
]

const LOW_RULES: LowRule[] = [
  {
    key: 'dbUptimeSeconds',
    label: '数据库运行时长',
    threshold: 300,
    title: '数据库近期重启',
    advice: '核对维护窗口、崩溃日志与重启原因'
  },
  {
    key: 'hostUptimeSeconds',
    label: '主机运行时长',
    threshold: 300,
    title: '主机近期重启',
    advice: '核对重启记录、内核日志与监控告警'
  }
]

function roundValue(value: number, unit: string): number {
  if (unit === '%') return Math.round(value * 10) / 10
  if (unit === '') return Math.round(value * 100) / 100
  return Math.round(value)
}

export function formatSignalValue(value: number, unit: string): string {
  return `${roundValue(value, unit)}${unit}`
}

export function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds))
  if (total >= 3600) return `${Math.floor(total / 3600)} 小时 ${Math.floor((total % 3600) / 60)} 分钟`
  if (total >= 60) return `${Math.floor(total / 60)} 分钟`
  return `${total} 秒`
}

function severityOf(rule: HighRule, value: number): DiagnosisSeverity | null {
  if (value >= rule.critical) return 'critical'
  if (value >= rule.warning) return 'warning'
  return null
}

const SEVERITY_ORDER: Record<DiagnosisSeverity, number> = {
  critical: 0,
  warning: 1,
  info: 2
}

/** 按固定阈值生成发现；同一信号只产生一条，证据指向所在步骤。 */
export function evaluateFindings(steps: readonly DiagnosisStep[]): DiagnosisFinding[] {
  const findings: DiagnosisFinding[] = []

  for (const step of steps) {
    const signals = step.signals
    if (!signals) continue

    for (const rule of HIGH_RULES) {
      const value = signals[rule.key]
      if (typeof value !== 'number' || !Number.isFinite(value)) continue
      const severity = severityOf(rule, value)
      if (!severity) continue
      const threshold = severity === 'critical' ? rule.critical : rule.warning
      findings.push({
        id: `${rule.key}:${step.id}`,
        severity,
        title: severity === 'critical' ? rule.titles[1] : rule.titles[0],
        detail: `${step.connectionName}：${rule.label}为 ${formatSignalValue(
          value,
          rule.unit
        )}，达到${severity === 'critical' ? '严重' : '警告'}阈值 ${formatSignalValue(
          threshold,
          rule.unit
        )}。建议：${rule.advice}。`,
        evidenceStepIds: [step.id]
      })
    }

    for (const rule of LOW_RULES) {
      const value = signals[rule.key]
      if (typeof value !== 'number' || !Number.isFinite(value)) continue
      if (value < 0 || value >= rule.threshold) continue
      findings.push({
        id: `${rule.key}:${step.id}`,
        severity: 'info',
        title: rule.title,
        detail: `${step.connectionName}：${rule.label}仅 ${formatDuration(
          value
        )}，低于 ${formatDuration(rule.threshold)}，疑似近期重启。建议：${rule.advice}。`,
        evidenceStepIds: [step.id]
      })
    }
  }

  return findings.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity])
}

/** 结论完全由本地规则生成，不依赖模型。 */
export function buildConclusion(
  findings: readonly DiagnosisFinding[],
  steps: readonly DiagnosisStep[]
): string {
  const critical = findings.filter((item) => item.severity === 'critical').length
  const warning = findings.filter((item) => item.severity === 'warning').length
  const info = findings.filter((item) => item.severity === 'info').length
  const evidence = steps.filter((step) => step.status === 'ok' || step.status === 'warn').length
  const failed = steps.filter((step) => step.status === 'error' || step.status === 'skipped').length

  if (evidence === 0) {
    return '诊断未能采集到有效证据，请检查连接、权限与日志路径。'
  }

  const titles = findings
    .filter((item) => item.severity !== 'info')
    .slice(0, 3)
    .map((item) => item.title)
    .join('；')

  let conclusion: string
  if (critical + warning > 0) {
    conclusion = `发现 ${critical} 个严重问题、${warning} 个警告：${titles}；共采集 ${evidence} 项证据`
  } else if (info > 0) {
    const infoTitles = findings
      .filter((item) => item.severity === 'info')
      .slice(0, 3)
      .map((item) => item.title)
      .join('；')
    conclusion = `未发现严重异常，存在 ${info} 条提示：${infoTitles}；共采集 ${evidence} 项证据`
  } else {
    conclusion = `未发现明显异常；共采集 ${evidence} 项证据`
  }

  if (failed > 0) conclusion += `，${failed} 项未能采集`
  return `${conclusion}。`
}

/** 只根据本地结构化信号分支，日志正文不参与选择工具。 */
export function triageReason(id: string, steps: readonly DiagnosisStep[]): string | null {
  const ids = DIAGNOSIS_STEP_IDS
  if (id !== ids.systemLog && id !== ids.dbActivity) return ''
  const host = id === ids.systemLog
  const relevant = steps.filter(s => host ? s.id === ids.sshMetrics : s.kind === 'sql')
  if (!relevant.length || relevant.some(s => s.status === 'error' || !s.signals || !Object.keys(s.signals).length)) {
    return host ? '主机指标采集不完整' : '数据库基础信息采集不完整'
  }
  const finding = evaluateFindings(relevant)[0]
  if (finding) return finding.title
  if (!host) {
    if (!relevant.some(s => Number.isFinite(s.signals?.connectionPercent))) return '连接使用率未知'
    const load = steps.find(s => s.id === ids.sshMetrics)?.signals?.loadPerCpu
    if (load !== undefined && load >= 1) return '主机负载偏高，核对数据库活动'
  }
  return null
}

export const GROUP_METRICS = ['loadPerCpu', 'memoryPercent', 'diskPercent'] as const

export function groupConclusion(steps: DiagnosisStep[]): string {
  const failed = steps.filter(s => s.status === 'error').length
  if (failed === steps.length) return '全部主机采集失败，无法比较资源状态。请检查 SSH 连接与权限。'
  const partial = steps.filter(s => s.status !== 'error' &&
    GROUP_METRICS.some(key => s.signals?.[key] === undefined)).length
  const parts = ['共 ' + steps.length + ' 台，完整采集 ' + (steps.length - failed - partial) +
    ' 台，部分缺失 ' + partial + ' 台，失败 ' + failed + ' 台。']
  for (const rule of HIGH_RULES) {
    if (!GROUP_METRICS.some(key => key === rule.key)) continue
    const names = steps.filter(s => {
      const value = s.signals?.[rule.key]
      return value !== undefined && severityOf(rule, value)
    }).map(s => s.connectionName)
    if (names.length) {
      parts.push(rule.label + (names.length > 1 ? '多台超限' : '单台超限') + '（' + names.join('、') + '）。')
    }
  }
  if (parts.length === 1) parts.push('已采集的资源指标均未达到警告阈值。')
  return parts.join('')
}
