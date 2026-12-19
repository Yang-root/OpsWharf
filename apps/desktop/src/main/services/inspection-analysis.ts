import { containerFacts } from '../domain/container-facts'
import type {
  InspectionAnomaly,
  InspectionAnomalySeverity,
  InspectionReport,
  InspectionReportItem,
  ScheduledAnalysisFinding
} from '../../shared/api'

/** 单次提示词上限，避免把整份大报告塞进模型上下文。 */
export const MAX_ANALYSIS_PROMPT_CHARS = 12_000
export const MAX_ANALYSIS_FINDINGS = 5
export const MAX_ANALYSIS_RECOMMENDATIONS = 5

const SEVERITY_ORDER: InspectionAnomalySeverity[] = ['info', 'warning', 'critical']

function normalizeSeverity(value: unknown, fallback: InspectionAnomalySeverity): InspectionAnomalySeverity {
  return SEVERITY_ORDER.includes(value as InspectionAnomalySeverity)
    ? (value as InspectionAnomalySeverity)
    : fallback
}

function containerAnomaly(
  item: InspectionReportItem,
  container: NonNullable<InspectionReportItem['containers']>[number]
): InspectionAnomaly | null {
  if (!containerFacts(container).abnormal) return null
  if (container.health === 'unhealthy') {
    return {
      id: `${item.connectionId}:${container.id}:unhealthy`,
      connectionId: item.connectionId,
      connectionName: item.name,
      kind: 'container-health',
      severity: 'critical',
      title: `容器 ${container.name} 健康检查未通过`,
      detail: `健康状态 unhealthy，容器状态 ${container.state}：${container.status || '无状态描述'}`,
      containerId: container.id,
      containerName: container.name
    }
  }
  if (container.state === 'exited' || container.state === 'dead') {
    return {
      id: `${item.connectionId}:${container.id}:${container.state}`,
      connectionId: item.connectionId,
      connectionName: item.name,
      kind: 'container-health',
      severity: 'critical',
      title: `容器 ${container.name} 未运行`,
      detail: `容器状态 ${container.state}：${container.status || '无状态描述'}`,
      containerId: container.id,
      containerName: container.name
    }
  }
  if (container.state === 'restarting') {
    return {
      id: `${item.connectionId}:${container.id}:restarting`,
      connectionId: item.connectionId,
      connectionName: item.name,
      kind: 'container-health',
      severity: 'warning',
      title: `容器 ${container.name} 反复重启`,
      detail: `容器状态 restarting：${container.status || '无状态描述'}`,
      containerId: container.id,
      containerName: container.name
    }
  }
  return null
}

/**
 * 确定性异常识别：只依据巡检结果，不依赖模型。
 * 连接执行失败也要报出，避免「没有数据」被当成正常。
 */
export function detectInspectionAnomalies(report: InspectionReport): InspectionAnomaly[] {
  const anomalies: InspectionAnomaly[] = []

  for (const item of report.items) {
    if (!item.ok) {
      anomalies.push({
        id: `${item.connectionId}:failed`,
        connectionId: item.connectionId,
        connectionName: item.name,
        kind: 'connection-failed',
        severity: 'warning',
        title: `${item.name} 巡检执行失败`,
        detail: item.error ?? '执行失败，未获取到数据'
      })
      continue
    }
    for (const container of item.containers ?? []) {
      const anomaly = containerAnomaly(item, container)
      if (anomaly) anomalies.push(anomaly)
    }
  }

  return anomalies
}

function cellText(value: unknown): string {
  if (value === null || value === undefined) return 'NULL'
  return String(value).replace(/\s+/g, ' ').slice(0, 80)
}

function queryBlock(item: InspectionReportItem): string[] {
  if (!item.query) return []
  const lines = [`- 列：${item.query.columns.join(', ')}`, `- 总行数：${item.query.rowCount}${item.query.truncated ? '（已截断）' : ''}`]
  for (const row of item.query.rows.slice(0, 5)) {
    lines.push(`  - ${row.map(cellText).join(' | ')}`)
  }
  return lines
}

function redisBlock(item: InspectionReportItem): string[] {
  if (!item.redis) return []
  return item.redis.rows
    .slice(0, 10)
    .map((row) => `  - ${row.map(cellText).join(' | ')}`)
}

function metricsBlock(item: InspectionReportItem): string[] {
  if (!item.metrics) return []
  return [`- 主机指标：${JSON.stringify(item.metrics).slice(0, 600)}`]
}

