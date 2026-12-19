import type {
  ChartAggregation,
  ChartSort,
  ChartType,
  DeployDetail,
  DeployHealthInput,
  DeployPreview,
  DockerActionPreview,
  DockerContainerAction,
  DockerLogsResult,
  DockerOverview,
  MongoQueryResult,
  QueryResult,
  ReleaseApplication,
  ReleaseBatchRecord,
  ReleasePreview,
  ReleasePromotionPreview,
  ReleaseRecord,
  ReleaseRollbackPreview,
  ReleaseTicket,
  RunbookDefinition,
  ScriptRunDetail,
  ScriptRunPreview,
  ScriptVerifyInput,
  ServiceAction,
  ServiceActionPreview,
  ServiceLogsResult,
  ServiceStatus,
  SqlOptimizationReport
} from '../../../../shared/api'

export const PREVIEW_ROWS = 10
export const PREVIEW_KEYS = 10

/** 只向模型返回元数据与少量样例行，完整结果留在工作区。 */
export function summarizeQueryResult(result: QueryResult): Record<string, unknown> {
  return {
    displayedIn: 'workspace',
    note: '完整结果已自动显示在中间工作区的 SQL 结果表。回复只需给出简短结论，不要重复 SQL，也不要罗列或编造数据行。如需图表，调用 ops_render_chart 生成柱状图/折线图/饼图。',
    columns: result.columns,
    returnedRows: result.rows.length,
    rowCount: result.rowCount,
    truncated: result.truncated,
    durationMs: result.durationMs,
    sampleRows: result.rows.slice(0, PREVIEW_ROWS)
  }
}

/** 优化报告只向模型返回摘要，完整计划留在工作区面板。 */
export function summarizeOptimization(report: SqlOptimizationReport): Record<string, unknown> {
  return {
    displayedIn: 'workspace-sql-optimize',
    note: '完整执行计划与优化建议已显示在工作区 SQL 优化面板。回复只给关键结论与 1-3 条建议，不要罗列完整计划、DDL 或编造数据。',
    dialect: report.dialect,
    totalCost: report.totalCost,
    estimatedScanRows: report.totalRows,
    warnings: report.warnings,
    nodes: report.nodes.slice(0, 10),
    suggestions: report.suggestions.slice(0, 8)
  }
}

/** 脚本审批弹层：全文展示，绑定目标、解释器、参数、目录、超时与哈希。 */
export function scriptApprovalDetail(preview: ScriptRunPreview): string {
  const lines = [
    `目标：${preview.connectionName}（${preview.env}）`,
    `脚本：${preview.scriptName}`,
    `解释器：${preview.interpreter}`,
    `工作目录：${preview.workdir || 'home'}`,
    `超时：${Math.round(preview.timeoutMs / 1000)} 秒`,
    `内容哈希：${preview.contentHash.slice(0, 12)}`,
    `参数：${preview.args.length === 0 ? '无' : preview.args.map((arg, index) => `${index + 1}. ${arg}`).join('\n')}`,
    `验证脚本：${preview.verify ? `${preview.verify.interpreter}，${Math.round(preview.verify.timeoutMs / 1000)} 秒` : '无'}`,
    '',
    '----- 脚本全文 -----',
    preview.content,
    ...(preview.verify ? ['', '----- 验证脚本全文 -----', preview.verify.content] : [])
  ]
  return lines.join('\n')
}

export function normalizeScriptVerify(value: unknown): ScriptVerifyInput | undefined {
  if (!value || typeof value !== 'object') return undefined
  const record = value as Record<string, unknown>
  const content = typeof record.content === 'string' ? record.content : ''
  if (!content.trim()) return undefined
  return {
    interpreter: (typeof record.interpreter === 'string'
      ? record.interpreter
      : 'bash') as ScriptVerifyInput['interpreter'],
    content,
    timeoutMs: typeof record.timeoutMs === 'number' ? record.timeoutMs : 30_000
  }
}

/** 只向模型返回状态与输出尾部；完整输出留在工作区。 */
export function summarizeScriptRun(run: ScriptRunDetail): Record<string, unknown> {
  const tail = 4_000
  return {
    displayedIn: 'workspace',
    runId: run.id,
    status: run.status,
    exitCode: run.exitCode,
    verifyStatus: run.verifyStatus,
    durationMs: run.durationMs,
    outputTruncated: run.outputTruncated,
    stdoutTail: run.stdout.slice(-tail),
    stderrTail: run.stderr.slice(-tail),
    verifyOutputTail: run.verifyOutput.slice(-tail),
    cleanupWarning: run.cleanupWarning,
    note: '完整输出已显示在 SSH 脚本面板。退出码 0 不等于目标达成；必须结合 verifyStatus、stderr 与输出给出结论，验证未通过时不要声称已修复。'
  }
}

