import type {
  AppInfo,
  ConnectionSummary,
  ConnectionInput,
  TestConnectionResult,
  SshProbeResult,
  ConnectionExportResult,
  ConnectionImportResult
} from './connections'
import type {
  AttachmentMeta,
  AttachmentPreview,
  AttachmentFileInput,
  AttachmentPickInput
} from './attachments'
import type {
  QueryInput,
  QueryPageInput,
  QueryResult,
  SqlObjectConnectionInput,
  SqlObjectTablesInput,
  SqlObjectColumnsInput,
  SqlObjectNamespace,
  SqlObjectTable,
  SqlObjectColumn,
  MongoObjectInput,
  MongoCollectionInput,
  MongoIndexInput,
  MongoDatabaseInfo,
  MongoCollectionInfo,
  MongoIndexInfo,
  MongoFindInput,
  MongoAggregateInput,
  MongoCountInput,
  MongoDistinctInput,
  MongoQueryResult,
  MongoExportInput,
  ExportCsvInput,
  ExportCsvResult,
  QueryImpactInput,
  QueryImpact,
  QueryWriteInput,
  QueryWriteResult,
  ExportResultInput,
  ExportAllInput,
  BatchMysqlInput,
  BatchMysqlResult,
  BatchMetricsInput,
  BatchMetricsResult
} from './database'
import type {
  InspectionTemplateSummary,
  InspectionRunInput,
  InspectionReport,
  InspectionExportInput,
  InspectionExportResult
} from './inspection'
import type {
  ScheduledTaskInput,
  ScheduledRunRecord,
  ScheduledTask,
  ScheduledCronPreview,
  ScheduledRunQueryInput,
  ScheduledRunAccepted,
  ScheduledTaskToggleInput,
  ScheduledChangeEvent
} from './scheduled'
import type {
  HandoverReport,
  HandoverGenerateInput,
  HandoverExportInput,
  HandoverExportResult
} from './handover'
import type {
  StorageScanInput,
  StorageScanReport,
  StorageCleanupPrepareInput,
  StorageCleanupPreview,
  StorageCleanupExecuteInput,
  StorageCleanupResult
} from './storage'
import type {
  AlertRuleInput,
  AlertRule,
  NotificationList,
  NotificationQueryInput,
  AlertRuleToggleInput,
  AlertsChangeEvent,
  AlertCorrelationQueryInput,
  AlertCorrelationReport
} from './alerts'
import type { DiagnosisPlaybookSummary, DiagnosisRunInput, DiagnosisReport } from './diagnosis'
import type {
  SqlExplainInput,
  SqlExplainCompareInput,
  SqlOptimizationReport,
  SqlOptimizationCompare
} from './sql-plans'
import type {
  RedisOverviewInput,
  RedisOverview,
  RedisScanInput,
  RedisScanResult,
  RedisDetailInput,
  RedisKeyDetail,
  RedisCommandInput,
  RedisCommandResult,
  RedisAnalyzeInput,
  RedisCommandPlan,
  RedisWriteInput,
  RedisWriteResult
} from './redis'
import type {
  SshConnectInput,
  SshConnectResult,
  SshWriteInput,
  SshResizeInput,
  SshSessionInput,
  SshDataEvent,
  SshCloseEvent,
  SshListDirInput,
  SshListDirResult,
  SshMetrics,
  SshUploadInput,
  SshUploadResult,
  SshDownloadInput,
  SshDownloadResult,
  SshMkdirInput,
  SshMkdirResult,
  SshLocalListDirInput,
  SshLocalListDirResult,
  SshPickLocalFilesInput,
  SshPickLocalFilesResult,
  SshSftpUploadInput,
  SshSftpDownloadInput,
  SshSftpTransferResult,
  SshSftpTransferEvent,
  SshRemotePathInput,
  SshRemoteStatResult,
  SshRemoteRenameInput,
  SshRemoteRenameResult,
  SshRemoteDeleteInput,
  SshRemoteDeleteResult,
  SshRemoteChmodInput,
  SshRemoteChmodResult,
  SshOpenRemoteFileInput,
  SshOpenRemoteFileResult,
  SshTunnelInput,
  SshTunnelInfo,
  SshTunnelCloseInput,
  SshMetricsHistory
} from './ssh'
import type {
  ServiceStatusInput,
  ServiceStatus,
  ServiceLogsInput,
  ServiceLogsResult,
  ServiceActionPrepareInput,
  ServiceActionPreview,
  ServiceActionExecuteInput,
  ServiceActionResult
} from './services'
import type {
  RunbookDefinition,
  RunbookInput,
  RunbookRunInput,
  RunbookRunSummary,
  RunbookRunDetail
} from './runbooks'
import type {
  ReleaseApplicationInput,
  ReleaseApplication,
  ReleasePreviewInput,
  ReleasePreview,
  ReleaseRollbackPreview,
  ReleaseExecuteInput,
  ReleaseRecord,
  ReleaseFreezeWindowInput,
  ReleaseFreezeWindow,
  ReleasePromotionInput,
  ReleasePromotionTarget,
  ReleasePromotionPreview,
  ReleaseTicketInput,
  ReleaseTicket,
  ReleaseTicketDecisionInput,
  ReleaseBatchInput,
  ReleaseBatchPreview,
  ReleaseBatchExecuteInput,
  ReleaseBatchRecord,
  ReleaseWebhookConfig,
  ReleaseWebhookConfigInput,
  ReleaseWebhookLogEntry
} from './releases'
import type {
  RevokeApprovalGrantInput,
  RevokeApprovalGrantResult,
  SessionApprovalGrantView
} from './approval'
import type {
  GovernanceOverview,
  AiAuditRecord,
  AiAuditQueryInput,
  AiStatus,
  AiSetApiKeyInput,
  AiModelSettingsView,
  AiProviderSaveInput,
  AiModelKeyInput,
  AiModelActiveInput,
  AiStartResult,
  AiCopilotInput,
  AiPromptInput,
  AiPromptResult,
  AiSessionInput,
  AiApprovalInput,
  AiMemorySummary,
  AiUsageSummary,
  AiGovernancePolicy,
  AiPolicyInput,
  AiEvent
} from './ai'
import type {
  AgentTaskApproveInput,
  AgentTaskCancelInput,
  AgentTaskDetail,
  AgentTaskEvent,
  AgentTaskEventsInput,
  AgentTaskEventPush,
  AgentTaskListInput,
  AgentTaskQueryInput,
  AgentTaskRetryInput,
  AgentTaskSummary,
  AgentTaskTakeoverInput
} from './agent-task'
import type {
  ActivitySummary,
  DashboardState,
  DashboardWidgetInput,
  DashboardSaveResult
} from './dashboard'
import type {
  ScriptDefinition,
  ScriptInput,
  ScriptPrepareInput,
  ScriptRunPreview,
  ScriptExecuteInput,
  ScriptExecuteResult,
  ScriptRunSummary,
  ScriptRunDetail,
  ScriptRunQueryInput,
  ScriptRunEvent
} from './scripts'
import type {
  DockerOverview,
  DockerOverviewInput,
  DockerLogsInput,
  DockerLogsResult,
  DockerActionPrepareInput,
  DockerActionPreview,
  DockerActionExecuteInput,
  DockerActionExecuteResult
} from './docker'
import type {
  ComposeDeployInput,
  DeployPreview,
  DeploySummary,
  DeployDetail,
  DeployExecuteInput,
  DeployExecuteResult,
  DeployQueryInput,
  DeployComposeVersionInput,
  DeployEvent
} from './deploy'
import type {
  FaultRecoveryPreview,
  FaultEventSummary,
  FaultEventDetail,
  FaultEventQueryInput,
  FaultCreateInput,
  FaultDiagnoseInput,
  FaultRecoverInput,
  FaultPolicy,
  FaultPolicyInput,
  FaultEventPush
} from './faults'
import type {
  PostmortemDraft,
  PostmortemGenerateInput,
  PostmortemQueryInput,
  PostmortemDraftSummary,
  PostmortemKnowledgeEntry,
  PostmortemReviewInput,
  PostmortemReviewResult,
  PostmortemKnowledgeQueryInput
} from './postmortems'
import type {
  KnowledgeDocumentSummary,
  KnowledgeDocument,
  KnowledgeLibrary,
  KnowledgeLibraryQueryInput,
  KnowledgeSearchInput,
  KnowledgeSearchResult,
  KnowledgeMetadataInput,
  KnowledgeImportResult
} from './knowledge'
import type { WorkerStatus } from './worker'
import type { WorkflowInput, WorkflowRun } from './workflow'
import type { ServerHealthApi } from './server-health'

