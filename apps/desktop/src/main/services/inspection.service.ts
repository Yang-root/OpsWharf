import { containerFacts } from '../domain/container-facts'
import { writeFile } from 'node:fs/promises'
import { BrowserWindow, dialog } from 'electron'
import type {
  InspectionContainerHealth,
  InspectionExportInput,
  InspectionExportResult,
  InspectionReport,
  InspectionReportItem,
  InspectionRunInput,
  InspectionTemplateSummary,
  InspectionType,
  QueryCell,
  SshMetrics
} from '../../shared/api'
import { readConnections } from '../models/connection.repository'
import { listDockerContainers } from '../connectors/docker.connector'
import { connectSshClient } from '../connectors/ssh.connector'
import {
  findInspectionTemplate,
  listInspectionTemplates,
  toRedisReport,
  type InspectionTemplate
} from './inspection-templates'
import { runQuery } from './query.service'
import { readInspectionInfo } from './redis.service'
import { readConnectionMetrics, resolveSshTarget } from './ssh.service'

const MAX_INSPECTION_CONNECTIONS = 10

const TYPE_LABEL: Record<InspectionType, string> = {
  mysql: 'MySQL',
  postgres: 'PostgreSQL',
  redis: 'Redis',
  ssh: 'SSH'
}

export function getInspectionTemplates(): InspectionTemplateSummary[] {
  return listInspectionTemplates()
}

type TemplateData = Pick<InspectionReportItem, 'query' | 'redis' | 'metrics' | 'containers'>

/** 只读 docker ps；不执行任何容器动作。 */
async function readContainerHealth(connectionId: string, revision: string): Promise<InspectionContainerHealth[]> {
  const { target, connection } = await resolveSshTarget(connectionId)
  if (connection.updatedAt !== revision) throw new Error('连接已更新，请重新巡检')
  const client = await connectSshClient(target)
  try {
    const containers = await listDockerContainers(client)
    return containers.map((item) => ({
      id: item.id,
      name: item.name,
      image: item.image,
      state: item.state,
      health: item.health,
      project: item.project,
      service: item.service,
      status: item.status
    }))
  } finally {
    client.end()
  }
}

async function runTemplate(
  template: InspectionTemplate,
  connectionId: string,
  revision: string
): Promise<TemplateData> {
  if (template.sql) {
    const result = await runQuery({ connectionId, sql: template.sql })
    return {
      query: {
        columns: result.columns,
        rows: result.rows,
        rowCount: result.rowCount,
        truncated: result.truncated
      }
    }
  }

  if (template.redisSection) {
    const text = await readInspectionInfo(connectionId, template.redisSection)
    return { redis: toRedisReport(template.redisSection, text) }
  }

  if (template.docker === 'container-health') {
    return { containers: await readContainerHealth(connectionId, revision) }
  }

  if (template.type === 'ssh') {
    return { metrics: await readConnectionMetrics(connectionId) }
  }

  throw new Error('巡检模板缺少执行定义')
}

/**
 * 批量巡检：先校验全部连接的存在性与类型，再逐台串行执行。
 * 单台失败只标记该项，不影响其他主机；不执行任何写操作。
 */
export async function runInspection(input: InspectionRunInput, revisions?: Record<string,string>): Promise<InspectionReport> {
  const template = findInspectionTemplate(input.templateId)
  if (!template) throw new Error('巡检模板不存在')

  const ids = [...new Set(input.connectionIds)].filter(Boolean)
  if (ids.length === 0) throw new Error('请选择至少一个连接')
  if (ids.length > MAX_INSPECTION_CONNECTIONS) {
    throw new Error(`单次巡检最多 ${MAX_INSPECTION_CONNECTIONS} 个连接`)
  }

  const connections = await readConnections()
  const targets = ids.map((id) => {
    const connection = connections.find((item) => item.id === id)
    if (!connection) throw new Error(`连接不存在：${id}`)
    if (connection.type !== template.type) {
      throw new Error(`连接「${connection.name}」类型与巡检模板不匹配`)
    }
    return connection
  })

  const startedAt = new Date().toISOString()
  const started = Date.now()
  const items: InspectionReportItem[] = []

  for (const connection of targets) {
    const itemStarted = Date.now()
    const sample = (missing?: string) => template.docker === 'container-health' ? {
      containerSample: { source: 'docker-ps' as const, collectedAt: new Date().toISOString(),
        targetRevision: connection.updatedAt, missing }
    } : {}
    try {
      if (revisions && (!revisions[connection.id] || revisions[connection.id] !== connection.updatedAt))
        throw new Error('连接已变化，请核对目标后重新保存巡检计划')
      const data = await runTemplate(template, connection.id, connection.updatedAt)
      const missing = data.containers?.length
        ? [...new Set(data.containers.map(c => containerFacts(c).missing).filter(Boolean))].join('、') || undefined
        : '未发现容器'
      items.push({
        connectionId: connection.id,
        name: connection.name,
        type: template.type,
        ok: true,
        durationMs: Date.now() - itemStarted,
        ...sample(missing),
        ...data
      })
    } catch (error) {
      items.push({
        connectionId: connection.id,
        name: connection.name,
        type: template.type,
        ok: false,
        ...sample('采集失败'),
        durationMs: Date.now() - itemStarted,
        error: error instanceof Error ? error.message : String(error)
      })
    }
  }

  const successCount = items.filter((item) => item.ok).length
  return {
    templateId: template.id,
    templateName: template.name,
    type: template.type,
    startedAt,
    durationMs: Date.now() - started,
    successCount,
    failureCount: items.length - successCount,
    items
  }
}

function formatCell(value: QueryCell | string): string {
  if (value === null) return 'NULL'
  return String(value).replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>')
}