export const DOCKER_ACTION_LABEL: Record<DockerContainerAction, string> = {
  start: '启动',
  stop: '停止',
  restart: '重启'
}

export function dockerActionApprovalDetail(preview: DockerActionPreview): string {
  return [
    `目标：${preview.connectionName}（${preview.env}）`,
    `容器：${preview.containerName}`,
    `容器 ID：${preview.containerId}`,
    `动作：${DOCKER_ACTION_LABEL[preview.action]}（${preview.action}）`,
    `预览有效期至：${preview.expiresAt}`,
    '',
    '仅执行 docker start / stop / restart，不包含删除、重建、构建或镜像操作。'
  ].join('\n')
}

export function serviceActionApprovalDetail(preview: ServiceActionPreview): string {
  const labels: Record<ServiceAction, string> = {
    start: '启动',
    stop: '停止',
    restart: '重启',
    reload: '重载'
  }
  return [
    `目标：${preview.connectionName}（${preview.env}）`,
    `服务单元：${preview.unit}`,
    `动作：${labels[preview.action]}（${preview.action}）`,
    `当前状态：${preview.currentState}`,
    `预览有效期至：${preview.expiresAt}`,
    '',
    '仅执行 systemctl start / stop / restart / reload，不修改单元文件或配置。'
  ].join('\n')
}

export function summarizeServiceStatus(status: ServiceStatus): Record<string, unknown> {
  return {
    connectionId: status.connectionId,
    unit: status.unit,
    backend: status.backend,
    state: status.state,
    subState: status.subState,
    loadState: status.loadState,
    mainPid: status.mainPid,
    ports: status.ports,
    processCount: status.processes.length,
    detailTail: status.detail.slice(-2_000),
    checkedAt: status.checkedAt,
    note: '状态来自固定 systemctl / ps / ss 模板，不要编造未返回的进程或端口。'
  }
}

export function summarizeRunbook(definition: RunbookDefinition): Record<string, unknown> {
  return {
    id: definition.id,
    name: definition.name,
    version: definition.version,
    description: definition.description,
    builtin: definition.builtin,
    parameters: definition.parameters.map((item) => ({
      name: item.name,
      label: item.label,
      type: item.type,
      required: item.required,
      hasDefault: item.default !== undefined
    })),
    steps: definition.steps.map((item) => ({ id: item.id, title: item.title, tool: item.tool })),
    verification: definition.verification?.map((item) => item.tool) ?? [],
    recovery: definition.recovery?.map((item) => item.tool) ?? []
  }
}

export function runbookApprovalDetail(
  definition: RunbookDefinition,
  connectionName: string,
  env: string,
  values: Record<string, unknown>
): string {
  return [
    `目标：${connectionName}（${env}）`,
    `手册：${definition.name} v${definition.version}`,
    `参数键：${Object.keys(values).join(', ') || '无'}`,
    '',
    ...definition.steps.map((step, index) => `${index + 1}. ${step.title}（${step.tool}）`),
    '',
    '仅执行注册表内工具；写步骤逐项复核，失败即停止。'
  ].join('\n')
}

export function summarizeServiceLogs(
  result: ServiceLogsResult,
  unit: string,
  lines: number
): Record<string, unknown> {
  return {
    displayedIn: 'workspace-service',
    unit,
    source: result.source,
    lines,
    truncated: result.truncated,
    textTail: result.text.slice(-4_000),
    note: '仅返回日志尾部；完整输出已显示在工作区，不要编造未返回的日志行。'
  }
}

