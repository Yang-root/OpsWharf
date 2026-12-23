import type { Client } from 'ssh2'
import type {
  DockerContainerInfo,
  ReleaseApplication,
  ReleasePrecheckItem,
  ReleasePrecheckResult
} from '../../shared/api'
import { listDockerContainers, probeHttpHealthTimed } from '../connectors/docker.connector'
import { connectSshClient, startSshScript } from '../connectors/ssh.connector'
import {
  findPortConflicts,
  parseDfAvailableKb,
  requestedHostPorts,
  usedHostPorts
} from './deploy.model'
import { resolvePrecheckGate } from './release.model'
import { resolveSshTarget } from './ssh.service'

/** 容量阈值：低于停止阈值直接拒绝，低于警告阈值仅提示。 */
const DISK_STOP_KB = 512 * 1024
const DISK_WARN_KB = 1024 * 1024
const MEM_STOP_KB = 128 * 1024
const MEM_WARN_KB = 256 * 1024

const SYSTEM_COMMAND =
  'df -kP "$HOME" 2>/dev/null; echo "#OPSMEM"; awk \'/MemAvailable/ {print $2}\' /proc/meminfo 2>/dev/null'

export interface ReleasePrecheckInput {
  revision?:string
  application: ReleaseApplication
  project: string
  images: string[]
  ports: string[]
}