export interface DesktopApi {
  learning: {
    overview: () => Promise<import('./learning').LearningOverview>
    change: (input:import('./learning').LearningChange) => Promise<import('./learning').LearningOverview>
    setAuto: (enabled:boolean) => Promise<import('./learning').LearningOverview>
  }
  agentTask: {
    list: (input?: AgentTaskListInput) => Promise<AgentTaskSummary[]>
    get: (input: AgentTaskQueryInput) => Promise<AgentTaskDetail>
    events: (input: AgentTaskEventsInput) => Promise<AgentTaskEvent[]>
    cancel: (input: AgentTaskCancelInput) => Promise<AgentTaskDetail>
    approve: (input: AgentTaskApproveInput) => Promise<AgentTaskDetail>
    retryStep: (input: AgentTaskRetryInput) => Promise<AgentTaskDetail>
    background: (input: AgentTaskQueryInput) => Promise<AgentTaskDetail>
    takeover: (input: AgentTaskTakeoverInput) => Promise<AgentTaskDetail>
    onEvent: (listener: (event: AgentTaskEventPush) => void) => () => void
  }
  taskHistory: import('../task-history').TaskHistoryApi
  activity: {
    summary: () => Promise<ActivitySummary>
  }
  incidents: import('../incidents').IncidentsApi
  feishu: import('../feishu').FeishuApi
  workflow: {
    list: () => Promise<WorkflowRun[]>
    start: (input: WorkflowInput) => Promise<WorkflowRun>
    resume: (id: string) => Promise<WorkflowRun>
    cancel: (id: string) => Promise<WorkflowRun>
    reconcile: (id: string, deployId: string) => Promise<WorkflowRun>
  }
  worker: {
    status: () => Promise<WorkerStatus>
    setLoginStartup: (enabled: boolean) => Promise<WorkerStatus>
    setIndependent: (enabled: boolean) => Promise<WorkerStatus>
    configure: (enabled: boolean) => Promise<WorkerStatus>
  }
  maintenance: import('../maintenance').MaintenanceApi
  insights: import('../insights').InsightsApi
  infra: import('../infra').InfraApi
  k8sGraph: import('./k8s-graph').GraphApi
  serverHealth: ServerHealthApi
  app: {
    onPreferences: (handler:(request:import('../preferences').PreferenceRequest)=>import('../preferences').Preferences) => () => void
    getInfo: () => Promise<AppInfo>
    /** 同步 Windows 标题栏浮层（系统窗口按钮）的配色，随明暗主题切换 */
    setTitleBarTheme: (input: { theme: 'light' | 'dark' }) => Promise<void>
    /** 解析系统拖入文件的本地路径，不透传 Electron 对象 */
    pathForFile: (file: File) => string
  }
  attachments: {
    pick: (input?: AttachmentPickInput) => Promise<AttachmentMeta[]>
    add: (input: { files: AttachmentFileInput[] }) => Promise<AttachmentMeta[]>
    remove: (id: string) => Promise<void>
    /** 用系统默认程序打开附件原文件 */
    open: (id: string) => Promise<void>
    /** 读取图片附件为 data URL，用于界内预览 */
    readImage: (id: string) => Promise<AttachmentPreview>
  }
  connections: {
    list: () => Promise<ConnectionSummary[]>
    save: (input: ConnectionInput) => Promise<ConnectionSummary>
    remove: (id: string) => Promise<void>
    test: (input: ConnectionInput) => Promise<TestConnectionResult>
    pickSqliteFile: () => Promise<string | null>
    exportConfig: () => Promise<ConnectionExportResult>
    importConfig: () => Promise<ConnectionImportResult>
  }
  query: {
    run: (input: QueryInput) => Promise<QueryResult>
    page: (input: QueryPageInput) => Promise<QueryResult>
    impact: (input: QueryImpactInput) => Promise<QueryImpact>
    write: (input: QueryWriteInput) => Promise<QueryWriteResult>
    batch: (input: BatchMysqlInput) => Promise<BatchMysqlResult>
    exportCsv: (input: ExportCsvInput) => Promise<ExportCsvResult>
    exportResult: (input: ExportResultInput) => Promise<ExportCsvResult>
    exportAll: (input: ExportAllInput) => Promise<ExportCsvResult>
  }
  sqlObjects: {
    namespaces: (input: SqlObjectConnectionInput) => Promise<SqlObjectNamespace[]>
    tables: (input: SqlObjectTablesInput) => Promise<SqlObjectTable[]>
    columns: (input: SqlObjectColumnsInput) => Promise<SqlObjectColumn[]>
  }
  mongodb: {
    databases: (input: MongoObjectInput) => Promise<MongoDatabaseInfo[]>
    collections: (input: MongoCollectionInput) => Promise<MongoCollectionInfo[]>
    indexes: (input: MongoIndexInput) => Promise<MongoIndexInfo[]>
    find: (input: MongoFindInput) => Promise<MongoQueryResult>
    aggregate: (input: MongoAggregateInput) => Promise<MongoQueryResult>
    count: (input: MongoCountInput) => Promise<MongoQueryResult>
    distinct: (input: MongoDistinctInput) => Promise<MongoQueryResult>
    exportJson: (input: MongoExportInput) => Promise<ExportCsvResult>
  }
  inspection: {
    templates: () => Promise<InspectionTemplateSummary[]>
    run: (input: InspectionRunInput, onProgress?: import('../task-progress').ProgressListener) => Promise<InspectionReport>
    exportReport: (input: InspectionExportInput) => Promise<InspectionExportResult>
  }
  handover: {
    notes: () => Promise<import('./handover').HandoverNote[]>
    generate: (input?: HandoverGenerateInput) => Promise<HandoverReport>
    exportReport: (input: HandoverExportInput) => Promise<HandoverExportResult>
  }
  storage: {
    scan: (input: StorageScanInput) => Promise<StorageScanReport>
    prepareCleanup: (input: StorageCleanupPrepareInput) => Promise<StorageCleanupPreview>
    executeCleanup: (input: StorageCleanupExecuteInput) => Promise<StorageCleanupResult>
  }
  scheduled: {
    list: () => Promise<ScheduledTask[]>
    save: (input: ScheduledTaskInput) => Promise<ScheduledTask>
    remove: (id: string) => Promise<void>
    setEnabled: (input: ScheduledTaskToggleInput) => Promise<ScheduledTask>
    run: (id: string) => Promise<ScheduledRunAccepted>
    runs: (input?: ScheduledRunQueryInput) => Promise<ScheduledRunRecord[]>
    previewCron: (cron: string) => Promise<ScheduledCronPreview>
    onChange: (listener: (event: ScheduledChangeEvent) => void) => () => void
  }
  dashboard: {
    list: () => Promise<DashboardState>
    saveWidget: (input: DashboardWidgetInput) => Promise<DashboardSaveResult>
    removeWidget: (id: string) => Promise<DashboardState>
    reorderWidgets: (ids: string[]) => Promise<DashboardState>
    setRefreshInterval: (seconds: number) => Promise<DashboardState>
  }
  alerts: {
    listRules: () => Promise<AlertRule[]>
    saveRule: (input: AlertRuleInput) => Promise<AlertRule>
    removeRule: (id: string) => Promise<void>
    setRuleEnabled: (input: AlertRuleToggleInput) => Promise<AlertRule>
    notifications: (input?: NotificationQueryInput) => Promise<NotificationList>
    correlate: (input?: AlertCorrelationQueryInput) => Promise<AlertCorrelationReport>
    markRead: (ids: string[]) => Promise<NotificationList>
    markAllRead: () => Promise<NotificationList>
    clearNotifications: () => Promise<NotificationList>
    onChange: (listener: (event: AlertsChangeEvent) => void) => () => void
  }
  diagnosis: {
    playbooks: () => Promise<DiagnosisPlaybookSummary[]>
    run: (input: DiagnosisRunInput, onProgress?: import('../task-progress').ProgressListener) => Promise<DiagnosisReport>
  }
  sqlOptimize: {
    explain: (input: SqlExplainInput) => Promise<SqlOptimizationReport>
    compare: (input: SqlExplainCompareInput) => Promise<SqlOptimizationCompare>
  }
  redis: {
    overview: (input: RedisOverviewInput) => Promise<RedisOverview>
    scan: (input: RedisScanInput) => Promise<RedisScanResult>
    inspect: (input: RedisDetailInput) => Promise<RedisKeyDetail>
    command: (input: RedisCommandInput) => Promise<RedisCommandResult>
    analyze: (input: RedisAnalyzeInput) => Promise<RedisCommandPlan>
    write: (input: RedisWriteInput) => Promise<RedisWriteResult>
  }
  ssh: {
    connect: (input: SshConnectInput) => Promise<SshConnectResult>
    write: (input: SshWriteInput) => Promise<void>
    resize: (input: SshResizeInput) => Promise<void>
    disconnect: (input: SshSessionInput) => Promise<void>
    listDir: (input: SshListDirInput) => Promise<SshListDirResult>
    upload: (input: SshUploadInput) => Promise<SshUploadResult>
    download: (input: SshDownloadInput) => Promise<SshDownloadResult>
    mkdir: (input: SshMkdirInput) => Promise<SshMkdirResult>
    listLocalDir: (input?: SshLocalListDirInput) => Promise<SshLocalListDirResult>
    pickLocalFiles: (input?: SshPickLocalFilesInput) => Promise<SshPickLocalFilesResult>
    sftpUpload: (input: SshSftpUploadInput) => Promise<SshSftpTransferResult>
    sftpDownload: (input: SshSftpDownloadInput) => Promise<SshSftpTransferResult>
    statRemote: (input: SshRemotePathInput) => Promise<SshRemoteStatResult>
    renameRemote: (input: SshRemoteRenameInput) => Promise<SshRemoteRenameResult>
    deleteRemote: (input: SshRemoteDeleteInput) => Promise<SshRemoteDeleteResult>
    chmodRemote: (input: SshRemoteChmodInput) => Promise<SshRemoteChmodResult>
    openRemoteFile: (input: SshOpenRemoteFileInput) => Promise<SshOpenRemoteFileResult>
    onTransfer: (listener: (event: SshSftpTransferEvent) => void) => () => void
    metrics: (input: SshSessionInput) => Promise<SshMetrics>
    metricsHistory: (input: SshSessionInput) => Promise<SshMetricsHistory>
    openTunnel: (input: SshTunnelInput) => Promise<SshTunnelInfo>
    closeTunnel: (input: SshTunnelCloseInput) => Promise<void>
    listTunnels: () => Promise<SshTunnelInfo[]>
    batchMetrics: (input: BatchMetricsInput) => Promise<BatchMetricsResult>
    probeHostKey: (input: { host: string; port: number }) => Promise<SshProbeResult>
    onData: (listener: (event: SshDataEvent) => void) => () => void
    onClose: (listener: (event: SshCloseEvent) => void) => () => void
  }
  scripts: {
    list: () => Promise<ScriptDefinition[]>
    save: (input: ScriptInput) => Promise<ScriptDefinition>
    remove: (id: string) => Promise<void>
    prepare: (input: ScriptPrepareInput) => Promise<ScriptRunPreview>
    execute: (input: ScriptExecuteInput) => Promise<ScriptExecuteResult>
    cancel: (runId: string) => Promise<void>
    runs: (input?: ScriptRunQueryInput) => Promise<ScriptRunSummary[]>
    runDetail: (runId: string) => Promise<ScriptRunDetail>
    onEvent: (listener: (event: ScriptRunEvent) => void) => () => void
  }
  docker: {
    overview: (input: DockerOverviewInput) => Promise<DockerOverview>
    logs: (input: DockerLogsInput) => Promise<DockerLogsResult>
    prepareAction: (input: DockerActionPrepareInput) => Promise<DockerActionPreview>
    executeAction: (input: DockerActionExecuteInput) => Promise<DockerActionExecuteResult>
  }
  service: {
    status: (input: ServiceStatusInput) => Promise<ServiceStatus>
    logs: (input: ServiceLogsInput) => Promise<ServiceLogsResult>
    prepareAction: (input: ServiceActionPrepareInput) => Promise<ServiceActionPreview>
    executeAction: (input: ServiceActionExecuteInput) => Promise<ServiceActionResult>
  }
  runbooks: {
    list: () => Promise<RunbookDefinition[]>
    detail: (id: string, version?: number) => Promise<RunbookDefinition>
    save: (input: RunbookInput) => Promise<RunbookDefinition>
    remove: (id: string) => Promise<void>
    run: (input: RunbookRunInput, onProgress?: import('../task-progress').ProgressListener) => Promise<RunbookRunSummary>
    runs: (limit?: number) => Promise<RunbookRunSummary[]>
    runDetail: (runId: string) => Promise<RunbookRunDetail>
    review: (runId: string, outcome: 'confirmed' | 'not-applied') => Promise<RunbookRunSummary>
  }
  projects: import('./project-release').ProjectApi
  releases: {
    applications: () => Promise<ReleaseApplication[]>
    saveApplication: (input: ReleaseApplicationInput) => Promise<ReleaseApplication>
    removeApplication: (id: string) => Promise<void>
    prepare: (input: ReleasePreviewInput) => Promise<ReleasePreview>
    execute: (input: ReleaseExecuteInput) => Promise<ReleaseRecord>
    prepareRollback: (applicationId: string) => Promise<ReleaseRollbackPreview>
    executeRollback: (input: ReleaseExecuteInput) => Promise<ReleaseRecord>
    list: (applicationId?: string, limit?: number) => Promise<ReleaseRecord[]>
    detail: (releaseId: string) => Promise<ReleaseRecord>
    promotionTargets: (applicationId: string) => Promise<ReleasePromotionTarget[]>
    preparePromotion: (input: ReleasePromotionInput) => Promise<ReleasePromotionPreview>
    prepareBatch: (input: ReleaseBatchInput) => Promise<ReleaseBatchPreview>
    executeBatch: (input: ReleaseBatchExecuteInput) => Promise<ReleaseBatchRecord>
    batchList: (limit?: number) => Promise<ReleaseBatchRecord[]>
    batchDetail: (planId: string) => Promise<ReleaseBatchRecord>
    tickets: (applicationId?: string) => Promise<ReleaseTicket[]>
    createTicket: (input: ReleaseTicketInput) => Promise<ReleaseTicket>
    approveTicket: (input: ReleaseTicketDecisionInput) => Promise<ReleaseTicket>
    rejectTicket: (input: ReleaseTicketDecisionInput) => Promise<ReleaseTicket>
    cancelTicket: (ticketId: string) => Promise<ReleaseTicket>
    freezeWindows: () => Promise<ReleaseFreezeWindow[]>
    saveFreezeWindow: (input: ReleaseFreezeWindowInput) => Promise<ReleaseFreezeWindow>
    removeFreezeWindow: (id: string) => Promise<void>
    webhookConfig: () => Promise<ReleaseWebhookConfig>
    saveWebhookConfig: (input: ReleaseWebhookConfigInput) => Promise<ReleaseWebhookConfig>
    rotateWebhookToken: () => Promise<ReleaseWebhookConfig>
    webhookLogs: (limit?: number) => Promise<ReleaseWebhookLogEntry[]>
  }
  deploy: {
    prepare: (input: ComposeDeployInput) => Promise<DeployPreview>
    execute: (input: DeployExecuteInput) => Promise<DeployExecuteResult>
    cancel: (deployId: string) => Promise<void>
    list: (input?: DeployQueryInput) => Promise<DeploySummary[]>
    detail: (deployId: string) => Promise<DeployDetail>
    composeVersion: (input: DeployComposeVersionInput) => Promise<string | null>
    onEvent: (listener: (event: DeployEvent) => void) => () => void
  }
  fault: {
    listEvents: (input?: FaultEventQueryInput) => Promise<FaultEventSummary[]>
    detail: (eventId: string) => Promise<FaultEventDetail>
    create: (input: FaultCreateInput) => Promise<FaultEventDetail>
    diagnose: (input: FaultDiagnoseInput) => Promise<FaultEventDetail>
    prepareRecover: (input: { eventId: string }) => Promise<FaultRecoveryPreview>
    executeRecover: (input: FaultRecoverInput) => Promise<{ ok: boolean; message: string }>
    stop: (input: { eventId: string; reason: string }) => Promise<void>
    listPolicies: () => Promise<FaultPolicy[]>
    savePolicy: (input: FaultPolicyInput) => Promise<FaultPolicy>
    removePolicy: (policyId: string) => Promise<void>
    onEvent: (listener: (event: FaultEventPush) => void) => () => void
  }
  postmortem: {
    create: (input: PostmortemGenerateInput) => Promise<PostmortemDraft>
    list: (input?: PostmortemQueryInput) => Promise<PostmortemDraftSummary[]>
    detail: (draftId: string) => Promise<PostmortemDraft>
    review: (input: PostmortemReviewInput) => Promise<PostmortemReviewResult>
    knowledge: (input?: PostmortemKnowledgeQueryInput) => Promise<PostmortemKnowledgeEntry[]>
  }
  knowledge: {
    library: (input?: KnowledgeLibraryQueryInput) => Promise<KnowledgeLibrary>
    detail: (documentId: string) => Promise<KnowledgeDocument>
    search: (input: KnowledgeSearchInput) => Promise<KnowledgeSearchResult>
    pickImport: () => Promise<KnowledgeImportResult>
    update: (input: KnowledgeMetadataInput) => Promise<KnowledgeDocumentSummary>
    remove: (documentId: string) => Promise<void>
  }
  ai: {
    status: () => Promise<AiStatus>
    setApiKey: (input: AiSetApiKeyInput) => Promise<AiStatus>
    models: () => Promise<AiModelSettingsView>
    saveProvider: (input: AiProviderSaveInput) => Promise<AiModelSettingsView>
    removeProvider: (input: { providerId: string }) => Promise<AiModelSettingsView>
    setModelKey: (input: AiModelKeyInput) => Promise<AiModelSettingsView>
    setActiveModel: (input: AiModelActiveInput) => Promise<AiStatus>
    start: () => Promise<AiStartResult>
    copilot: (input: AiCopilotInput) => Promise<{ accepted: true }>
    prompt: (input: AiPromptInput) => Promise<AiPromptResult>
    approval: (input: AiApprovalInput) => Promise<void>
    listApprovalGrants: () => Promise<SessionApprovalGrantView[]>
    revokeApprovalGrant: (input: RevokeApprovalGrantInput) => Promise<RevokeApprovalGrantResult>
    cancel: (input: AiSessionInput) => Promise<void>
    governanceOverview: () => Promise<GovernanceOverview>
    exportAudit: (input?: AiAuditQueryInput) => Promise<ExportCsvResult>
    audit: (input?: AiAuditQueryInput) => Promise<AiAuditRecord[]>
    usage: () => Promise<AiUsageSummary>
    memory: () => Promise<AiMemorySummary>
    clearMemory: () => Promise<{ cleared: number }>
    policy: () => Promise<AiGovernancePolicy>
    setPolicy: (input: AiPolicyInput) => Promise<AiGovernancePolicy>
    onEvent: (listener: (event: AiEvent) => void) => () => void
  }
}