export function deployApprovalDetail(preview: DeployPreview): string {
  const seconds = (value: number): number => Math.round(value / 1000)
  const health =
    preview.health.type === 'http'
      ? `HTTP ${preview.health.url ?? ''}（窗口 ${seconds(preview.health.windowMs)} 秒，间隔 ${seconds(preview.health.intervalMs)} 秒）`
      : `Compose 服务状态（窗口 ${seconds(preview.health.windowMs)} 秒，间隔 ${seconds(preview.health.intervalMs)} 秒）`

  return [
    `目标：${preview.connectionName}（${preview.env}）`,
    `项目：${preview.project}（v${preview.version}）`,
    `部署超时：${seconds(preview.timeoutMs)} 秒`,
    `内容哈希：${preview.contentHash.slice(0, 12)}`,
    `镜像：${preview.images.join(', ') || '无'}`,
    `端口：${preview.ports.join(', ') || '无'}`,
    `环境变量键：${preview.envKeys.join(', ') || '无'}`,
    `健康检查：${health}`,
    ...(preview.warnings.length > 0
      ? ['', '风险提示：', ...preview.warnings.map((item) => `- ${item}`)]
      : []),
    '',
    '----- Compose 全文 -----',
    preview.composeContent
  ].join('\n')
}

export function summarizeReleaseApplication(
  application: ReleaseApplication,
  connectionName: string
): Record<string, unknown> {
  return {
    id: application.id,
    name: application.name,
    env: application.env,
    description: application.description,
    connectionId: application.connectionId,
    connectionName,
    project: application.project,
    artifactEnvKey: application.artifactEnvKey,
    envKeys: application.envVars.map((item) => item.key),
    health: application.health.type === 'http' ? `http ${application.health.url ?? ''}` : 'compose',
    autoRollback: application.autoRollback,
    webhookProd: application.webhookProd,
    tagPatterns: application.tagPatterns,
    registry: application.registry
      ? {
          url: application.registry.url,
          username: application.registry.username,
          pull: application.registry.pull,
          hasPassword: application.hasRegistrySecret
        }
      : null,
    verifyImages: application.verifyImages,
    migrationNote: application.migrationNote,
    observation: {
      enabled: application.observation.enabled,
      windowSec: application.observation.windowSec,
      intervalSec: application.observation.intervalSec,
      httpUrl: application.observation.httpUrl,
      maxErrorRatePercent: application.observation.maxErrorRatePercent,
      maxLatencyMs: application.observation.maxLatencyMs,
      errorKeywords: application.observation.errorKeywords
    },
    updatedAt: application.updatedAt
  }
}

export function summarizeReleaseRecord(record: ReleaseRecord): Record<string, unknown> {
  return {
    id: record.id,
    applicationName: record.applicationName,
    env: record.env,
    imageTag: record.imageTag,
    deployId: record.deployId,
    deployVersion: record.deployVersion,
    status: record.status,
    healthStatus: record.healthStatus,
    rollbackOf: record.rollbackOf,
    promotionOf: record.promotionOf,
    planId: record.planId,
    planBatchIndex: record.planBatchIndex,
    ticketId: record.ticketId,
    imageDigests: record.imageDigests,
    precheck: record.precheck
      ? {
          gate: record.precheck.gate,
          checkedAt: record.precheck.checkedAt,
          items: record.precheck.items.map((item) => ({
            id: item.id,
            label: item.label,
            status: item.status,
            detail: item.detail
          })),
          baseline: record.precheck.baseline
        }
      : null,
    observation: record.observation
      ? {
          status: record.observation.status,
          startedAt: record.observation.startedAt,
          finishedAt: record.observation.finishedAt,
          errorRatePercent: record.observation.errorRatePercent,
          latencyAvgMs: record.observation.latencyAvgMs,
          latencyMaxMs: record.observation.latencyMaxMs,
          errorLogHits: record.observation.errorLogHits,
          errorLogMatches: record.observation.errorLogMatches,
          recommendation: record.observation.recommendation,
          warnings: record.observation.warnings,
          message: record.observation.message,
          sampleCount: record.observation.samples.length
        }
      : null,
    trigger: record.trigger,
    autoRollback: record.autoRollback,
    message: record.message,
    startedAt: record.startedAt,
    finishedAt: record.finishedAt
  }
}

export function summarizeReleaseTicket(ticket: ReleaseTicket): Record<string, unknown> {
  return {
    id: ticket.id,
    applicationId: ticket.applicationId,
    applicationName: ticket.applicationName,
    env: ticket.env,
    imageTag: ticket.imageTag,
    status: ticket.status,
    requester: ticket.requester,
    approver: ticket.approver,
    reason: ticket.reason,
    expiresAt: ticket.expiresAt,
    releaseId: ticket.releaseId,
    createdAt: ticket.createdAt
  }
}

