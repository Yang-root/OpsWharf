import type { Environment } from './connections'
import type { QueryResult, MongoOperation, MongoQueryResult } from './database'
import type { DiagnosisReport } from './diagnosis'
import type { SqlOptimizationReport, SqlOptimizationCompare } from './sql-plans'
import type { ChartSpec } from './charts'
import type { ChangePreviewSummary } from './change-preview'
import type {
  AiApprovalCardEvent,
  AiApprovalGrantLevel,
  AiApprovalRisk,
  ApprovalOperationCategory,
  ApprovalRiskAssessment,
  ApprovalTargetContext
} from './approval'

export type { AiApprovalRisk } from './approval'

/** AI 双模式：Copilot 只给建议，Agent 可调工具；写操作与脚本执行必须审批。 */
export type AiMode = 'copilot' | 'agent'

export type AiAuditSource = 'agent' | 'user' | 'diagnosis'
export type AiAuditStatus = 'ok' | 'error'
export type AiAuditApproval = 'allowed' | 'denied' | 'not_required'

/** AI 审计条目；参数已脱敏并截断，不包含 prompt 正文。 */
export interface AiAuditRecord {
  at: string
  source: AiAuditSource
  tool: string
  /** 关联的 AI 会话；旧记录或非 AI 来源为空 */
  sessionId?: string
  taskId?: string
  connectionId?: string
  status: AiAuditStatus
  durationMs: number
  args?: string
  error?: string
  approval?: AiAuditApproval
  confirmedBy?: string
  /** 144 扩展：6 级授权级别、双轨风险与指纹（缺省时不序列化，保持历史 JSONL 零回归） */
  approvalLevel?: AiApprovalGrantLevel
  staticRisk?: AiApprovalRisk
  aiRisk?: AiApprovalRisk
  finalRisk?: AiApprovalRisk
  grantId?: string
  hardBlockRuleId?: string
  planHash?: string
  actionHash?: string
  previewHash?: string
}

export interface AiAuditQueryInput {
  taskId?: string
  sessionId?: string
  limit?: number
}

/** Agent 专家角色：只影响提示词，不改变工具集、scope 与审批。 */
export type AiExpertRole = 'general' | 'dba' | 'host' | 'inspection'

/** AI 引擎生命周期状态。 */
export type AiEngineState = 'stopped' | 'starting' | 'ready' | 'error'

export interface AiStatus {
  state: AiEngineState
  /** 当前模型是否声明图像输入；false 时图片不会被发送 */
  imageInput: boolean
  /** 当前选中提供商是否已保存 API Key */
  configured: boolean
  /** 随应用安装的 dsh 版本 */
  version: string | null
  /** 当前选中的提供商 ID */
  provider: string | null
  model: string | null
  error: string | null
}

export interface AiSetApiKeyInput {
  apiKey: string
}

/** 模型 API 协议；与 dsh pi-ai 的 api 取值一致。 */
export type AiModelApi =
  | 'openai-completions'
  | 'openai-responses'
  | 'anthropic-messages'
  | 'google-generative-ai'

export type AiModelInput = 'text' | 'image'

/** 单个模型的配置；input 至少一项，缺省为纯文本。 */
export interface AiModelConfig {
  id: string
  label?: string
  contextWindow?: number
  maxTokens?: number
  input: AiModelInput[]
}

/** 提供商配置；内置预设的 api/baseURL 由 dsh 目录决定，自定义必须显式给出。 */
export interface AiProviderConfig {
  providerId: string
  label: string
  source: 'builtin' | 'custom'
  api?: AiModelApi
  baseURL?: string
  models: AiModelConfig[]
  updatedAt: string
}

export interface AiModelSettings {
  version: 1
  providers: AiProviderConfig[]
  active: { providerId: string; modelId: string } | null
}

/** 密钥只写：渲染层只拿到是否已配置与脱敏预览。 */
export interface AiProviderKeyState {
  configured: boolean
  preview: string
}

export interface AiProviderView extends AiProviderConfig {
  key: AiProviderKeyState
  /** 是否已具备启动条件（有密钥且有模型） */
  available: boolean
}

export interface AiModelSettingsView {
  providers: AiProviderView[]
  active: { providerId: string; modelId: string } | null
  presets: Array<{ providerId: string; label: string; added: boolean }>
  /** 当前模型是否声明图片输入（以配置声明为准） */
  imageInput: boolean
  error: string | null
}

export interface AiProviderSaveInput {
  providerId: string
  label?: string
  api?: AiModelApi
  baseURL?: string
  models: AiModelConfig[]
  /** 仅新建或替换密钥时传；留空表示不修改已有密钥 */
  apiKey?: string
}

