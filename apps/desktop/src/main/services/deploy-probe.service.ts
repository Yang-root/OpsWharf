import type { DeployProbeInput, DeployProbeReport } from '../../shared/api'
import { readDeployProbe } from '../connectors/deploy-probe.connector'
import { connectSshClient } from '../connectors/ssh.connector'
import { resolveSshTarget } from './ssh.service'

export function validateProbeInput(input: unknown): DeployProbeInput {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).some(k => k !== 'connectionId' && k !== 'ports')) {
    throw new Error('环境探测只接受 connectionId 和 ports')
  }
  const { connectionId, ports = [] } = input as Record<string, unknown>
  if (typeof connectionId !== 'string' || !/^[\w.-]{1,128}$/.test(connectionId)) {
    throw new Error('连接编号无效')
  }
  if (!Array.isArray(ports) || ports.length > 32 || new Set(ports).size !== ports.length ||
      [...ports].some(p => !Number.isInteger(p) || p < 1 || p > 65535)) {
    throw new Error('端口必须是 1 至 65535 的整数，最多 32 个且不能重复')
  }
  return { connectionId, ports: [...ports] }
}

export function assessDeployHost(facts: Awaited<ReturnType<typeof readDeployProbe>>, initialization = false) {
  const blockers: string[] = []
  const warnings: string[] = []
  const { os, version, arch } = facts
  const major = version?.split('.')[0]
  const supported = (os === 'ubuntu' && (version === '22.04' || version === '24.04')) ||
    (os === 'debian' && major === '12') ||
    ((os === 'rocky' || os === 'almalinux') && (major === '8' || major === '9')) ||
    (os === 'centos-stream' && major === '9')
  if (os === 'centos' && major === '7') {
    blockers.push('CentOS 7 已停止维护，存量兼容模式需人工核验镜像源和版本，建议升级')
  } else if (!supported) blockers.push('发行版或版本未纳入支持范围，请人工核对')
  if (arch !== 'x86_64') blockers.push('架构未知或尚未验证，首批仅支持 x86_64')
  if (!facts.cpuCount || !facts.memoryAvailableKiB) blockers.push('CPU 或可用内存缺失或不足')
  if (facts.homeFreeKiB === null || facts.homeFreeKiB < 1_048_576) blockers.push('主目录可用空间未知或低于 1 GiB')
  if (!facts.homeWritable) blockers.push('未确认主目录可写')
  if (!initialization) {
    if (!facts.dockerInstalled) blockers.push('未检测到 Docker CLI')
    else if (!facts.daemonVersion) blockers.push('无法访问本机 Docker 服务，请核对服务和套接字权限')
    if (!facts.composeVersion || Number.parseInt(facts.composeVersion.replace(/^v/, ''), 10) < 2) {
      blockers.push('未检测到可用的 Compose v2 或更高版本')
    }
  }
  const occupied = facts.ports.filter(p => p.state === 'listening').map(p => p.port)
  if (occupied.length) blockers.push('TCP 端口已监听，请核对是否为原项目：' + occupied.join('、'))
  if (facts.ports.some(p => p.state === 'unknown')) blockers.push('未能核对指定 TCP 端口的监听状态')
  if (!facts.ports.length) warnings.push('未指定 TCP 端口，未检查端口冲突')
  if (facts.root !== true) warnings.push('未确认 root 权限，未尝试提权')
  if (!facts.selinux || !facts.firewalld) warnings.push('未完整获取 SELinux 或 firewalld 状态')
  const summary = blockers.length
    ? '主机预检发现 ' + blockers.length + ' 个阻塞项，未执行部署'
    : '主机基础预检未发现阻塞项，仍需项目预览和审批，未执行部署'
  return { blockers, warnings, summary }
}

export async function probeDeployHost(input: unknown, revision: string): Promise<DeployProbeReport> {
  const { connectionId, ports = [] } = validateProbeInput(input)
  if (!revision) throw new Error('缺少授权连接修订，请重新选择任务范围')
  const { target } = await resolveSshTarget(connectionId, revision)
  const client = await connectSshClient(target).catch(() => {
    throw new Error('SSH 连接失败，请在连接管理中核对目标、主机密钥及凭据')
  })
  try {
    const facts = await readDeployProbe(client, ports)
    return { connectionId, revision, checkedAt: new Date().toISOString(), ...facts, ...assessDeployHost(facts) }
  } catch (error) {
    if (error instanceof Error && error.message === '命令执行超时') throw new Error('SSH 环境探测超时')
    throw new Error('环境探测失败或回执不完整，请核对目标主机')
  } finally {
    client.end()
  }
}