export function summarizeReleaseBatch(record: ReleaseBatchRecord): Record<string, unknown> {
  return {
    id: record.id,
    name: record.name,
    env: record.env,
    trigger: record.trigger,
    status: record.status,
    stopOnFailure: record.stopOnFailure,
    intervalMs: record.intervalMs,
    batches: record.batches,
    items: record.items.map((item) => ({
      applicationName: item.applicationName,
      env: item.env,
      imageTag: item.imageTag,
      batchIndex: item.batchIndex,
      status: item.status,
      releaseId: item.releaseId,
      message: item.message
    })),
    message: record.message,
    startedAt: record.startedAt,
    finishedAt: record.finishedAt
  }
}

export function releaseApprovalDetail(
  preview: ReleasePreview | ReleaseRollbackPreview | ReleasePromotionPreview
): string {
  return [
    `目标：${preview.connectionName}（${preview.env}）`,
    `应用：${preview.applicationName}`,
    `项目：${preview.project}（部署 v${preview.deployPreview.version}）`,
    `镜像 tag：${preview.imageTag}`,
    ...(preview.ticketId ? [`审批工单：${preview.ticketId}`] : []),
    ...(preview.artifactChecks.length > 0
      ? [
          '制品校验：',
          ...preview.artifactChecks.map(
            (item) => `- ${item.image} ${item.status}${item.digest ? ` ${item.digest}` : ''}`
          )
        ]
      : []),
    ...(preview.precheck
      ? [
          `发布前检查：${preview.precheck.gate === 'allow' ? '放行' : preview.precheck.gate === 'stop' ? '停止' : '需人工判断'}`,
          ...preview.precheck.items.map(
            (item) =>
              `- [${item.status}] ${item.label}：${item.detail}`
          )
        ]
      : []),
    ...('sourceEnv' in preview
      ? [`晋升来源：${preview.sourceApplicationName}（${preview.sourceEnv}）发布 ${preview.promotionOf}`]
      : []),
    ...('targetDeployVersion' in preview
      ? [`回滚目标部署版本：v${preview.targetDeployVersion}`]
      : []),
    `镜像：${preview.images.join(', ') || '无'}`,
    `端口：${preview.ports.join(', ') || '无'}`,
    `环境变量键：${preview.envKeys.join(', ') || '无'}`,
    ...(preview.warnings.length > 0
      ? ['', '风险提示：', ...preview.warnings.map((item) => `- ${item}`)]
      : []),
    '',
    '发布后按应用健康检查验证；健康失败或部署失败不会记为成功。'
  ].join('\n')
}

export function summarizeDockerOverview(overview: DockerOverview): Record<string, unknown> {
  return {
    displayedIn: 'workspace-docker',
    version: overview.version,
    containerCount: overview.containers.length,
    containers: overview.containers.slice(0, 200).map((item) => ({
      id: item.id.slice(0, 12),
      name: item.name,
      image: item.image,
      state: item.state,
      status: item.status,
      project: item.project,
      service: item.service,
      health: item.health
    })),
    projects: overview.projects,
    warnings: overview.warnings,
    note: '只返回容器元数据；日志请调用 ops_docker_logs，完整概览显示在工作区。'
  }
}

export function summarizeDockerLogs(
  result: DockerLogsResult,
  containerId: string,
  tail: number
): Record<string, unknown> {
  return {
    displayedIn: 'workspace-docker',
    containerId,
    tail,
    truncated: result.truncated,
    textTail: result.text.slice(-4_000),
    note: '仅返回日志尾部；完整输出已显示在工作区，不要编造未返回的日志行。'
  }
}

export function summarizeDeployDetail(detail: DeployDetail): Record<string, unknown> {
  return {
    displayedIn: 'workspace-docker',
    deployId: detail.id,
    status: detail.status,
    healthStatus: detail.healthStatus,
    project: detail.project,
    version: detail.version,
    durationMs: detail.durationMs,
    steps: detail.steps.map((step) => ({
      id: step.id,
      label: step.label,
      status: step.status,
      detail: step.detail
    })),
    logsTail: detail.logs.slice(-4_000),
    note: '健康检查通过仅代表容器或探针可用，不代表业务链路完整；不要写成发布成功。'
  }
}

export const CHART_TYPES: ChartType[] = ['bar', 'line', 'area', 'scatter', 'pie']
export const CHART_AGGREGATIONS: ChartAggregation[] = ['sum', 'avg', 'max', 'min', 'count']
export const CHART_SORTS: ChartSort[] = ['none', 'asc', 'desc']

