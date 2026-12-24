import { createHash } from 'node:crypto'
import type {
  LlmAccelerator,
  LlmDeployPlan,
  LlmFramework,
  LlmFrameworkParams,
  LlmModelSource,
  LlmNormalizedSpec,
  LlmPlanInput,
  LlmProbeParams,
  LlmProbeReport
} from '../../shared/api'
import { sensitiveText } from './ssh-evidence'

/** 默认固定镜像标签：禁止隐式 latest。 */
export const DEFAULT_LLM_IMAGES: Record<LlmFramework, string> = {
  ollama: 'ollama/ollama:0.5.7',
  vllm: 'vllm/vllm-openai:v0.7.3'
}

export const DEFAULT_LLM_PORTS: Record<LlmFramework, number> = {
  ollama: 11434,
  vllm: 8000
}

export const ALLOWED_HF_MIRRORS = new Set(['https://hf-mirror.com'])
export const DEFAULT_CACHE_ROOT = '$HOME/.opswharf-llm'
export const MIN_STARTUP_TIMEOUT_SEC = 60
export const MAX_STARTUP_TIMEOUT_SEC = 720
export const DEFAULT_STARTUP_TIMEOUT_SEC = 300
export const DEFAULT_MIN_DISK_GIB = 10
export const DEFAULT_VLLM_SHM_GIB = 2
export const OLLAMA_PLACEHOLDER_KEY = 'ollama-local'

const SERVICE_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/
const CONNECTION_ID_RE = /^[\w.-]{1,128}$/
const MODEL_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,199}$/
const SERVED_MODEL_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,119}$/
const IMAGE_TAG_RE = /^[a-z0-9]+(?:[._-][a-z0-9]+)*(?:\/[a-z0-9]+(?:[._-][a-z0-9]+)*)*(?::[a-zA-Z0-9_][a-zA-Z0-9._-]{0,127}|@sha256:[a-f0-9]{64})$/
const IMAGE_WITH_HOST_RE = /^[a-z0-9.-]+(?::\d{1,5})?\/[a-z0-9]+(?:[._-][a-z0-9]+)*(?:\/[a-z0-9]+(?:[._-][a-z0-9]+)*)*(?::[a-zA-Z0-9_][a-zA-Z0-9._-]{0,127}|@sha256:[a-f0-9]{64})$/
const ABS_PATH_RE = /^\/(?:[a-zA-Z0-9._-]+\/)*[a-zA-Z0-9._-]+$/
const KEEP_ALIVE_RE = /^(?:0|-1|\d{1,4}[smh])$/
const QUANTIZATION_RE = /^[a-zA-Z0-9_-]{1,32}$/

export function containerNameFor(serviceName: string): string {
  return `opswharf-llm-${serviceName}`
}

export function llmSecretId(deployId: string): string {
  return `llm:deploy:${deployId}`
}

export function assertOnlyKeys(obj: unknown, allowed: readonly string[], label = '参数'): Record<string, unknown> {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new Error(`${label}必须是 JSON 对象`)
  }
  const record = obj as Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) {
      throw new Error(`${label}包含未支持字段：${key}`)
    }
  }
  return record
}

export function assertConnectionId(value: unknown): string {
  if (typeof value !== 'string' || !CONNECTION_ID_RE.test(value)) {
    throw new Error('连接编号无效')
  }
  return value
}

export function assertServiceName(value: unknown): string {
  if (typeof value !== 'string' || !SERVICE_NAME_RE.test(value)) {
    throw new Error('服务名必须是小写字母、数字、- 或 _，长度 1–48')
  }
  return value
}

export function assertFramework(value: unknown): LlmFramework {
  if (value !== 'ollama' && value !== 'vllm') {
    throw new Error('推理框架仅支持 ollama 或 vllm')
  }
  return value
}

export function assertAccelerator(value: unknown, framework: LlmFramework): LlmAccelerator {
  if (value === undefined) return framework === 'vllm' ? 'gpu' : 'auto'
  if (value !== 'auto' && value !== 'cpu' && value !== 'gpu') {
    throw new Error('加速器模式仅支持 auto、cpu 或 gpu')
  }
  if (framework === 'vllm' && value !== 'gpu') {
    throw new Error('vLLM 仅支持 NVIDIA GPU，不支持 cpu 或 auto 模式；若需 CPU 推理请改用 Ollama')
  }
  return value
}

