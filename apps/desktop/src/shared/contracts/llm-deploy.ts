import type { Environment } from './connections'
import type { AiModelInput } from './ai'

export type LlmFramework = 'ollama' | 'vllm'
export type LlmAccelerator = 'auto' | 'cpu' | 'gpu'
export type LlmModelSource = 'huggingface' | 'modelscope' | 'offline' | 'ollama'
export type LlmBindHost = '127.0.0.1'
export type LlmEndpointMode = 'tunnel'

/** 动作回执状态：与 116 acp-outcome 及 114 审计成功判定严格对齐。 */
export type LlmActionStatus =
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'interrupted'
  | 'manual_takeover'

/** 部署资源生命周期态：与动作回执 status 解耦。 */
export type LlmDeployStatus =
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'interrupted'
  | 'manual_takeover'
  | 'stopped'
  | 'uninstalled'

export type LlmHealthStatus = 'passed' | 'failed' | 'skipped'

export interface LlmGpuDevice {
  index: number
  name: string
  driverVersion: string | null
  memoryTotalMiB: number | null
  memoryFreeMiB: number | null
}

export interface LlmProbeParams {
  connectionId: string
  framework: LlmFramework
  accelerator?: LlmAccelerator
  port?: number
  modelSource?: LlmModelSource
  offlineModelDir?: string
  modelCacheRoot?: string
  minDiskGiB?: number
  minVramMiB?: number
  tensorParallelSize?: number
  hfMirror?: string
  hostTokenFile?: string
}

export interface LlmProbeReport {
  connectionId: string
  revision: string
  checkedAt: string
  evidenceRef: string
  framework: LlmFramework
  resolvedAccelerator: 'cpu' | 'gpu' | null
  host: {
    os: string | null
    version: string | null
    arch: string | null
    kernel: string | null
    cpuCount: number | null
    memoryAvailableKiB: number | null
    homeWritable: boolean | null
    pythonVersion: string | null
  }
  docker: {
    cliInstalled: boolean | null
    daemonVersion: string | null
    nvidiaRuntime: boolean | null
  }
  gpu: {
    count: number
    devices: LlmGpuDevice[]
  }
  toolkit: {
    installed: boolean | null
    cdiConfigured: boolean | null
  }
  disk: {
    path: string
    freeKiB: number | null
    writable: boolean | null
  }
  port: {
    port: number
    state: 'listening' | 'not_listening' | 'unknown'
    ownedByManagedService?: boolean
  }
  network: {
    checked: boolean
    endpoint: string | null
    reachable: boolean | null
  }
  offlineDir: {
    checked: boolean
    path: string | null
    exists: boolean | null
    valid: boolean | null
    reason: string | null
  }
  tokenFile?: {
    checked: boolean
    path: string | null
    valid: boolean | null
    reason: string | null
  }
  blockers: string[]
  warnings: string[]
  summary: string
}

export interface LlmVllmParams {
  tensorParallelSize?: number
  gpuMemoryUtilization?: number
  maxModelLen?: number
  dtype?: 'auto' | 'float16' | 'bfloat16'
  quantization?: string
  shmSizeGiB?: number
}

export interface LlmOllamaParams {
  numCtx?: number
  keepAlive?: string
  numParallel?: number
}

export type LlmFrameworkParams = LlmVllmParams & LlmOllamaParams

export interface LlmPlanInput {
  connectionId: string
  serviceName: string
  framework: LlmFramework
  accelerator?: LlmAccelerator
  image?: string
  model: string
  servedModelName?: string
  modelSource: LlmModelSource
  offlineModelDir?: string
  modelCacheRoot?: string
  port: number
  bindHost?: LlmBindHost
  hfMirror?: string
  hostTokenFile?: string
  params?: LlmFrameworkParams
  startupTimeoutSec?: number
  rollbackVersion?: number
}

export interface LlmNormalizedSpec {
  serviceName: string
  framework: LlmFramework
  accelerator: 'cpu' | 'gpu'
  image: string
  customImage: boolean
  model: string
  servedModelName: string
  modelSource: LlmModelSource
  offlineModelDir?: string
  modelCacheRoot: string
  port: number
  bindHost: LlmBindHost
  hfMirror?: string
  hostTokenFile?: string
  params: LlmFrameworkParams
  startupTimeoutSec: number
}

