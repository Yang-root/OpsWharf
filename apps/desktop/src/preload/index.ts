import type { ProgressListener, TaskProgress } from '../shared/task-progress'
import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron'
import type {
  AttachmentFileInput,
  AttachmentPickInput,
  AiApprovalInput,
  AiCopilotInput,
  AiEvent,
  RevokeApprovalGrantInput,
  AiModelActiveInput,
  AiModelKeyInput,
  AiPolicyInput,
  AiPromptInput,
  AiProviderSaveInput,
  AiSessionInput,
  AiSetApiKeyInput,
  AgentTaskApproveInput,
  AgentTaskCancelInput,
  AgentTaskEventsInput,
  AgentTaskEventPush,
  AgentTaskListInput,
  AgentTaskQueryInput,
  AgentTaskRetryInput,
  AgentTaskTakeoverInput,
  AlertCorrelationQueryInput,
  AlertRuleInput,
  AlertRuleToggleInput,
  AlertsChangeEvent,
  BatchMetricsInput,
  BatchMysqlInput,
  ComposeDeployInput,
  ConnectionInput,
  DeployComposeVersionInput,
  DeployEvent,
  DeployExecuteInput,
  DeployQueryInput,
  DesktopApi,
  DiagnosisRunInput,
  DockerActionExecuteInput,
  DockerActionPrepareInput,
  DockerLogsInput,
  DockerOverviewInput,
  ExportAllInput,
  ExportCsvInput,
  ExportResultInput,
  FaultCreateInput,
  FaultDiagnoseInput,
  FaultEventPush,
  FaultEventQueryInput,
  FaultPolicyInput,
  FaultRecoverInput,
  HandoverExportInput,
  HandoverGenerateInput,
  InspectionExportInput,
  InspectionRunInput,
  KnowledgeLibraryQueryInput,
  KnowledgeMetadataInput,
  KnowledgeSearchInput,
  MongoAggregateInput,
  MongoCollectionInput,
  MongoCountInput,
  MongoDistinctInput,
  MongoExportInput,
  MongoFindInput,
  MongoIndexInput,
  MongoObjectInput,
  NotificationQueryInput,
  PostmortemGenerateInput,
  PostmortemKnowledgeQueryInput,
  PostmortemQueryInput,
  PostmortemReviewInput,
  QueryImpactInput,
  QueryInput,
  QueryPageInput,
  QueryWriteInput,
  RedisAnalyzeInput,
  RedisCommandInput,
  RedisDetailInput,
  RedisOverviewInput,
  RedisScanInput,
  RedisWriteInput,
  ReleaseApplicationInput,
  ReleaseBatchExecuteInput,
  ReleaseBatchInput,
  ReleaseExecuteInput,
  ReleaseFreezeWindowInput,
  ReleasePreviewInput,
  ReleasePromotionInput,
  ReleaseTicketDecisionInput,
  ReleaseTicketInput,
  ReleaseWebhookConfigInput,
  RunbookInput,
  RunbookRunInput,
  ScheduledChangeEvent,
  ScheduledRunQueryInput,
  ScheduledTaskInput,
  ScheduledTaskToggleInput,
  ScriptExecuteInput,
  ScriptInput,
  ScriptPrepareInput,
  ScriptRunEvent,
  ScriptRunQueryInput,
  ServiceActionExecuteInput,
  ServiceActionPrepareInput,
  ServiceLogsInput,
  ServiceStatusInput,
  ServerHealthCancelInput,
  ServerHealthHistoryInput,
  ServerHealthSnapshotInput,
  SshCloseEvent,
  SshConnectInput,
  SshDataEvent,
  SshDownloadInput,
  SshListDirInput,
  SshLocalListDirInput,
  SshMkdirInput,
  SshPickLocalFilesInput,
  SshResizeInput,
  SshSessionInput,
  SshOpenRemoteFileInput,
  SshRemoteChmodInput,
  SshRemoteDeleteInput,
  SshRemotePathInput,
  SshRemoteRenameInput,
  SshSftpDownloadInput,
  SshSftpTransferEvent,
  SshSftpUploadInput,
  SshTunnelCloseInput,
  SshTunnelInput,
  SshUploadInput,
  SshWriteInput,
  SqlExplainCompareInput,
  SqlExplainInput,
  SqlObjectColumnsInput,
  SqlObjectConnectionInput,
  SqlObjectTablesInput,
  StorageCleanupExecuteInput,
  StorageCleanupPrepareInput,
  StorageScanInput
} from '../shared/api'

