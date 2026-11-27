import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type {
  AiApprovalInput,
  AiCopilotInput,
  AiEvent,
  AiPromptInput,
  AiSessionInput,
  AiSetApiKeyInput,
  BatchMetricsInput,
  BatchMysqlInput,
  ConnectionInput,
  DesktopApi,
  ExportAllInput,
  ExportCsvInput,
  ExportResultInput,
  QueryImpactInput,
  QueryInput,
  QueryWriteInput,
  RedisAnalyzeInput,
  RedisCommandInput,
  RedisDetailInput,
  RedisOverviewInput,
  RedisScanInput,
  RedisWriteInput,
  SshCloseEvent,
  SshConnectInput,
  SshDataEvent,
  SshDownloadInput,
  SshListDirInput,
  SshMkdirInput,
  SshResizeInput,
  SshSessionInput,
  SshTunnelCloseInput,
  SshTunnelInput,
  SshUploadInput,
  SshWriteInput
} from '../shared/api'

/** 去掉 IPC 包装层的前缀，让界面只看到业务错误。 */
function toError(error: unknown): Error {
  const raw = error instanceof Error ? error.message : String(error)
  return new Error(raw.replace(/^Error invoking remote method '[^']+':\s*/, '').replace(/^Error:\s*/, ''))
}

async function invoke<T>(channel: string, payload?: unknown): Promise<T> {
  try {
    return (await ipcRenderer.invoke(channel, payload)) as T
  } catch (error) {
    throw toError(error)
  }
}

/** 跨进程契约：只暴露白名单方法，不透传 ipcRenderer。 */
const api: DesktopApi = {
  app: {
    getInfo: () => invoke('app:getInfo')
  },
  connections: {
    list: () => invoke('connections:list'),
    save: (input: ConnectionInput) => invoke('connections:save', input),
    remove: (id: string) => invoke('connections:remove', id),
    test: (input: ConnectionInput) => invoke('connections:test', input),
    exportConfig: () => invoke('connections:exportConfig'),
    importConfig: () => invoke('connections:importConfig')
  },
  query: {
    run: (input: QueryInput) => invoke('query:run', input),
    impact: (input: QueryImpactInput) => invoke('query:impact', input),
    write: (input: QueryWriteInput) => invoke('query:write', input),
    batch: (input: BatchMysqlInput) => invoke('query:batch', input),
    exportCsv: (input: ExportCsvInput) => invoke('query:exportCsv', input),
    exportResult: (input: ExportResultInput) => invoke('query:exportResult', input),
    exportAll: (input: ExportAllInput) => invoke('query:exportAll', input)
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
    metrics: (input: SshSessionInput) => invoke('ssh:metrics', input),
    metricsHistory: (input: SshSessionInput) => invoke('ssh:metricsHistory', input),
    openTunnel: (input: SshTunnelInput) => invoke('ssh:openTunnel', input),
    closeTunnel: (input: SshTunnelCloseInput) => invoke('ssh:closeTunnel', input),
    listTunnels: () => invoke('ssh:listTunnels'),
    batchMetrics: (input: BatchMetricsInput) => invoke('ssh:batchMetrics', input),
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
    }
  },
  ai: {
    status: () => invoke('ai:status'),
    setApiKey: (input: AiSetApiKeyInput) => invoke('ai:setApiKey', input),
    start: () => invoke('ai:start'),
    copilot: (input: AiCopilotInput) => invoke('ai:copilot', input),
    prompt: (input: AiPromptInput) => invoke('ai:prompt', input),
    approval: (input: AiApprovalInput) => invoke('ai:approval', input),
    cancel: (input: AiSessionInput) => invoke('ai:cancel', input),
    exportAudit: () => invoke('ai:exportAudit'),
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