export interface AiModelKeyInput {
  providerId: string
  apiKey: string
}

export interface AiModelActiveInput {
  providerId: string
  modelId: string
}

export interface AiStartResult {
  sessionId: string
  copilotSessionId: string
}

/** Copilot 发起请求时携带的工作区上下文；不含任何凭据，也不含查询结果/键值内容。 */
export interface AiSqlWorkspaceContext {
  /** 同一请求的结构核对或只读纠错。仅用来刷新目录，不授予执行权限。 */
  recheck?: 'schema' | 'error'
  kind: 'sql'
  connectionId: string
  sql?: string
  selection?: string
  error?: string
}

/** MongoDB 当前标签页只读快照：仅查询条件与错误，不包含结果文档。 */
export interface AiMongoWorkspaceContext {
  kind: 'mongodb'
  connectionId: string
  database: string
  collection: string
  operation: MongoOperation
  input: string
  field: string
  skip: number
  limit: number
  error?: string
}

/** Redis 当前标签页只读快照：仅命令输入与键摘要，不包含键值和完整输出。 */
export interface AiRedisWorkspaceContext {
  kind: 'redis'
  connectionId: string
  db: number
  pattern: string
  command: string
  selectedKey?: string
  selectedType?: string
  selectedTtl?: number
  error?: string
}

export type AiWorkspaceContext =
  | AiSqlWorkspaceContext
  | AiMongoWorkspaceContext
  | AiRedisWorkspaceContext

export interface AiCopilotInput {
  text: string
  context?: AiWorkspaceContext
  /** 已导入的附件 id；主进程解析，未知 id 直接拒绝 */
  attachmentIds?: string[]
}

export interface AgentTaskScope {
  moduleAdmin?: boolean
  targets: {id:string; updatedAt:string; env?:Environment}[]
  incident?: import('../incidents').CheckInput & {topologyId?:string; topologyRevision?:string}
}
export interface AiPromptInput {
  resume?: { taskId: string; planHash: string; confirmed: true }
  taskScope?: AgentTaskScope
  sessionId: string
  text: string
  /** 已导入的附件 id；主进程解析，未知 id 直接拒绝 */
  attachmentIds?: string[]
  /** 未传或空数组均不授权连接。 */
  scopeConnectionIds?: string[]
  /** 专家角色，仅追加提示词；缺省为通用 */
  role?: AiExpertRole
}

export interface AiPromptResult {
  accepted: true
  /** 主进程为本次 Agent 会话创建的任务编号；用于在对应回复流内展示任务进度 */
  taskId?: string
}

export interface AiSessionInput {
  sessionId: string
}

export type AiApprovalOptionKind =
  | 'allow_once'
  | 'allow_session'
  | 'allow_always'
  | 'reject_once'
  | 'reject_always'

export interface AiApprovalOption {
  optionId: string
  name: string
  kind: AiApprovalOptionKind
}

export interface AiApprovalRequest {
  expiresAt?: number
  planHash?: string
  /** 135 预演计划哈希（若存在） */
  previewPlanHash?: string
  /** 144 单次执行载荷指纹（绑定目标+完整修订+工具+规范化入参/差异，不放入 ChangePreviewSummary） */
  actionHash?: string
  taskId?: string
  stepId?: string
  id: string
  title: string
  kind: string
  options: AiApprovalOption[]
  /** 待执行的 SQL / 命令预览，仅本地写工具审批使用 */
  detail?: string
  /** 审批最终风险等级；界面据此标色 */
  risk: AiApprovalRisk
  /** 目标连接环境；仅能解析到具体连接时提供 */
  env?: Environment
  /** 生产连接或高/极高风险写操作需要界面显式二次确认 */
  requiresProdConfirm?: boolean
  /** 135 / 144 冻结共享结构化变更预演摘要（可选，向后兼容） */
  preview?: ChangePreviewSummary
  /** 144 新增结构化展示与裁决字段 */
  toolName?: string
  category?: ApprovalOperationCategory
  target?: ApprovalTargetContext
  assessment?: ApprovalRiskAssessment
  /** 主进程唯一判定：仅非生产低/中风险且非不可逆时为 true */
  sessionGrantEligible?: boolean
  sessionGrantScopeLabel?: string
}

export interface AiApprovalInput {
  revise?: boolean
  /** 退回修改可选用户反馈（主进程脱敏、去控制字符并截断 ≤ 500 字符） */
  reviseFeedback?: string
  id: string
  /** null 表示拒绝或退回；'allow_once' 允许一次；'allow_session' 本次对话允许 */
  optionId: string | null
  /** 生产连接或高/极高风险写操作确认；缺失视为未确认 */
  confirmedProd?: boolean
}