/** 去掉 IPC 包装层的前缀，让界面只看到业务错误。 */
function toError(error: unknown): Error {
  const raw = error instanceof Error ? error.message : String(error)
  return new Error(raw.replace(/^Error invoking remote method '[^']+':\s*/, '').replace(/^Error:\s*/, ''))
}

async function invoke<T>(channel: string, ...payload: unknown[]): Promise<T> {
  try {
    return (await ipcRenderer.invoke(channel, ...payload)) as T
  } catch (error) {
    throw toError(error)
  }
}

/** 跨进程契约：只暴露白名单方法，不透传 ipcRenderer。 */
import { createInfraApi } from './infra'
import { createInsightsApi } from './insights'
import { createMaintenanceApi } from './maintenance'

async function invokeTask<T>(channel: string, input: unknown, listener?: ProgressListener): Promise<T> {
  if (!listener) return invoke<T>(channel, input)
  const request = crypto.randomUUID()
  const handler = (_event: IpcRendererEvent, id: string, counts: TaskProgress) => {
    if (request !== id) return
    try {
      listener(counts)
    } catch {
      // 页面卸载后，观察者错误不应影响同窗口的其他任务。
    }
  }
  ipcRenderer.on('tasks:progress', handler)
  try {
    return await invoke<T>(channel, input, request)
  } finally {
    ipcRenderer.removeListener('tasks:progress', handler)
  }
}

const api: DesktopApi = {
  learning: {
    overview: () => invoke('learning:overview'),
    change: input => invoke('learning:change',input),
    setAuto: enabled => invoke('learning:setAuto',enabled)
  },
  agentTask: {
    list: (input?: AgentTaskListInput) => invoke('agentTask:list', input),
    get: (input: AgentTaskQueryInput) => invoke('agentTask:get', input),
    events: (input: AgentTaskEventsInput) => invoke('agentTask:events', input),
    cancel: (input: AgentTaskCancelInput) => invoke('agentTask:cancel', input),
    approve: (input: AgentTaskApproveInput) => invoke('agentTask:approve', input),
    retryStep: (input: AgentTaskRetryInput) => invoke('agentTask:retryStep', input),
    background: (input: AgentTaskQueryInput) => invoke('agentTask:background', input),
    takeover: (input: AgentTaskTakeoverInput) => invoke('agentTask:takeover', input),
    onEvent: (listener: (event: AgentTaskEventPush) => void) => {
      const handler = (_event: IpcRendererEvent, payload: AgentTaskEventPush) => listener(payload)
      ipcRenderer.on('agentTask:event', handler)
      return () => {
        ipcRenderer.removeListener('agentTask:event', handler)
      }
    }
  },
  taskHistory: {
    list: () => invoke('tasks:list'),
    detail: ref => invoke('tasks:detail', ref)
  },
  activity: {
    summary: () => invoke('activity:summary')
  },
  worker: {
    status: () => invoke('worker:status'),
    setLoginStartup: enabled => invoke('worker:login', enabled),
    setIndependent: enabled => invoke('worker:independent', enabled),
    configure: (enabled) => invoke('worker:configure', enabled)
  },
  maintenance: createMaintenanceApi(invoke),
  insights: createInsightsApi(invoke),
  infra: createInfraApi(invoke),
  k8sGraph: {
    snapshot: () => invoke('k8sGraph:snapshot'),
    refresh: () => invoke('k8sGraph:refresh'),
    choose: local => invoke('k8sGraph:choose', local),
    add: input => invoke('k8sGraph:add', input),
    remove: id => invoke('k8sGraph:remove', id)
  },
  serverHealth: {
    snapshot: (input: ServerHealthSnapshotInput) => invoke('serverHealth:snapshot', input),
    history: (input: ServerHealthHistoryInput) => invoke('serverHealth:history', input),
    cancel: (input: ServerHealthCancelInput) => invoke('serverHealth:cancel', input)
  },
  attachments: {
    pick: (input?: AttachmentPickInput) => invoke('attachments:pick', input),
    add: (input: { files: AttachmentFileInput[] }) => invoke('attachments:add', input),
    remove: (id: string) => invoke('attachments:remove', id),
    open: (id: string) => invoke('attachments:open', id),
    readImage: (id: string) => invoke('attachments:readImage', id)
  },
  app: {
    onPreferences: (handler) => {
      const listen = (_e:IpcRendererEvent, request:import('../shared/preferences').PreferenceRequest) => {
        let value
        try { value = handler(request) } catch { value = null }
        ipcRenderer.send('preferences:receipt',request.id,value)
      }
      ipcRenderer.on('preferences:request',listen)
      return () => ipcRenderer.removeListener('preferences:request',listen)
    },
    getInfo: () => invoke('app:getInfo'),
    setTitleBarTheme: (input: { theme: 'light' | 'dark' }) => invoke('app:setTitleBarTheme', input),
    pathForFile: (file: File) => webUtils.getPathForFile(file)
  },
  connections: {
    list: () => invoke('connections:list'),
    save: (input: ConnectionInput) => invoke('connections:save', input),
    remove: (id: string) => invoke('connections:remove', id),
    test: (input: ConnectionInput) => invoke('connections:test', input),
    pickSqliteFile: () => invoke('connections:pickSqliteFile'),
    exportConfig: () => invoke('connections:exportConfig'),
    importConfig: () => invoke('connections:importConfig')
  },
  query: {
    run: (input: QueryInput) => invoke('query:run', input),
    page: (input: QueryPageInput) => invoke('query:page', input),
    impact: (input: QueryImpactInput) => invoke('query:impact', input),
    write: (input: QueryWriteInput) => invoke('query:write', input),
    batch: (input: BatchMysqlInput) => invoke('query:batch', input),
    exportCsv: (input: ExportCsvInput) => invoke('query:exportCsv', input),
    exportResult: (input: ExportResultInput) => invoke('query:exportResult', input),
    exportAll: (input: ExportAllInput) => invoke('query:exportAll', input)
  },
  sqlObjects: {
    namespaces: (input: SqlObjectConnectionInput) => invoke('sqlObjects:namespaces', input),
    tables: (input: SqlObjectTablesInput) => invoke('sqlObjects:tables', input),
    columns: (input: SqlObjectColumnsInput) => invoke('sqlObjects:columns', input)
  },
  mongodb: {
    databases: (input: MongoObjectInput) => invoke('mongodb:databases', input),
    collections: (input: MongoCollectionInput) => invoke('mongodb:collections', input),
    indexes: (input: MongoIndexInput) => invoke('mongodb:indexes', input),
    find: (input: MongoFindInput) => invoke('mongodb:find', input),
    aggregate: (input: MongoAggregateInput) => invoke('mongodb:aggregate', input),
    count: (input: MongoCountInput) => invoke('mongodb:count', input),
    distinct: (input: MongoDistinctInput) => invoke('mongodb:distinct', input),
    exportJson: (input: MongoExportInput) => invoke('mongodb:exportJson', input)
  },
  sqlOptimize: {
    explain: (input: SqlExplainInput) => invoke('sqlOptimize:explain', input),
    compare: (input: SqlExplainCompareInput) => invoke('sqlOptimize:compare', input)
  },
  inspection: {
    templates: () => invoke('inspection:templates'),
    run: (input: InspectionRunInput, onProgress) => invokeTask('inspection:run', input, onProgress),
    exportReport: (input: InspectionExportInput) => invoke('inspection:exportReport', input)
  },
  handover: {
    notes: () => invoke('handover:notes'),
    generate: (input?: HandoverGenerateInput) => invoke('handover:generate', input),
    exportReport: (input: HandoverExportInput) => invoke('handover:exportReport', input)
  },
  storage: {
    scan: (input: StorageScanInput) => invoke('storage:scan', input),
    prepareCleanup: (input: StorageCleanupPrepareInput) =>
      invoke('storage:prepareCleanup', input),
    executeCleanup: (input: StorageCleanupExecuteInput) =>
      invoke('storage:executeCleanup', input)
  },
  scheduled: {
    list: () => invoke('scheduled:list'),
    save: (input: ScheduledTaskInput) => invoke('scheduled:save', input),
    remove: (id: string) => invoke('scheduled:remove', id),
    setEnabled: (input: ScheduledTaskToggleInput) => invoke('scheduled:setEnabled', input),
    run: (id: string) => invoke('scheduled:run', id),
    runs: (input?: ScheduledRunQueryInput) => invoke('scheduled:runs', input),
    previewCron: (cron: string) => invoke('scheduled:previewCron', cron),
    onChange: (listener: (event: ScheduledChangeEvent) => void) => {
      const handler = (_event: IpcRendererEvent, payload: ScheduledChangeEvent) => listener(payload)
      ipcRenderer.on('scheduled:changed', handler)
      return () => {
        ipcRenderer.removeListener('scheduled:changed', handler)
      }
    }
  },
  dashboard: {
    list: () => invoke('dashboard:list'),
    saveWidget: (input) => invoke('dashboard:saveWidget', input),
    removeWidget: (id) => invoke('dashboard:removeWidget', id),
    reorderWidgets: (ids) => invoke('dashboard:reorderWidgets', ids),
    setRefreshInterval: (seconds) => invoke('dashboard:setRefreshInterval', seconds)
  },
  incidents: {
    trace: input => invoke('incidents:trace', input),
    impact: input => invoke('incidents:impact', input),
    health: input => invoke('incidents:health', input),
    topology: () => invoke('incidents:topology'),
    saveTopology: input => invoke('incidents:saveTopology', input),
    case: input => invoke('incidents:case',input),
    analyze: input => invoke('incidents:analyze',input),
    policies: () => invoke('incidents:policies'),
    policy: input => invoke('incidents:policy', input),
    diagnose: input => invoke('incidents:diagnose', input),
    investigate: input => invoke('incidents:investigate', input),
    state: () => invoke('incidents:state'),
    configure: input => invoke('incidents:configure', input),
    sync: version => invoke('incidents:sync', version),
    list: query => invoke('incidents:list', query),
    detail: id => invoke('incidents:detail', id),
    update: input => invoke('incidents:update', input)
  },
  feishu: {
    state: () => invoke('feishu:state'),
    save: input => invoke('feishu:save', input),
    test: revision => invoke('feishu:test', revision),
    clear: revision => invoke('feishu:clear', revision)
  },
  alerts: {
    listRules: () => invoke('alerts:listRules'),
    saveRule: (input: AlertRuleInput) => invoke('alerts:saveRule', input),
    removeRule: (id: string) => invoke('alerts:removeRule', id),
    setRuleEnabled: (input: AlertRuleToggleInput) => invoke('alerts:setRuleEnabled', input),
    notifications: (input?: NotificationQueryInput) => invoke('alerts:notifications', input),
    correlate: (input?: AlertCorrelationQueryInput) => invoke('alerts:correlate', input),
    markRead: (ids: string[]) => invoke('alerts:markRead', ids),
    markAllRead: () => invoke('alerts:markAllRead'),
    clearNotifications: () => invoke('alerts:clearNotifications'),
    onChange: (listener: (event: AlertsChangeEvent) => void) => {
      const handler = (_event: IpcRendererEvent, payload: AlertsChangeEvent) => listener(payload)
      ipcRenderer.on('alerts:changed', handler)
      return () => {
        ipcRenderer.removeListener('alerts:changed', handler)
      }
    }
  },
  diagnosis: {
    playbooks: () => invoke('diagnosis:playbooks'),
    run: (input: DiagnosisRunInput, onProgress) => invokeTask('diagnosis:run', input, onProgress)
  },
  redis: {
    overview: (input: RedisOverviewInput) => invoke('redis:overview', input),
    scan: (input: RedisScanInput) => invoke('redis:scan', input),
    inspect: (input: RedisDetailInput) => invoke('redis:inspect', input),
    command: (input: RedisCommandInput) => invoke('redis:command', input),
    analyze: (input: RedisAnalyzeInput) => invoke('redis:analyze', input),
    write: (input: RedisWriteInput) => invoke('redis:write', input)
  },
  ssh: {
    connect: (input: SshConnectInput) => invoke('ssh:connect', input),
    write: (input: SshWriteInput) => invoke('ssh:write', input),
    resize: (input: SshResizeInput) => invoke('ssh:resize', input),
    disconnect: (input: SshSessionInput) => invoke('ssh:disconnect', input),
    listDir: (input: SshListDirInput) => invoke('ssh:listDir', input),
    upload: (input: SshUploadInput) => invoke('ssh:upload', input),
    download: (input: SshDownloadInput) => invoke('ssh:download', input),
    mkdir: (input: SshMkdirInput) => invoke('ssh:mkdir', input),
    listLocalDir: (input?: SshLocalListDirInput) => invoke('ssh:listLocalDir', input),
    pickLocalFiles: (input?: SshPickLocalFilesInput) => invoke('ssh:pickLocalFiles', input),
    sftpUpload: (input: SshSftpUploadInput) => invoke('ssh:sftpUpload', input),
    sftpDownload: (input: SshSftpDownloadInput) => invoke('ssh:sftpDownload', input),
    statRemote: (input: SshRemotePathInput) => invoke('ssh:statRemote', input),
    renameRemote: (input: SshRemoteRenameInput) => invoke('ssh:renameRemote', input),
    deleteRemote: (input: SshRemoteDeleteInput) => invoke('ssh:deleteRemote', input),
    chmodRemote: (input: SshRemoteChmodInput) => invoke('ssh:chmodRemote', input),
    openRemoteFile: (input: SshOpenRemoteFileInput) => invoke('ssh:openRemoteFile', input),
    metrics: (input: SshSessionInput) => invoke('ssh:metrics', input),
    metricsHistory: (input: SshSessionInput) => invoke('ssh:metricsHistory', input),
    openTunnel: (input: SshTunnelInput) => invoke('ssh:openTunnel', input),
    closeTunnel: (input: SshTunnelCloseInput) => invoke('ssh:closeTunnel', input),
    listTunnels: () => invoke('ssh:listTunnels'),
    batchMetrics: (input: BatchMetricsInput) => invoke('ssh:batchMetrics', input),
    probeHostKey: (input: { host: string; port: number }) => invoke('ssh:probeHostKey', input),
    onData: (listener: (event: SshDataEvent) => void) => {
      const handler = (_event: IpcRendererEvent, payload: SshDataEvent) => listener(payload)
      ipcRenderer.on('ssh:data', handler)
      return () => {
        ipcRenderer.removeListener('ssh:data', handler)
      }
    },
    onClose: (listener: (event: SshCloseEvent) => void) => {
      const handler = (_event: IpcRendererEvent, payload: SshCloseEvent) => listener(payload)
      ipcRenderer.on('ssh:close', handler)
      return () => {
        ipcRenderer.removeListener('ssh:close', handler)
      }
    },
    onTransfer: (listener: (event: SshSftpTransferEvent) => void) => {
      const handler = (_event: IpcRendererEvent, payload: SshSftpTransferEvent) => listener(payload)
      ipcRenderer.on('ssh:sftpTransfer', handler)
      return () => {
        ipcRenderer.removeListener('ssh:sftpTransfer', handler)
      }
    }
  },
  scripts: {
    list: () => invoke('scripts:list'),
    save: (input: ScriptInput) => invoke('scripts:save', input),
    remove: (id: string) => invoke('scripts:remove', id),
    prepare: (input: ScriptPrepareInput) => invoke('scripts:prepare', input),
    execute: (input: ScriptExecuteInput) => invoke('scripts:execute', input),
    cancel: (runId: string) => invoke('scripts:cancel', runId),
    runs: (input?: ScriptRunQueryInput) => invoke('scripts:runs', input),
    runDetail: (runId: string) => invoke('scripts:runDetail', runId),
    onEvent: (listener: (event: ScriptRunEvent) => void) => {
      const handler = (_event: IpcRendererEvent, payload: ScriptRunEvent) => listener(payload)
      ipcRenderer.on('scripts:event', handler)
      return () => {
        ipcRenderer.removeListener('scripts:event', handler)
      }
    }
  },
  docker: {
    overview: (input: DockerOverviewInput) => invoke('docker:overview', input),
    logs: (input: DockerLogsInput) => invoke('docker:logs', input),
    prepareAction: (input: DockerActionPrepareInput) => invoke('docker:prepareAction', input),
    executeAction: (input: DockerActionExecuteInput) => invoke('docker:executeAction', input)
  },
  service: {
    status: (input: ServiceStatusInput) => invoke('service:status', input),
    logs: (input: ServiceLogsInput) => invoke('service:logs', input),
    prepareAction: (input: ServiceActionPrepareInput) => invoke('service:prepareAction', input),
    executeAction: (input: ServiceActionExecuteInput) => invoke('service:executeAction', input)
  },
  workflow: {
    list: () => invoke('workflow:list'),
    start: input => invoke('workflow:start', input),
    resume: id => invoke('workflow:resume', id),
    cancel: id => invoke('workflow:cancel', id),
    reconcile: (id, deployId) => invoke('workflow:reconcile', id, deployId)
  },
  runbooks: {
    list: () => invoke('runbooks:list'),
    detail: (id: string, version?: number) => invoke('runbooks:detail', id, version),
    save: (input: RunbookInput) => invoke('runbooks:save', input),
    remove: (id: string) => invoke('runbooks:remove', id),
    run: (input: RunbookRunInput, onProgress) => invokeTask('runbooks:run', input, onProgress),
    runs: (limit?: number) => invoke('runbooks:runs', limit),
    review: (runId: string, outcome: 'confirmed' | 'not-applied') => invoke('runbooks:review', runId, outcome),
    runDetail: (runId: string) => invoke('runbooks:runDetail', runId)
  },
  projects: {
    containers:spec=>invoke('project:containers',spec),
    targets:()=>invoke('project:targets'),
    history:()=>invoke('project:history'),
    plan:input=>invoke('project:plan',input),
    execute:input=>invoke('project:execute',input),
    rollback:id=>invoke('project:rollback',id),
    verify:id=>invoke('project:verify',id),
    ticket:(input,reason)=>invoke('project:ticket',input,reason)
  },
  releases: {
    applications: () => invoke('releases:applications'),
    saveApplication: (input: ReleaseApplicationInput) =>
      invoke('releases:saveApplication', input),
    removeApplication: (id: string) => invoke('releases:removeApplication', id),
    prepare: (input: ReleasePreviewInput) => invoke('releases:prepare', input),
    execute: (input: ReleaseExecuteInput) => invoke('releases:execute', input),
    prepareRollback: (applicationId: string) =>
      invoke('releases:prepareRollback', applicationId),
    executeRollback: (input: ReleaseExecuteInput) =>
      invoke('releases:executeRollback', input),
    list: (applicationId?: string, limit?: number) =>
      invoke('releases:list', applicationId, limit),
    detail: (releaseId: string) => invoke('releases:detail', releaseId),
    promotionTargets: (applicationId: string) =>
      invoke('releases:promotionTargets', applicationId),
    preparePromotion: (input: ReleasePromotionInput) =>
      invoke('releases:preparePromotion', input),
    prepareBatch: (input: ReleaseBatchInput) => invoke('releases:prepareBatch', input),
    executeBatch: (input: ReleaseBatchExecuteInput) =>
      invoke('releases:executeBatch', input),
    batchList: (limit?: number) => invoke('releases:batchList', limit),
    batchDetail: (planId: string) => invoke('releases:batchDetail', planId),
    tickets: (applicationId?: string) => invoke('releases:tickets', applicationId),
    createTicket: (input: ReleaseTicketInput) => invoke('releases:createTicket', input),
    approveTicket: (input: ReleaseTicketDecisionInput) =>
      invoke('releases:approveTicket', input),
    rejectTicket: (input: ReleaseTicketDecisionInput) =>
      invoke('releases:rejectTicket', input),
    cancelTicket: (ticketId: string) => invoke('releases:cancelTicket', ticketId),
    freezeWindows: () => invoke('releases:freezeWindows'),
    saveFreezeWindow: (input: ReleaseFreezeWindowInput) =>
      invoke('releases:saveFreezeWindow', input),
    removeFreezeWindow: (id: string) => invoke('releases:removeFreezeWindow', id),
    webhookConfig: () => invoke('releases:webhookConfig'),
    saveWebhookConfig: (input: ReleaseWebhookConfigInput) =>
      invoke('releases:saveWebhookConfig', input),
    rotateWebhookToken: () => invoke('releases:rotateWebhookToken'),
    webhookLogs: (limit?: number) => invoke('releases:webhookLogs', limit)
  },
  deploy: {
    prepare: (input: ComposeDeployInput) => invoke('deploy:prepare', input),
    execute: (input: DeployExecuteInput) => invoke('deploy:execute', input),
    cancel: (deployId: string) => invoke('deploy:cancel', deployId),
    list: (input?: DeployQueryInput) => invoke('deploy:list', input),
    detail: (deployId: string) => invoke('deploy:detail', deployId),
    composeVersion: (input: DeployComposeVersionInput) =>
      invoke('deploy:composeVersion', input),
    onEvent: (listener: (event: DeployEvent) => void) => {
      const handler = (_event: IpcRendererEvent, payload: DeployEvent) => listener(payload)
      ipcRenderer.on('deploy:event', handler)
      return () => {
        ipcRenderer.removeListener('deploy:event', handler)
      }
    }
  },
  fault: {
    listEvents: (input?: FaultEventQueryInput) => invoke('fault:listEvents', input),
    detail: (eventId: string) => invoke('fault:detail', eventId),
    create: (input: FaultCreateInput) => invoke('fault:create', input),
    diagnose: (input: FaultDiagnoseInput) => invoke('fault:diagnose', input),
    prepareRecover: (input: { eventId: string }) => invoke('fault:prepareRecover', input),
    executeRecover: (input: FaultRecoverInput) => invoke('fault:executeRecover', input),
    stop: (input: { eventId: string; reason: string }) => invoke('fault:stop', input),
    listPolicies: () => invoke('fault:listPolicies'),
    savePolicy: (input: FaultPolicyInput) => invoke('fault:savePolicy', input),
    removePolicy: (policyId: string) => invoke('fault:removePolicy', policyId),
    onEvent: (listener: (event: FaultEventPush) => void) => {
      const handler = (_event: IpcRendererEvent, payload: FaultEventPush) => listener(payload)
      ipcRenderer.on('fault:event', handler)
      return () => {
        ipcRenderer.removeListener('fault:event', handler)
      }
    }
  },
  postmortem: {
    create: (input: PostmortemGenerateInput) => invoke('postmortem:create', input),
    list: (input?: PostmortemQueryInput) => invoke('postmortem:list', input),
    detail: (draftId: string) => invoke('postmortem:detail', draftId),
    review: (input: PostmortemReviewInput) => invoke('postmortem:review', input),
    knowledge: (input?: PostmortemKnowledgeQueryInput) =>
      invoke('postmortem:knowledge', input)
  },
  knowledge: {
    library: (input?: KnowledgeLibraryQueryInput) => invoke('knowledge:library', input),
    detail: (documentId: string) => invoke('knowledge:detail', documentId),
    search: (input: KnowledgeSearchInput) => invoke('knowledge:search', input),
    pickImport: () => invoke('knowledge:pickImport'),
    update: (input: KnowledgeMetadataInput) => invoke('knowledge:update', input),
    remove: (documentId: string) => invoke('knowledge:remove', documentId)
  },
  ai: {
    status: () => invoke('ai:status'),
    setApiKey: (input: AiSetApiKeyInput) => invoke('ai:setApiKey', input),
    models: () => invoke('ai:models'),
    saveProvider: (input: AiProviderSaveInput) => invoke('ai:models:saveProvider', input),
    removeProvider: (input: { providerId: string }) => invoke('ai:models:removeProvider', input),
    setModelKey: (input: AiModelKeyInput) => invoke('ai:models:setKey', input),
    setActiveModel: (input: AiModelActiveInput) => invoke('ai:models:setActive', input),
    start: () => invoke('ai:start'),
    copilot: (input: AiCopilotInput) => invoke('ai:copilot', input),
    prompt: (input: AiPromptInput) => invoke('ai:prompt', input),
    approval: (input: AiApprovalInput) => invoke('ai:approval', input),
    listApprovalGrants: () => invoke('ai:listApprovalGrants'),
    revokeApprovalGrant: (input: RevokeApprovalGrantInput) => invoke('ai:revokeApprovalGrant', input),
    cancel: (input: AiSessionInput) => invoke('ai:cancel', input),
    governanceOverview: () => invoke('ai:governanceOverview'),
    exportAudit: (input) => invoke('ai:exportAudit',input),
    audit: (input) => invoke('ai:audit', input),
    usage: () => invoke('ai:usage'),
    memory: () => invoke('ai:memory'),
    clearMemory: () => invoke('ai:clearMemory'),
    policy: () => invoke('ai:policy'),
    setPolicy: (input: AiPolicyInput) => invoke('ai:setPolicy', input),
    onEvent: (listener: (event: AiEvent) => void) => {
      const handler = (_event: IpcRendererEvent, payload: AiEvent) => listener(payload)
      ipcRenderer.on('ai:event', handler)
      return () => {
        ipcRenderer.removeListener('ai:event', handler)
      }
    }
  }
}

contextBridge.exposeInMainWorld('api', api)