/** 至少有一个可解析为数字的值，避免把文本列画成全是 0。 */
export function hasNumericValue(result: QueryResult, column: string): boolean {
  const index = result.columns.indexOf(column)
  if (index === -1) return false
  return result.rows.some((row) => {
    const cell = row[index]
    if (typeof cell === 'number') return Number.isFinite(cell)
    if (typeof cell === 'string' && cell.trim() !== '') return Number.isFinite(Number(cell))
    return false
  })
}

export function normalizeDeployEnv(value: unknown): Array<{ key: string; value: string }> {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) throw new Error('参数 env 必须是数组')
  return value.map((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error(`第 ${index + 1} 个环境变量格式无效`)
    }
    const record = item as Record<string, unknown>
    if (typeof record.key !== 'string' || typeof record.value !== 'string') {
      throw new Error(`第 ${index + 1} 个环境变量必须包含字符串 key 与 value`)
    }
    return { key: record.key, value: record.value }
  })
}

export function normalizeDeployHealth(value: unknown): DeployHealthInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('参数 health 必须是 JSON 对象')
  }
  const record = value as Record<string, unknown>
  if (record.type !== 'compose' && record.type !== 'http') {
    throw new Error('health.type 只允许 compose / http')
  }
  if (record.url !== undefined && typeof record.url !== 'string') {
    throw new Error('health.url 必须是字符串')
  }
  if (
    record.windowMs !== undefined &&
    (typeof record.windowMs !== 'number' || !Number.isFinite(record.windowMs))
  ) {
    throw new Error('health.windowMs 必须是数字')
  }
  if (
    record.intervalMs !== undefined &&
    (typeof record.intervalMs !== 'number' || !Number.isFinite(record.intervalMs))
  ) {
    throw new Error('health.intervalMs 必须是数字')
  }

  return {
    type: record.type,
    ...(typeof record.url === 'string' && record.url ? { url: record.url } : {}),
    windowMs: typeof record.windowMs === 'number' ? record.windowMs : 60_000,
    intervalMs: typeof record.intervalMs === 'number' ? record.intervalMs : 3_000
  }
}

export const CONNECTION_ID = {
  type: 'string',
  description: '连接 ID，先调用 ops_list_connections 获取'
} as const

export function requiredString(input: Record<string, unknown>, field: string): string {
  const value = input[field]
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`参数 ${field} 必须是非空字符串`)
  }
  return value
}

export function optionalString(input: Record<string, unknown>, field: string): string | undefined {
  const value = input[field]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw new Error(`参数 ${field} 必须是字符串`)
  return value
}

export function optionalNumber(input: Record<string, unknown>, field: string): number | undefined {
  const value = input[field]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`参数 ${field} 必须是数字`)
  }
  return value
}

export const STORAGE_ADVANCED_FIELDS = [
  'maxDepth',
  'activeMinutes',
  'growthDays',
  'logRetentionDays',
  'archiveRetentionDays',
  'largeFileMb',
  'largeFileAgeDays'
] as const

export type StorageAdvancedField = (typeof STORAGE_ADVANCED_FIELDS)[number]

/** 存储治理的可选数值参数；只收集显式传入的字段。 */
export function storageAdvancedInput(
  input: Record<string, unknown>
): Partial<Record<StorageAdvancedField, number>> {
  const result: Partial<Record<StorageAdvancedField, number>> = {}
  for (const field of STORAGE_ADVANCED_FIELDS) {
    const value = optionalNumber(input, field)
    if (value !== undefined) result[field] = value
  }
  return result
}

export function optionalObject(
  input: Record<string, unknown>,
  field: string
): Record<string, unknown> | undefined {
  const value = input[field]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`参数 ${field} 必须是 JSON 对象`)
  }
  return value as Record<string, unknown>
}

export function summarizeMongoResult(result: MongoQueryResult): Record<string, unknown> {
  return {
    displayedIn: 'workspace-mongodb',
    note: '完整结果已自动显示在中间工作区的 MongoDB 结果表。回复只需给出简短结论，不要重复查询条件或罗列文档内容。',
    returnedRows: result.rowCount,
    truncated: result.truncated,
    durationMs: result.durationMs
  }
}

export function requiredDb(input: Record<string, unknown>): number {
  const db = optionalNumber(input, 'db')
  if (db === undefined) throw new Error('参数 db 必填')
  if (!Number.isInteger(db) || db < 0 || db > 99) throw new Error('参数 db 需在 0-99 之间')
  return db
}