function toMarkdownTable(columns: string[], rows: (QueryCell | string)[][]): string[] {
  const lines = [
    `| ${columns.map(formatCell).join(' | ')} |`,
    `| ${columns.map(() => '---').join(' | ')} |`
  ]
  for (const row of rows) {
    lines.push(`| ${row.map(formatCell).join(' | ')} |`)
  }
  return lines
}

function formatBytes(value: number | null): string {
  if (value === null || value < 0) return '—'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let size = value
  let unit = 0
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024
    unit += 1
  }
  return `${size.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`
}

function formatPercent(used: number | null, total: number | null): string {
  if (used === null || total === null || total <= 0) return '—'
  return `${((used / total) * 100).toFixed(1)}%`
}

function formatDuration(seconds: number | null): string {
  if (seconds === null || seconds < 0) return '—'
  const days = Math.floor(seconds / 86400)
  const hours = Math.floor((seconds % 86400) / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  if (days > 0) return `${days} 天 ${hours} 小时`
  if (hours > 0) return `${hours} 小时 ${minutes} 分钟`
  return `${minutes} 分钟`
}

const CONTAINER_HEALTH_LABEL: Record<InspectionContainerHealth['health'], string> = {
  healthy: '健康',
  unhealthy: '不健康',
  starting: '启动中',
  none: '无检查'
}

function containerRows(containers: InspectionContainerHealth[]): string[][] {
  return containers.map((item) => [
    item.name,
    item.state,
    CONTAINER_HEALTH_LABEL[item.health] ?? item.health,
    [item.project, item.service].filter(Boolean).join(' / ') || '—',
    item.image
  ])
}

function metricsRows(metrics: SshMetrics): string[][] {
  return [
    [
      '负载 (1/5/15m)',
      `${metrics.load1 ?? '—'} / ${metrics.load5 ?? '—'} / ${metrics.load15 ?? '—'}`
    ],
    ['CPU 核数', metrics.cpuCount === null ? '—' : String(metrics.cpuCount)],
    [
      '内存',
      `${formatBytes(metrics.memoryUsed)} / ${formatBytes(metrics.memoryTotal)}（${formatPercent(
        metrics.memoryUsed,
        metrics.memoryTotal
      )}）`
    ],
    [
      '磁盘',
      `${formatBytes(metrics.diskUsed)} / ${formatBytes(metrics.diskTotal)}（${formatPercent(
        metrics.diskUsed,
        metrics.diskTotal
      )}）`
    ],
    ['运行时长', formatDuration(metrics.uptimeSeconds)],
    [
      '累计流量',
      `接收 ${formatBytes(metrics.netRxBytes)} · 发送 ${formatBytes(metrics.netTxBytes)}`
    ]
  ]
}

function toMarkdown(report: InspectionReport): string {
  const lines: string[] = [
    `# 巡检报告：${report.templateName}`,
    '',
    `- 类型：${TYPE_LABEL[report.type]}`,
    `- 开始时间：${new Date(report.startedAt).toLocaleString()}`,
    `- 总耗时：${report.durationMs}ms`,
    `- 结果：成功 ${report.successCount} / 失败 ${report.failureCount}`,
    ''
  ]

  for (const item of report.items) {
    lines.push(
      `## ${item.name}（${item.ok ? '成功' : '失败'} · ${item.durationMs}ms）`,
      ''
    )

    const sample = item.containerSample
    if (sample) lines.push(['Docker ps', sample.collectedAt, '连接修订 ' + sample.targetRevision,
      sample.missing].filter(Boolean).join(' · '), '')
    if (!item.ok) {
      lines.push(`> 失败：${item.error ?? '未知错误'}`, '')
      continue
    }

    if (item.query) {
      lines.push(...toMarkdownTable(item.query.columns, item.query.rows), '')
      if (item.query.truncated) {
        lines.push(`> 结果已截断，共 ${item.query.rowCount} 行`, '')
      }
    }
    if (item.redis) {
      lines.push(...toMarkdownTable(item.redis.columns, item.redis.rows), '')
    }
    if (item.metrics) {
      lines.push(...toMarkdownTable(['指标', '值'], metricsRows(item.metrics)), '')
    }
    if (item.containers) {
      lines.push(
        ...toMarkdownTable(
          ['容器', '状态', '健康', '项目 / 服务', '镜像'],
          containerRows(item.containers)
        ),
        ''
      )
      if (item.containers.length === 0) {
        lines.push('> 未发现容器', '')
      }
    }
  }

  return `${lines.join('\n').trimEnd()}\n`
}

async function saveReport(
  defaultName: string,
  extension: 'json' | 'md',
  content: string
): Promise<InspectionExportResult> {
  const name = defaultName.toLowerCase().endsWith(`.${extension}`)
    ? defaultName
    : `${defaultName}.${extension}`
  const options = {
    defaultPath: name,
    filters: [{ name: extension === 'md' ? 'Markdown' : 'JSON', extensions: [extension] }]
  }
  const focused = BrowserWindow.getFocusedWindow()
  const result = focused
    ? await dialog.showSaveDialog(focused, options)
    : await dialog.showSaveDialog(options)

  if (result.canceled || !result.filePath) return { saved: false }

  await writeFile(result.filePath, content, 'utf8')
  return { saved: true, path: result.filePath }
}

export async function exportInspectionReport(
  input: InspectionExportInput
): Promise<InspectionExportResult> {
  if (input.format === 'markdown') {
    return saveReport(input.defaultName, 'md', toMarkdown(input.report))
  }

  const payload = {
    exportedAt: new Date().toISOString(),
    ...input.report
  }
  return saveReport(input.defaultName, 'json', JSON.stringify(payload, null, 2))
}