function containersBlock(item: InspectionReportItem): string[] {
  if (!item.containers) return []
  if (item.containers.length === 0) return ['- 未发现容器']
  return item.containers.slice(0, 50).map(container => {
    const facts = containerFacts(container)
    const note = facts.completed ? '正常退出，不能证明服务可用' :
      facts.missing ?? (facts.abnormal ? '异常' : '健康')
    return `  - ${container.name}（${container.image}）状态=${container.state} 健康=${container.health} 项目=${container.project || '—'}/${container.service || '—'} · ${note}`
  })
}

function reportSection(report: InspectionReport): string[] {
  const lines: string[] = []
  for (const item of report.items) {
    lines.push(`### 连接：${item.name}（${item.type}，${item.ok ? '成功' : '失败'}，${item.durationMs}ms）`)
    if (!item.ok) {
      lines.push(`- 错误：${item.error ?? '未知错误'}`)
    } else {
      lines.push(...queryBlock(item))
      lines.push(...redisBlock(item))
      lines.push(...metricsBlock(item))
      lines.push(...containersBlock(item))
    }
  }
  return lines
}

/** 构造分析提示词；整体截断到固定上限，超出时保留报告前部与约束段。 */
export function buildAnalysisPrompt(report: InspectionReport, anomalies: InspectionAnomaly[]): string {
  const header = [
    '你是只读运维巡检分析助手。基于给定的巡检结果写中文结论，只输出单个 JSON 对象，不要 Markdown 代码块或额外说明。',
    '输出格式：',
    '{"summary":"不超过 200 字的总体结论","findings":[{"severity":"info|warning|critical","title":"不超过 30 字","detail":"不超过 80 字"}],"recommendations":["不超过 80 字"]}',
    '约束：',
    '1. 只能依据给定数据；数据缺失或采集失败必须说明，不能当作正常。',
    '2. 不推断未提供的指标，不编造结论；不确定时写「无法确认」。',
    '3. 不建议执行写操作、重启或删除；只能建议人工排查方向。',
    `4. findings 最多 ${MAX_ANALYSIS_FINDINGS} 条，recommendations 最多 ${MAX_ANALYSIS_RECOMMENDATIONS} 条。`,
    '',
    `模板：${report.templateName}（${report.type}）`,
    `开始时间：${report.startedAt}，总耗时：${report.durationMs}ms，成功 ${report.successCount} / 失败 ${report.failureCount}`,
    '',
    '确定性异常：',
    anomalies.length === 0
      ? '- 未识别到异常'
      : undefined,
    ...anomalies
      .slice(0, 20)
      .map((item) => `- [${item.severity}] ${item.title}：${item.detail}`),
    '',
    '巡检结果：',
    ...reportSection(report)
  ]
    .filter((line): line is string => line !== undefined)
    .join('\n')

  if (header.length <= MAX_ANALYSIS_PROMPT_CHARS) return header
  return `${header.slice(0, MAX_ANALYSIS_PROMPT_CHARS)}\n[报告已截断]`
}

function stripFence(text: string): string {
  const trimmed = text.trim()
  const fenced = /^```(?:json)?\s*([\s\S]*?)```$/i.exec(trimmed)
  return fenced ? fenced[1].trim() : trimmed
}

function parseJsonObject(text: string): Record<string, unknown> | null {
  const body = stripFence(text)
  const start = body.indexOf('{')
  const end = body.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    const value = JSON.parse(body.slice(start, end + 1)) as unknown
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

export interface ParsedAnalysis {
  summary: string
  findings: ScheduledAnalysisFinding[]
  recommendations: string[]
  degraded: boolean
}

/** 容错解析模型输出；无法解析时降级为文本摘要，不伪造结构化结论。 */
export function parseAnalysisResponse(text: string): ParsedAnalysis {
  const clean = text.trim()
  const value = parseJsonObject(clean)
  if (!value) {
    return {
      summary: clean.slice(0, 400),
      findings: [],
      recommendations: [],
      degraded: clean.length > 0
    }
  }

  const summary = typeof value.summary === 'string' ? value.summary.trim().slice(0, 800) : ''
  const findings: ScheduledAnalysisFinding[] = Array.isArray(value.findings)
    ? value.findings
        .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
        .slice(0, MAX_ANALYSIS_FINDINGS)
        .map((item) => ({
          severity: normalizeSeverity(item.severity, 'info'),
          title: typeof item.title === 'string' ? item.title.trim().slice(0, 120) : '',
          detail: typeof item.detail === 'string' ? item.detail.trim().slice(0, 300) : ''
        }))
        .filter((item) => item.title.length > 0)
    : []
  const recommendations = Array.isArray(value.recommendations)
    ? value.recommendations
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim().slice(0, 300))
        .filter(Boolean)
        .slice(0, MAX_ANALYSIS_RECOMMENDATIONS)
    : []

  const degraded = summary.length === 0
  return {
    summary: degraded ? clean.slice(0, 400) : summary,
    findings,
    recommendations,
    degraded
  }
}
