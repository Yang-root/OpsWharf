import source from '../connectors/docker-init.py?raw'
import { sshDeploymentExecutor, type DeploymentExecutor } from '../connectors/deployment-executor'
import { connectSshClient } from '../connectors/ssh.connector'
import { resolveSshTarget } from './ssh.service'
import { assessDeployHost } from './deploy-probe.service'
import type { DeployProbeReport } from '../../shared/api'

export interface DockerInitOptions {
  manager: 'apt-get' | 'dnf'
  logMaxSizeMB?: number
  logMaxFiles?: number
  registryMirror?: string
}

interface Snapshot {
  before: string
  after: string
  active: boolean
  enabled: boolean
  packages: string[]
}

export interface DockerInitPlan {
  options: DockerInitOptions
  expected: Snapshot
}

export function initOptions(report: DeployProbeReport, size?: unknown, count?: unknown, mirror?: unknown): DockerInitOptions {
  if (!report.root) throw Error('初始化需要已授权的 root SSH 连接，不自动提权')
  const { blockers } = assessDeployHost(report, true)
  if (blockers.length) throw Error(blockers.join('；'))
  const options: DockerInitOptions = { manager: report.os === 'debian' || report.os === 'ubuntu' ? 'apt-get' : 'dnf' }
  if (mirror !== undefined) {
    if (typeof mirror !== 'string' || mirror.length > 255 || !/^https:\/\/[a-z0-9.-]+(?::\d{1,5})?\/?$/i.test(mirror) ||
        !URL.canParse(mirror)) throw Error('镜像加速地址仅允许不含凭据、路径和参数的 HTTPS 站点')
    options.registryMirror = new URL(mirror).origin
  }
  if (size === undefined && count === undefined) return options
  if (typeof size !== 'number' || !Number.isInteger(size) || size < 1 || size > 1024 ||
      typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > 100) {
    throw Error('请同时指定日志单文件大小（1～1024 MiB）及文件数（1～100）')
  }
  return { ...options, logMaxSizeMB: size, logMaxFiles: count }
}

const packageNames = new Set(['docker-ce', 'docker-ce-cli', 'containerd.io', 'docker-buildx-plugin', 'docker-compose-plugin'])
const fingerprint = /^(absent|[0-9a-f]{64})$/

export async function runInitCommand(executor: DeploymentExecutor, options: DockerInitOptions,
  signal: AbortSignal, expected?: Snapshot): Promise<Record<string, unknown>> {
  const result = await executor.run('/usr/bin/python3', ['-I', '-c', source, JSON.stringify({ options, expected })],
    expected ? 720_000 : 60_000, signal)
  if (result.timedOut || result.cancelled || result.truncated || result.signal || result.exitCode !== 0) {
    throw Error('初始化命令没有完整回执')
  }
  return JSON.parse(result.stdout)
}

export async function inspectInit(report: DeployProbeReport, options: DockerInitOptions, signal: AbortSignal): Promise<DockerInitPlan> {
  const { target } = await resolveSshTarget(report.connectionId, report.revision)
  signal.throwIfAborted()
  const client = await connectSshClient(target)
  try {
    const { before, after, active, enabled, packages } = await runInitCommand(sshDeploymentExecutor(client), options, signal)
    if (typeof before !== 'string' || typeof after !== 'string' || !fingerprint.test(before) ||
        !fingerprint.test(after) || typeof active !== 'boolean' || typeof enabled !== 'boolean' ||
        !Array.isArray(packages) || packages.length > 5 || !packages.every(name => packageNames.has(name))) {
      throw Error('无效回执')
    }
    return { options, expected: { before, after, active, enabled, packages } }
  } catch {
    throw Error('无法生成安装计划，请核对 Python 3、systemd、软件包冲突及 daemon.json')
  } finally { client.end() }
}

export async function applyInit(connectionId: string, revision: string, init: DockerInitPlan,
  signal: AbortSignal, check: () => void) {
  const { target } = await resolveSshTarget(connectionId, revision)
  check()
  const client = await connectSshClient(target)
  try {
    check()
    const result = await runInitCommand(sshDeploymentExecutor(client), init.options, signal, init.expected)
    const backup = typeof result.backup === 'string' && /^daemon\.json\.opswharf-\d+-[a-f0-9]{12}$/.test(result.backup)
      ? result.backup : undefined
    const phase = ['install','configure','service','verify'].find(v => v === result.phase)
    const version = /^v?\d+(?:\.\d+){1,3}(?:[-+][\w.-]+)?$/
    const { engineVersion, composeVersion } = result
    if (result.status === 'succeeded' && typeof engineVersion === 'string' && version.test(engineVersion) &&
        typeof composeVersion === 'string' && version.test(composeVersion) && parseInt(composeVersion.replace(/^v/, ''), 10) >= 2) {
      return { status: 'succeeded', backup, engineVersion, composeVersion,
        install: init.expected.packages.length ? 'succeeded' : 'skipped',
        configure: init.expected.before === init.expected.after ? 'skipped' : 'succeeded',
        summary: 'Docker 服务、开机启动、守护进程与 Compose 版本验证通过' }
    }
    if (result.status === 'invalidated') return { status: 'invalidated', summary: '目标配置或安装状态已变化，请重新规划' }
    if (result.status === 'rolled_back') {
      return { status: 'rolled_back', phase, backup, summary: '初始化失败，原配置已恢复并重新验活' }
    }
    return { status: 'manual_takeover', phase, backup, summary: '初始化失败，请核对软件包、配置备份与服务状态，勿重复执行' }
  } catch {
    return { status: 'manual_takeover', summary: '初始化回执不完整，请人工核对，不自动重试' }
  } finally { client.end() }
}