export function assertPort(value: unknown, fallback?: number): number {
  const port = value === undefined ? fallback : value
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('端口必须是 1 至 65535 的整数')
  }
  return port
}

export function assertModelSource(value: unknown, framework: LlmFramework, required = true): LlmModelSource | undefined {
  if (value === undefined) {
    if (required) throw new Error('缺少模型来源 modelSource')
    return undefined
  }
  if (value !== 'huggingface' && value !== 'modelscope' && value !== 'offline' && value !== 'ollama') {
    throw new Error('模型来源仅支持 huggingface、modelscope、offline 或 ollama')
  }
  if (framework === 'vllm' && value === 'ollama') {
    throw new Error('vLLM 不支持 ollama 模型库来源，请选择 huggingface、modelscope 或 offline')
  }
  return value
}

export function assertBindHost(value: unknown): '127.0.0.1' {
  if (value === undefined || value === '127.0.0.1') return '127.0.0.1'
  throw new Error('一期仅允许绑定 127.0.0.1（全面禁止 0.0.0.0 及非回环明文暴露），请通过托管 SSH 隧道访问')
}

export function assertEndpointMode(value: unknown): 'tunnel' {
  if (value === undefined || value === 'tunnel') return 'tunnel'
  throw new Error('一期仅支持 tunnel 托管隧道模式接入 059，全面禁止 direct 明文直连')
}

export function assertSafeAbsolutePath(value: unknown, label: string, maxLen = 256): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > maxLen) {
    throw new Error(`${label}必须是非空绝对路径（上限 ${maxLen} 字符）`)
  }
  if (value.includes('..') || /[\s\u0000-\u001f\u007f]/.test(value) || !ABS_PATH_RE.test(value)) {
    throw new Error(`${label}格式无效或包含路径穿越字符`)
  }
  if (value === '/' || /^\/(?:etc|proc|sys|dev|boot|bin|sbin|usr|lib|lib64|root|var\/run)(?:\/|$)/.test(value)) {
    throw new Error(`${label}禁止指向系统目录或根目录`)
  }
  return value
}

export function assertModelCacheRoot(value: unknown): string {
  if (value === undefined || value === DEFAULT_CACHE_ROOT) return DEFAULT_CACHE_ROOT
  if (typeof value !== 'string' || value.length === 0 || value.length > 256) {
    throw new Error('模型缓存根目录必须是非空路径（上限 256 字符）')
  }
  if (value.includes('..') || /[\s\u0000-\u001f\u007f]/.test(value)) {
    throw new Error('模型缓存根目录包含非法字符或路径穿越')
  }
  if (/^\$HOME(?:\/[a-zA-Z0-9._-]+)+$/.test(value)) return value
  if (/^~(?:\/[a-zA-Z0-9._-]+)+$/.test(value)) return `$HOME${value.slice(1)}`
  if (/^\/home\/[a-zA-Z0-9._-]+(?:\/[a-zA-Z0-9._-]+)+$/.test(value)) return value
  throw new Error('模型缓存根目录必须位于目标主机登录用户 $HOME 目录内（如 $HOME/.opswharf-llm）')
}

export function assertHostTokenFile(value: unknown): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value.length === 0 || value.length > 256) {
    throw new Error('hostTokenFile 必须是非空路径')
  }
  if (value.includes('..') || /[\s\u0000-\u001f\u007f]/.test(value)) {
    throw new Error('hostTokenFile 包含非法字符或路径穿越')
  }
  if (/^~\/[a-zA-Z0-9._-]+(?:\/[a-zA-Z0-9._-]+)*$/.test(value)) return value
  if (ABS_PATH_RE.test(value) && !/^\/(?:etc|proc|sys|dev|boot|bin|sbin|usr|lib|lib64|var\/run)(?:\/|$)/.test(value)) {
    return value
  }
  throw new Error('hostTokenFile 仅允许指向目标主机用户主目录内的常规路径')
}