function formatMb(kb: number): string {
  return `${Math.round(kb / 1024)} MB`
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function evaluateDiskCheck(availableKb: number | null): ReleasePrecheckItem {
  if (availableKb === null) {
    return {
      id: 'disk',
      label: '目标机磁盘',
      status: 'manual',
      detail: '无法读取磁盘可用空间，请人工确认容量'
    }
  }
  if (availableKb < DISK_STOP_KB) {
    return {
      id: 'disk',
      label: '目标机磁盘',
      status: 'blocked',
      detail: `可用空间 ${formatMb(availableKb)}，低于 ${formatMb(DISK_STOP_KB)} 停止阈值`
    }
  }
  if (availableKb < DISK_WARN_KB) {
    return {
      id: 'disk',
      label: '目标机磁盘',
      status: 'warn',
      detail: `可用空间 ${formatMb(availableKb)}，低于 ${formatMb(DISK_WARN_KB)} 建议值`
    }
  }
  return {
    id: 'disk',
    label: '目标机磁盘',
    status: 'pass',
    detail: `可用空间 ${formatMb(availableKb)}`
  }
}

export function evaluateMemoryCheck(availableKb: number | null): ReleasePrecheckItem {
  if (availableKb === null) {
    return {
      id: 'memory',
      label: '目标机内存',
      status: 'manual',
      detail: '无法读取 MemAvailable，请人工确认内存余量'
    }
  }
  if (availableKb < MEM_STOP_KB) {
    return {
      id: 'memory',
      label: '目标机内存',
      status: 'blocked',
      detail: `可用内存 ${formatMb(availableKb)}，低于 ${formatMb(MEM_STOP_KB)} 停止阈值`
    }
  }
  if (availableKb < MEM_WARN_KB) {
    return {
      id: 'memory',
      label: '目标机内存',
      status: 'warn',
      detail: `可用内存 ${formatMb(availableKb)}，低于 ${formatMb(MEM_WARN_KB)} 建议值`
    }
  }
  return {
    id: 'memory',
    label: '目标机内存',
    status: 'pass',
    detail: `可用内存 ${formatMb(availableKb)}`
  }
}

export function evaluatePortCheck(
  requested: string[],
  foreignUsed: string[],
  sameProjectUsed: string[]
): ReleasePrecheckItem {
  if (requested.length === 0) {
    return {
      id: 'ports',
      label: '端口占用',
      status: 'pass',
      detail: 'Compose 未声明宿主机端口'
    }
  }
  const conflicts = findPortConflicts(requested, foreignUsed)
  if (conflicts.length > 0) {
    return {
      id: 'ports',
      label: '端口占用',
      status: 'blocked',
      detail: `端口 ${conflicts.join('、')} 已被其他容器占用，compose up 会失败`
    }
  }
  const sameProject = findPortConflicts(requested, sameProjectUsed)
  if (sameProject.length > 0) {
    return {
      id: 'ports',
      label: '端口占用',
      status: 'pass',
      detail: `端口 ${sameProject.join('、')} 属于当前项目，将由 compose 重建`
    }
  }
  return {
    id: 'ports',
    label: '端口占用',
    status: 'pass',
    detail: `端口 ${requested.join('、')} 未被其他容器占用`
  }
}

function normalizeImage(value: string): string {
  return value.trim()
}

export function evaluateComposeDrift(
  nextImages: string[],
  currentContainers: DockerContainerInfo[]
): ReleasePrecheckItem {
  const running = currentContainers.filter((item) => item.state === 'running')
  if (running.length === 0) {
    return {
      id: 'compose',
      label: 'Compose 配置差异',
      status: 'pass',
      detail: '首次发布或当前项目无运行中容器'
    }
  }
  const next = [...new Set(nextImages.map(normalizeImage).filter(Boolean))]
  if (next.length === 0) {
    return {
      id: 'compose',
      label: 'Compose 配置差异',
      status: 'warn',
      detail: 'Compose 未声明镜像，无法对比当前运行配置'
    }
  }
  const current = [...new Set(running.map((item) => normalizeImage(item.image)).filter(Boolean))]
  const added = next.filter((image) => !current.includes(image))
  const removed = current.filter((image) => !next.includes(image))
  if (added.length === 0 && removed.length === 0) {
    return {
      id: 'compose',
      label: 'Compose 配置差异',
      status: 'pass',
      detail: '运行镜像与发布镜像一致'
    }
  }
  return {
    id: 'compose',
    label: 'Compose 配置差异',
    status: 'warn',
    detail: `镜像将变化：新增 ${added.join('、') || '无'}；移除 ${removed.join('、') || '无'}`
  }
}

function registryProbeUrl(raw: string): string | null {
  const value = raw.trim()
  if (!value) return null
  try {
    const withProtocol = /^https?:\/\//i.test(value) ? value : `https://${value}`
    const parsed = new URL(withProtocol)
    return `${parsed.protocol}//${parsed.host}/v2/`
  } catch {
    return null
  }
}

async function checkDependency(
  client: Client,
  application: ReleaseApplication
): Promise<{
  item: ReleasePrecheckItem
  baseline: ReleasePrecheckResult['baseline']
}> {
  const healthUrl =
    application.health.type === 'http'
      ? (application.health.url ?? '')
      : application.observation.httpUrl
  const registryUrl = application.registry ? registryProbeUrl(application.registry.url) : null
  const details: string[] = []
  let status: ReleasePrecheckItem['status'] = 'pass'
  let baseline: ReleasePrecheckResult['baseline'] = null

  const raise = (next: ReleasePrecheckItem['status']): void => {
    if (next === 'warn' && status === 'pass') status = 'warn'
    if (next === 'manual') status = 'manual'
  }

  if (healthUrl) {
    try {
      const probe = await probeHttpHealthTimed(client, healthUrl)
      baseline = { httpStatus: probe.status, latencyMs: probe.latencyMs }
      if (probe.status === null) {
        raise('warn')
        details.push(`健康端点 ${healthUrl} 无响应（首次发布可忽略）`)
      } else if (probe.status >= 200 && probe.status < 400) {
        details.push(
          `健康端点 HTTP ${probe.status}${probe.latencyMs === null ? '' : `，${probe.latencyMs}ms`}`
        )
      } else {
        raise('warn')
        details.push(
          `健康端点 HTTP ${probe.status}${probe.latencyMs === null ? '' : `，${probe.latencyMs}ms`}`
        )
      }
    } catch (error) {
      raise('warn')
      details.push(`健康端点探测失败：${message(error)}`)
    }
  }

  if (registryUrl) {
    try {
      const probe = await probeHttpHealthTimed(client, registryUrl)
      if (probe.status === null) {
        raise('warn')
        details.push(`镜像仓库 ${application.registry?.url ?? ''} 不可达`)
      } else {
        details.push(`镜像仓库可达（HTTP ${probe.status}）`)
      }
    } catch (error) {
      raise('warn')
      details.push(`镜像仓库探测失败：${message(error)}`)
    }
  }

  if (details.length === 0) {
    details.push('未配置 HTTP 依赖探针')
  }

  return {
    item: {
      id: 'dependency',
      label: '依赖可达性',
      status,
      detail: details.join('；')
    },
    baseline
  }
}

async function collectSystemMetrics(
  client: Client
): Promise<{ diskKb: number | null; memKb: number | null }> {
  let stdout = ''
  const handle = startSshScript(client, {
    command: SYSTEM_COMMAND,
    timeoutMs: 10_000,
    onOutput: (stream, chunk) => {
      if (stream === 'stdout') stdout += chunk
    }
  })
  const result = await handle.done
  const [diskPart, memPart] = stdout.split('#OPSMEM')
  const diskKb = parseDfAvailableKb(diskPart ?? '')
  const memText = (memPart ?? '').trim().split(/\s+/)[0] ?? ''
  const memKb = /^\d+$/.test(memText) ? Number(memText) : null
  if (result.exitCode !== 0 && diskKb === null && memKb === null) {
    throw new Error('无法读取目标机磁盘与内存信息')
  }
  return { diskKb, memKb }
}

function unavailable(error: unknown, startedAtMs: number): ReleasePrecheckResult {
  return {
    gate: 'manual',
    items: [
      {
        id: 'system',
        label: '目标机检查',
        status: 'manual',
        detail: `检查未完成：${message(error)}`
      }
    ],
    baseline: null,
    checkedAt: new Date().toISOString(),
    durationMs: Math.max(0, Date.now() - startedAtMs)
  }
}

/** 回滚为故障恢复动作：固定通过项，不因容量或迁移说明阻塞恢复。 */
export function buildRecoveryPrecheck(): ReleasePrecheckResult {
  return {
    gate: 'allow',
    items: [
      {
        id: 'recovery',
        label: '回滚恢复',
        status: 'pass',
        detail: '回滚为故障恢复动作，跳过发布前检查'
      }
    ],
    baseline: null,
    checkedAt: new Date().toISOString(),
    durationMs: 0
  }
}

/** 只读检查：固定命令采集容量与依赖，容器端口与镜像差异用于门禁。 */
export async function runReleasePrecheck(
  input: ReleasePrecheckInput
): Promise<ReleasePrecheckResult> {
  const startedAtMs = Date.now()
  try {
    const { target } = await resolveSshTarget(input.application.connectionId,input.revision)
    const client = await connectSshClient(target)
    try {
      const items: ReleasePrecheckItem[] = []
      const metrics = await collectSystemMetrics(client)
      items.push(evaluateDiskCheck(metrics.diskKb))
      items.push(evaluateMemoryCheck(metrics.memKb))

      let containers: DockerContainerInfo[] | null = null
      try {
        containers = await listDockerContainers(client)
      } catch (error) {
        items.push({
          id: 'ports',
          label: '端口占用',
          status: 'manual',
          detail: `无法读取容器端口：${message(error)}`
        })
        items.push({
          id: 'compose',
          label: 'Compose 配置差异',
          status: 'manual',
          detail: `无法读取当前容器：${message(error)}`
        })
      }
      if (containers) {
        const requested = requestedHostPorts(input.ports)
        const foreign = containers.filter((item) => item.project !== input.project)
        const sameProject = containers.filter((item) => item.project === input.project)
        items.push(
          evaluatePortCheck(
            requested,
            usedHostPorts(foreign.map((item) => item.ports)),
            usedHostPorts(sameProject.map((item) => item.ports))
          )
        )
        items.push(evaluateComposeDrift(input.images, sameProject))
      }

      const dependency = await checkDependency(client, input.application)
      items.push(dependency.item)
      items.push(
        input.application.migrationNote
          ? {
              id: 'migration',
              label: '迁移步骤',
              status: 'manual',
              detail: `需人工确认迁移/回滚步骤：${input.application.migrationNote.slice(0, 200)}`
            }
          : {
              id: 'migration',
              label: '迁移步骤',
              status: 'pass',
              detail: '未登记迁移步骤'
            }
      )

      return {
        gate: resolvePrecheckGate(items),
        items,
        baseline: dependency.baseline,
        checkedAt: new Date().toISOString(),
        durationMs: Math.max(0, Date.now() - startedAtMs)
      }
    } finally {
      client.end()
    }
  } catch (error) {
    return unavailable(error, startedAtMs)
  }
}