export interface LlmDeployPlan {
  planId: string
  planHash: string
  expiresAt: number
  connectionId: string
  connectionName: string
  revision: string
  env: Environment
  serviceName: string
  version: number
  framework: LlmFramework
  resolvedAccelerator: 'cpu' | 'gpu'
  image: string
  customImage: boolean
  model: string
  servedModelName: string
  modelSource: LlmModelSource
  port: number
  bindHost: LlmBindHost
  params: LlmFrameworkParams
  startupTimeoutSec: number
  rollbackVersion?: number
  steps: string[]
  changes: string[]
  warnings: string[]
  rollback: string
}

export interface LlmVerifySummary {
  containerRunning: boolean
  modelsEndpointOk: boolean
  expectedModelPresent: boolean
  inferenceOk: boolean
  latencyMs: number | null
  sampleOutputPreview: string | null
}

export interface LlmVerifyResult extends LlmVerifySummary {
  deployId: string
  ok: boolean
  untrusted: true
  suspicious: boolean
  evidenceRef: string
  checkedAt: string
  summary: string
}

export interface LlmRecoveryInfo {
  status: 'rolled_back' | 'manual_takeover'
  deployId?: string
  reason: string
}

export interface LlmDeployRecord {
  id: string
  connectionId: string
  connectionName: string
  env: Environment
  targetRevision: string
  serviceName: string
  containerName: string
  version: number
  specHash: string
  planId: string
  planHash: string
  approvalId: string
  spec: LlmNormalizedSpec
  deployStatus: LlmDeployStatus
  healthStatus: LlmHealthStatus
  healthFailureConfirmed?: boolean
  verify?: LlmVerifySummary
  rollbackOf?: string
  recovery?: LlmRecoveryInfo
  linkedProviderId?: string
  managedTunnelId?: string
  managedTunnelPort?: number
  startedAt: string
  finishedAt: string | null
  durationMs: number | null
  summary: string
}

export interface LlmDeployReceipt {
  planId: string
  planHash: string
  approvalId: string
  deployId: string
  serviceName: string
  version: number
  framework: LlmFramework
  status: LlmActionStatus
  deployStatus: LlmDeployStatus
  healthStatus: LlmHealthStatus
  verified: boolean
  verify?: LlmVerifySummary
  rollbackOf?: string
  recovery?: LlmRecoveryInfo
  evidenceRef: string
  summary: string
}

export interface LlmLogsSummary {
  deployId: string
  serviceName: string
  lineCount: number
  errorLines: number
  oomDetected: boolean
  tailSummary: string
  evidenceRef: string
  untrusted: true
  suspicious: boolean
}

export interface LlmStopReceipt {
  planId: string
  planHash: string
  approvalId: string
  deployId: string
  serviceName: string
  status: 'succeeded' | 'manual_takeover'
  deployStatus: 'stopped' | 'manual_takeover'
  verified: boolean
  portReleased: boolean
  tunnelClosed: boolean
  evidenceRef: string
  summary: string
}

export interface LlmUninstallReceipt {
  planId: string
  planHash: string
  approvalId: string
  deployId: string
  serviceName: string
  status: 'succeeded' | 'manual_takeover'
  deployStatus: 'uninstalled' | 'manual_takeover'
  verified: boolean
  containerRemoved: boolean
  weightsPurged: boolean
  tunnelClosed: boolean
  linkedProviderNotice?: string
  evidenceRef: string
  summary: string
}

export interface LlmRegisterProviderInput {
  connectionId: string
  deployId: string
  providerId: string
  label?: string
  endpointMode?: LlmEndpointMode
  localTunnelPort?: number
  contextWindow?: number
  maxTokens?: number
  input?: AiModelInput[]
  activate?: boolean
}

export interface LlmRegisterProviderReceipt {
  planId: string
  planHash: string
  approvalId: string
  deployId: string
  status: 'succeeded'
  deployStatus: 'succeeded'
  verified: true
  providerId: string
  label: string
  modelId: string
  baseURL: string
  endpointMode: LlmEndpointMode
  tunnelId: string
  keyConfigured: true
  keyPreview: string
  authNotice: string
  tunnelNotice: string
  activated: boolean
  effective: 'saved' | 'next_start'
  summary: string
}