export function assertHfMirror(value: unknown): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || !ALLOWED_HF_MIRRORS.has(value.trim())) {
    throw new Error('hfMirror 仅允许内置白名单 HTTPS 镜像站点（如 https://hf-mirror.com）')
  }
  return value.trim()
}

export function assertImage(value: unknown, framework: LlmFramework): { image: string; customImage: boolean } {
  const defaultImage = DEFAULT_LLM_IMAGES[framework]
  if (value === undefined || value === defaultImage) {
    return { image: defaultImage, customImage: false }
  }
  if (typeof value !== 'string' || value.length > 255 || /[\s@\u0000-\u001f\u007f]/.test(value.replace(/@sha256:[a-f0-9]{64}$/, ''))) {
    throw new Error('镜像地址无效，不能包含空白、凭据或控制字符')
  }
  if (/:latest$/i.test(value)) {
    throw new Error('禁止使用 :latest 可变镜像标签，请显式指定固定版本标签或 @sha256 摘要')
  }
  if (!IMAGE_TAG_RE.test(value) && !IMAGE_WITH_HOST_RE.test(value)) {
    throw new Error('自定义镜像必须包含显式固定版本标签或 @sha256 摘要')
  }
  return { image: value, customImage: true }
}

export function assertModelIdentifier(value: unknown): string {
  if (typeof value !== 'string' || !MODEL_ID_RE.test(value) || value.includes('..') || sensitiveText(value)) {
    throw new Error('模型标识无效或包含敏感字符')
  }
  return value
}

export function assertServedModelName(value: unknown, framework: LlmFramework, model: string): string {
  if (framework === 'ollama') {
    if (value !== undefined) {
      throw new Error('Ollama 不支持自定义 servedModelName，请直接使用标准 model 标签')
    }
    return model
  }
  if (value === undefined) return model
  if (typeof value !== 'string' || !SERVED_MODEL_RE.test(value) || value.includes('..') || sensitiveText(value)) {
    throw new Error('servedModelName 格式无效')
  }
  return value
}

export function assertStartupTimeoutSec(value: unknown): number {
  if (value === undefined) return DEFAULT_STARTUP_TIMEOUT_SEC
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < MIN_STARTUP_TIMEOUT_SEC ||
    value > MAX_STARTUP_TIMEOUT_SEC
  ) {
    throw new Error(`启动与拉取超时 startupTimeoutSec 必须是 ${MIN_STARTUP_TIMEOUT_SEC} 至 ${MAX_STARTUP_TIMEOUT_SEC} 秒的整数`)
  }
  return value
}