/** 连接级 AI 记忆：只存脱敏后的工具与 SQL 摘要，不含结果行与凭据。 */
export interface AiMemoryEntry {
  connectionId: string
  connectionName: string
  useCount: number
  lastUsedAt: string
  lastTool: string
  lastSql: string | null
  lastSummary: string | null
}

export interface AiMemorySummary {
  entries: AiMemoryEntry[]
  total: number
  updatedAt: string | null
}

/** 单模式上下文用量；数据来自 ACP usage_update。 */
export interface AiUsageStats {
  used: number | null
  size: number | null
  percent: number | null
  peakUsed: number | null
  samples: number
  requests: number
  toolCalls: number
  updatedAt: string | null
}

export interface AiUsageSummary {
  agent: AiUsageStats
  copilot: AiUsageStats
}

/** AI 治理策略：只允许加严，不提供放宽审批的选项。 */
export interface AiGovernancePolicy {
  /** 被禁用的本地写工具名；空数组表示不额外禁用 */
  deniedWriteTools: string[]
  /** 生产连接写操作需要界面二次确认 */
  requireProdConfirm: boolean
  /** 实验：允许 dsh 派生同进程 spawn 子代理；默认关闭，重启应用生效 */
  subagentEnabled: boolean
}

export interface AiPolicyInput {
  deniedWriteTools: string[]
  requireProdConfirm: boolean
  subagentEnabled: boolean
}

/** AI 工具执行结果在工作区的落点；由主进程推送到渲染层。 */
export type ModulePage = 'connections' | 'infra' | 'storage' | 'dependencies' | 'topology' | 'inspection' | 'scheduled' | 'runbooks' | 'workflow' | 'maintenance' | 'releases'
  | 'dashboard' | 'trends' | 'insights' | 'alerts' | 'diagnosis' | 'fault' | 'handover' | 'knowledge' | 'settings'
export type AiWorkspaceAction =
  | { kind: 'module'; page: ModulePage; id?: string; trend?: {connectionIds:string[];days:7|14|30}; policy?: import('./storage').StorageScanInput }
  | {
      kind: 'sql_result'
      connectionId: string
      sql: string
      result: QueryResult
    }
  | {
      kind: 'sql_error'
      connectionId: string
      sql: string
      error: string
    }
  | {
      kind: 'chart'
      connectionId: string
      sql: string
      result: QueryResult
      chart: ChartSpec
    }
  | {
      kind: 'open'
      connectionId: string
      workspace: 'redis' | 'ssh'
      /** Redis 库索引 */
      db?: number
      /** Redis MATCH 模式 */
      pattern?: string
    }
  | {
      kind: 'diagnosis'
      report: DiagnosisReport
    }
  | {
      kind: 'sql_optimization'
      connectionId: string
      report: SqlOptimizationReport
      compare?: SqlOptimizationCompare
    }
  | {
      kind: 'mongo_result'
      connectionId: string
      database: string
      collection: string
      operation: MongoOperation
      /** 回填到编辑器的原始输入 */
      input: string
      field?: string
      limit?: number
      result: MongoQueryResult
    }

export type AiEvent =
  | { type: 'copilot_relations'; sessionId: string; connectionId: string; relations: string[] }
  | { type: 'status'; status: AiStatus }
  | { type: 'revision'; mode: 'agent'; sessionId: string; text: string }
  | { type: 'delta'; mode: AiMode; sessionId: string; text: string }
  | { type: 'thought'; mode: AiMode; sessionId: string; text: string }
  | {
      type: 'tool'
      mode: AiMode
      sessionId: string
      toolCallId: string
      title: string
      status: string
    }
  | { type: 'done'; mode: AiMode; sessionId: string; stopReason: string }
  | {
      type: 'approval'
      mode: AiMode
      sessionId: string
      request: AiApprovalRequest
    }
  | {
      type: 'workspace'
      mode: AiMode
      sessionId: string
      action: AiWorkspaceAction
    }
  | { type: 'usage'; usage: AiUsageSummary }
  | { type: 'notice'; mode?: AiMode; sessionId: string | null; message: string }
  | { type: 'error'; mode?: AiMode; sessionId: string | null; message: string }
  | AiApprovalCardEvent
/** 本机近一天的工具审计与凭据轮换概况。 */
export interface GovernanceOverview {
  at:number
  partial:boolean
  calls:number
  failures:number
  denied:number
  throttled:number
  manual:number
  p95Ms:number|null
  overdue:number
  unknownAge:number
  alerts:string[]
}