export function assertPositiveInt(value: unknown, label: string, min: number, max: number): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${label}必须是 ${min} 至 ${max} 的整数`)
  }
  return value
}

export function normalizeFrameworkParams(value: unknown, framework: LlmFramework): LlmFrameworkParams {
  if (value === undefined) {
    return framework === 'vllm' ? { tensorParallelSize: 1, shmSizeGiB: DEFAULT_VLLM_SHM_GIB } : {}
  }
  if (framework === 'vllm') {
    const raw = assertOnlyKeys(
      value,
      ['tensorParallelSize', 'gpuMemoryUtilization', 'maxModelLen', 'dtype', 'quantization', 'shmSizeGiB'],
      'vLLM 推理参数'
    )
    const out: LlmFrameworkParams = {
      tensorParallelSize: assertPositiveInt(raw.tensorParallelSize, 'tensorParallelSize', 1, 16) ?? 1,
      shmSizeGiB: assertPositiveInt(raw.shmSizeGiB, 'shmSizeGiB', 1, 16) ?? DEFAULT_VLLM_SHM_GIB
    }
    if (raw.gpuMemoryUtilization !== undefined) {
      if (
        typeof raw.gpuMemoryUtilization !== 'number' ||
        !Number.isFinite(raw.gpuMemoryUtilization) ||
        raw.gpuMemoryUtilization < 0.1 ||
        raw.gpuMemoryUtilization > 0.98
      ) {
        throw new Error('gpuMemoryUtilization 必须在 0.1 至 0.98 之间')
      }
      out.gpuMemoryUtilization = raw.gpuMemoryUtilization
    }
    const maxModelLen = assertPositiveInt(raw.maxModelLen, 'maxModelLen', 256, 1_048_576)
    if (maxModelLen !== undefined) out.maxModelLen = maxModelLen
    if (raw.dtype !== undefined) {
      if (raw.dtype !== 'auto' && raw.dtype !== 'float16' && raw.dtype !== 'bfloat16') {
        throw new Error('dtype 仅支持 auto、float16 或 bfloat16')
      }
      out.dtype = raw.dtype
    }
    if (raw.quantization !== undefined) {
      if (typeof raw.quantization !== 'string' || !QUANTIZATION_RE.test(raw.quantization)) {
        throw new Error('quantization 参数无效')
      }
      out.quantization = raw.quantization
    }
    return out
  }
  const raw = assertOnlyKeys(value, ['numCtx', 'keepAlive', 'numParallel'], 'Ollama 推理参数')
  const out: LlmFrameworkParams = {}
  const numCtx = assertPositiveInt(raw.numCtx, 'numCtx', 256, 1_048_576)
  if (numCtx !== undefined) out.numCtx = numCtx
  if (raw.keepAlive !== undefined) {
    if (typeof raw.keepAlive !== 'string' || !KEEP_ALIVE_RE.test(raw.keepAlive)) {
      throw new Error('keepAlive 仅支持 0、-1 或类似 5m / 1h / 300s 的时长')
    }
    out.keepAlive = raw.keepAlive
  }
  const numParallel = assertPositiveInt(raw.numParallel, 'numParallel', 1, 32)
  if (numParallel !== undefined) out.numParallel = numParallel
  return out
}

export function validateProbeParams(input: unknown): LlmProbeParams {
  const raw = assertOnlyKeys(
    input,
    [
      'connectionId',
      'framework',
      'accelerator',
      'port',
      'modelSource',
      'offlineModelDir',
      'modelCacheRoot',
      'minDiskGiB',
      'minVramMiB',
      'tensorParallelSize',
      'hfMirror',
      'hostTokenFile'
    ],
    '大模型预检参数'
  )
  const connectionId = assertConnectionId(raw.connectionId)
  const framework = assertFramework(raw.framework)
  const accelerator = assertAccelerator(raw.accelerator, framework)
  const port = assertPort(raw.port, DEFAULT_LLM_PORTS[framework])
  const modelSource = assertModelSource(raw.modelSource, framework, false)
  const offlineModelDir =
    raw.offlineModelDir !== undefined
      ? assertSafeAbsolutePath(raw.offlineModelDir, 'offlineModelDir')
      : undefined
  if (modelSource === 'offline' && !offlineModelDir) {
    throw new Error('模型来源为 offline 时必须提供 offlineModelDir')
  }
  const modelCacheRoot = assertModelCacheRoot(raw.modelCacheRoot)
  const minDiskGiB = assertPositiveInt(raw.minDiskGiB, 'minDiskGiB', 1, 10_000) ?? DEFAULT_MIN_DISK_GIB
  const minVramMiB = assertPositiveInt(raw.minVramMiB, 'minVramMiB', 512, 1_048_576)
  const tensorParallelSize = assertPositiveInt(raw.tensorParallelSize, 'tensorParallelSize', 1, 16)
  if (framework === 'ollama' && tensorParallelSize !== undefined) {
    throw new Error('tensorParallelSize 仅适用于 vLLM')
  }
  const hfMirror = assertHfMirror(raw.hfMirror)
  const hostTokenFile = assertHostTokenFile(raw.hostTokenFile)
  if (hostTokenFile && framework === 'ollama') {
    throw new Error('Ollama 私有权重不支持传入 hostTokenFile，请改用 offline 离线目录')
  }
  return {
    connectionId,
    framework,
    accelerator,
    port,
    ...(modelSource ? { modelSource } : {}),
    ...(offlineModelDir ? { offlineModelDir } : {}),
    modelCacheRoot,
    minDiskGiB,
    ...(minVramMiB !== undefined ? { minVramMiB } : {}),
    ...(tensorParallelSize !== undefined ? { tensorParallelSize } : {}),
    ...(hfMirror ? { hfMirror } : {}),
    ...(hostTokenFile ? { hostTokenFile } : {})
  }
}

export function validatePlanInput(input: unknown): Omit<LlmPlanInput, 'bindHost'> & {
  bindHost: '127.0.0.1'
  image: string
  customImage: boolean
  servedModelName: string
  modelCacheRoot: string
  accelerator: LlmAccelerator
  params: LlmFrameworkParams
  startupTimeoutSec: number
} {
  const raw = assertOnlyKeys(
    input,
    [
      'connectionId',
      'serviceName',
      'framework',
      'accelerator',
      'image',
      'model',
      'servedModelName',
      'modelSource',
      'offlineModelDir',
      'modelCacheRoot',
      'port',
      'bindHost',
      'hfMirror',
      'hostTokenFile',
      'params',
      'startupTimeoutSec',
      'rollbackVersion'
    ],
    '大模型部署计划参数'
  )
  const connectionId = assertConnectionId(raw.connectionId)
  const serviceName = assertServiceName(raw.serviceName)
  const framework = assertFramework(raw.framework)
  const accelerator = assertAccelerator(raw.accelerator, framework)
  const { image, customImage } = assertImage(raw.image, framework)
  const model = assertModelIdentifier(raw.model)
  const servedModelName = assertServedModelName(raw.servedModelName, framework, model)
  const modelSource = assertModelSource(raw.modelSource, framework, true)!
  const offlineModelDir =
    raw.offlineModelDir !== undefined
      ? assertSafeAbsolutePath(raw.offlineModelDir, 'offlineModelDir')
      : undefined
  if (modelSource === 'offline' && !offlineModelDir) {
    throw new Error('模型来源为 offline 时必须提供 offlineModelDir')
  }
  if (modelSource !== 'offline' && offlineModelDir) {
    throw new Error('仅 offline 模型来源允许传入 offlineModelDir')
  }
  const modelCacheRoot = assertModelCacheRoot(raw.modelCacheRoot)
  const port = assertPort(raw.port, DEFAULT_LLM_PORTS[framework])
  const bindHost = assertBindHost(raw.bindHost)
  const hfMirror = assertHfMirror(raw.hfMirror)
  const hostTokenFile = assertHostTokenFile(raw.hostTokenFile)
  if (hostTokenFile && framework === 'ollama') {
    throw new Error('Ollama 私有权重不支持传入 hostTokenFile，请改用 offline 离线目录')
  }
  if (hostTokenFile && modelSource !== 'huggingface' && modelSource !== 'modelscope') {
    throw new Error('hostTokenFile 仅适用于 huggingface 或 modelscope 模型来源')
  }
  const params = normalizeFrameworkParams(raw.params, framework)
  const startupTimeoutSec = assertStartupTimeoutSec(raw.startupTimeoutSec)
  const rollbackVersion = assertPositiveInt(raw.rollbackVersion, 'rollbackVersion', 1, 99_999)
  return {
    connectionId,
    serviceName,
    framework,
    accelerator,
    image,
    customImage,
    model,
    servedModelName,
    modelSource,
    ...(offlineModelDir ? { offlineModelDir } : {}),
    modelCacheRoot,
    port,
    bindHost,
    ...(hfMirror ? { hfMirror } : {}),
    ...(hostTokenFile ? { hostTokenFile } : {}),
    params,
    startupTimeoutSec,
    ...(rollbackVersion !== undefined ? { rollbackVersion } : {})
  }
}

export type ProbeFacts = Omit<
  LlmProbeReport,
  'connectionId' | 'revision' | 'checkedAt' | 'evidenceRef' | 'framework' | 'resolvedAccelerator' | 'blockers' | 'warnings' | 'summary'
>

/** 评估大模型部署预检矩阵（不要求 Compose v2+）。 */
export function assessLlmProbe(
  facts: ProbeFacts,
  params: LlmProbeParams
): Pick<LlmProbeReport, 'resolvedAccelerator' | 'blockers' | 'warnings' | 'summary'> {
  const blockers: string[] = []
  const warnings: string[] = []
  const { os, version, arch } = facts.host
  const major = version?.split('.')[0]
  const supported =
    (os === 'ubuntu' && (version === '22.04' || version === '24.04')) ||
    (os === 'debian' && major === '12') ||
    ((os === 'rocky' || os === 'almalinux') && (major === '8' || major === '9')) ||
    (os === 'centos-stream' && major === '9')

  if (os === 'centos' && major === '7') {
    blockers.push('CentOS 7 已停止维护，未纳入支持范围')
  } else if (!supported) {
    blockers.push('操作系统或版本未纳入支持范围，请人工核对')
  }
  if (arch !== 'x86_64') blockers.push('CPU 架构未知或不受支持，首批仅支持 x86_64')
  if (!facts.host.cpuCount || !facts.host.memoryAvailableKiB) blockers.push('CPU 或可用内存信息缺失')
  if (!facts.host.homeWritable) blockers.push('未确认登录用户主目录可写')

  if (!facts.docker.cliInstalled) {
    blockers.push('未检测到 Docker CLI，请先安装或初始化 Docker Engine')
  } else if (!facts.docker.daemonVersion) {
    blockers.push('无法访问本机 Docker Engine（unix:///var/run/docker.sock），请核对服务与权限')
  }

  const hasGpu = facts.gpu.count > 0 && facts.gpu.devices.every((d) => Boolean(d.driverVersion))
  const hasToolkit =
    facts.toolkit.installed === true &&
    (facts.docker.nvidiaRuntime === true || facts.toolkit.cdiConfigured === true)

  let resolvedAccelerator: 'cpu' | 'gpu' | null = null
  const requestedAcc = params.accelerator ?? (params.framework === 'vllm' ? 'gpu' : 'auto')

  if (params.framework === 'vllm') {
    if (!hasGpu) {
      blockers.push('vLLM 仅支持 NVIDIA GPU，当前主机未检测到可用 NVIDIA GPU 或驱动；若需 CPU 推理请改用 Ollama')
    } else {
      resolvedAccelerator = 'gpu'
      if (!hasToolkit) {
        blockers.push('未检测到可用的 nvidia-container-toolkit 或 Docker NVIDIA 运行时，请人工安装配置后重试（本工具不自动安装显卡驱动或工具链）')
      }
      const tp = params.tensorParallelSize ?? 1
      if (tp > facts.gpu.count) {
        blockers.push(`vLLM 参数 tensorParallelSize=${tp} 超过当前检测到的可用 NVIDIA GPU 数量（${facts.gpu.count} 张）`)
      }
    }
  } else {
    if (requestedAcc === 'gpu') {
      if (!hasGpu) {
        blockers.push('已指定 Ollama GPU 模式，但未检测到可用 NVIDIA GPU 或驱动；可改用 accelerator=cpu')
      } else if (!hasToolkit) {
        blockers.push('已指定 Ollama GPU 模式，但缺少 nvidia-container-toolkit 或 Docker NVIDIA 运行时；请人工配置或改用 accelerator=cpu')
      } else {
        resolvedAccelerator = 'gpu'
      }
    } else if (requestedAcc === 'cpu') {
      resolvedAccelerator = 'cpu'
    } else {
      if (hasGpu && hasToolkit) {
        resolvedAccelerator = 'gpu'
      } else {
        resolvedAccelerator = 'cpu'
        warnings.push('auto 模式未检测到完整 NVIDIA GPU + 容器运行时环境，已自动选择 CPU 推理模式')
      }
    }
  }

  if (resolvedAccelerator === 'gpu' && params.minVramMiB !== undefined) {
    const maxFree = facts.gpu.devices.reduce((best, dev) => Math.max(best, dev.memoryFreeMiB ?? 0), 0)
    if (maxFree < params.minVramMiB) {
      blockers.push(`可用显存不足：当前最大单卡空闲 ${maxFree} MiB，低于要求的 ${params.minVramMiB} MiB`)
    }
  }

  const minDiskKiB = (params.minDiskGiB ?? DEFAULT_MIN_DISK_GIB) * 1_048_576
  if (facts.disk.freeKiB === null || facts.disk.freeKiB < minDiskKiB) {
    blockers.push(`磁盘空间不足或未知：需至少 ${params.minDiskGiB ?? DEFAULT_MIN_DISK_GIB} GiB 可用空间`)
  }
  if (facts.disk.writable === false) {
    blockers.push(`缓存目录 ${facts.disk.path} 不可写`)
  }

  if (facts.port.state === 'listening' && !facts.port.ownedByManagedService) {
    blockers.push(`TCP 端口 ${facts.port.port} 已被非受管进程监听，请更换端口或人工排查`)
  } else if (facts.port.state === 'unknown') {
    blockers.push(`未能核对 TCP 端口 ${facts.port.port} 的监听状态`)
  }

  if (params.modelSource === 'offline') {
    if (!facts.offlineDir.checked || !facts.offlineDir.exists || !facts.offlineDir.valid) {
      blockers.push(`离线模型目录预检未通过：${facts.offlineDir.reason ?? '目录不存在或缺少框架所需模型文件'}`)
    }
  } else if (facts.network.checked && facts.network.reachable === false) {
    blockers.push(`无法连通模型来源端点 ${facts.network.endpoint ?? ''}，无外网时请改用 offline 离线目录或白名单镜像站`)
  }

  if (params.hostTokenFile && facts.tokenFile?.checked && facts.tokenFile.valid !== true) {
    blockers.push(`私有仓库 Token 文件预检未通过：${facts.tokenFile.reason ?? '文件不存在、权限非 0600 或存在符号链接'}`)
  }

  if (params.framework === 'ollama') {
    warnings.push('Ollama 服务端默认无鉴权，一期已锁定仅监听 127.0.0.1 并通过托管 SSH 隧道访问')
  }

  const summary = blockers.length
    ? `大模型环境预检发现 ${blockers.length} 个阻塞项，未执行部署`
    : `大模型环境预检通过（框架 ${params.framework}，加速器 ${resolvedAccelerator ?? 'unknown'}），仍需规划并审批后方可执行`

  return { resolvedAccelerator, blockers, warnings, summary }
}

export function sha256Json(value: unknown): string {
  return createHash('sha256')
    .update(
      JSON.stringify(value, (_, item) =>
        item && typeof item === 'object' && !Array.isArray(item)
          ? Object.fromEntries(Object.keys(item).sort().map((key) => [key, item[key]]))
          : item
      )
    )
    .digest('hex')
}

export function llmSpecHash(spec: LlmNormalizedSpec, targetRevision: string): string {
  return sha256Json({ spec, targetRevision })
}

export function formatLlmPlanApprovalDetail(plan: LlmDeployPlan): string {
  const lines = [
    `目标：${plan.connectionName}（${plan.env}） ${plan.connectionId}`,
    `服务：${plan.serviceName} v${plan.version}（容器 ${containerNameFor(plan.serviceName)}）`,
    `计划编号：${plan.planId}`,
    `计划哈希：${plan.planHash}`,
    `有效期至：${new Date(plan.expiresAt).toISOString()}`,
    `框架与硬件：${plan.framework} / ${plan.resolvedAccelerator}`,
    `镜像：${plan.image}${plan.customImage ? '（自定义镜像，高风险二次确认）' : ''}`,
    `模型：${plan.model}（对外名称 ${plan.servedModelName}，来源 ${plan.modelSource}）`,
    `监听地址：${plan.bindHost}:${plan.port}（仅本机回环，不对外暴露）`,
    `超时上限：${plan.startupTimeoutSec} 秒`,
    '',
    '执行步骤：',
    ...plan.steps.map((s, i) => `${i + 1}. ${s}`),
    '',
    '变更项：',
    ...plan.changes.map((c) => `- ${c}`),
    ...(plan.warnings.length ? ['', '提示：', ...plan.warnings.map((w) => `- ${w}`)] : []),
    '',
    `恢复策略：${plan.rollback}`
  ]
  return lines.join('\n')
}
