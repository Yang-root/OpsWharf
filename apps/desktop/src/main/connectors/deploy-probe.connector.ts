import type { Client } from 'ssh2'
import type { DeployProbeReport } from '../../shared/api'
import { execSshCommand, posixQuote } from './ssh.connector'

// 只解析 os-release 的数据字段，不执行文件内容。端口仅在主进程比对，命令无用户参数。
const probeScript = String.raw`
export LC_ALL=C
printf 'probe=1\n'
awk -F= '/^(ID|VERSION_ID)=/{gsub(/"/,"",$2);print $1 "=" $2}
  /^NAME=.*CentOS Stream/{print "stream=1"}' /etc/os-release
printf 'arch=%s\nkernel=%s\ncpu=%s\n' "$(uname -m)" "$(uname -r)" "$(getconf _NPROCESSORS_ONLN)"
awk '/^MemAvailable:/{print "memory=" $2}' /proc/meminfo
df -Pk "$HOME" | awk 'NR==2{print "disk=" $4}'
printf 'uid=%s\n' "$(id -u)"
if [ -d "$HOME" ] && [ -w "$HOME" ] && [ -x "$HOME" ]; then echo home=1; else echo home=0; fi
if command -v kubectl >/dev/null; then echo kubectl=1; else echo kubectl=0; fi
if command -v docker >/dev/null; then
  echo docker=1
  unset DOCKER_CONTEXT DOCKER_HOST DOCKER_TLS_VERIFY DOCKER_CERT_PATH
  if v=$(docker --host unix:///var/run/docker.sock version --format '{{.Server.Version}}'); then printf 'daemon=%s\n' "$v"; fi
  if v=$(docker compose version --short); then printf 'compose=%s\n' "$v"; fi
else
  echo docker=0
fi
printf 'selinux=%s\nfirewall=%s\n' "$(getenforce)" "$(systemctl is-active firewalld)"
if listeners=$(ss -H -ltn); then
  printf '%s\n' "$listeners" | awk 'NF{n=split($4,p,":");print "listen=" p[n]}'
  echo sockets=1
fi
echo end=1
`

export const DEPLOY_PROBE_COMMAND = 'sh -c ' + posixQuote(probeScript)

type Facts = Omit<DeployProbeReport, 'connectionId' | 'revision' | 'checkedAt' | 'blockers' | 'warnings' | 'summary'>

export function parseDeployProbe(stdout: string, ports: number[]): Facts {
  const fields = new Map<string, string>()
  const listening = new Set<number>()
  let validPorts = true
  for (const line of stdout.trim().split(/\r?\n/)) {
    const pair = /^(\w+)=(.*)$/.exec(line)
    if (!pair) continue
    const [, key, value] = pair
    if (key === 'listen') {
      if (!/^\d{1,5}$/.test(value) || +value < 1 || +value > 65535) validPorts = false
      else listening.add(+value)
    } else {
      if (fields.has(key)) throw new Error('环境探测返回了重复字段')
      fields.set(key, value)
    }
  }
  if (fields.get('probe') !== '1' || fields.get('end') !== '1') throw new Error('环境探测回执不完整')
  const value = (key: string, pattern: RegExp) => {
    const raw = fields.get(key)
    return raw && pattern.test(raw) ? raw : null
  }
  const number = (key: string) => {
    const raw = value(key, /^\d{1,15}$/)
    return raw === null ? null : Number(raw)
  }
  const flag = (key: string) => {
    const raw = value(key, /^[01]$/)
    return raw === null ? null : raw === '1'
  }
  const id = value('ID', /^[a-z0-9._-]{1,24}$/)
  const version = /^v?\d+(\.\d+){1,3}([-+][a-zA-Z0-9.-]{1,24})?$/
  const selinux = fields.get('selinux')
  const firewall = fields.get('firewall')
  const uid = number('uid')
  return {
    os: id === 'centos' && flag('stream') ? 'centos-stream' : id,
    version: value('VERSION_ID', /^\d{1,3}(\.\d{1,3}){0,2}$/),
    arch: value('arch', /^[a-z0-9_]{2,16}$/),
    kernel: value('kernel', /^\d+\.\d+[\w.+-]{0,60}$/),
    cpuCount: number('cpu'),
    memoryAvailableKiB: number('memory'),
    homeFreeKiB: number('disk'),
    homeWritable: flag('home'),
    root: uid === null ? null : uid === 0,
    dockerInstalled: flag('docker'),
    daemonVersion: value('daemon', version),
    composeVersion: value('compose', version),
    kubectlInstalled: flag('kubectl'),
    selinux: selinux === 'Enforcing' || selinux === 'Permissive' || selinux === 'Disabled' ? selinux : null,
    firewalld: firewall === 'active' || firewall === 'inactive' || firewall === 'failed' ? firewall : null,
    ports: ports.map(port => ({
      port,
      state: !flag('sockets') || !validPorts ? 'unknown' : listening.has(port) ? 'listening' : 'not_listening'
    }))
  }
}

export async function readDeployProbe(client: Client, ports: number[]): Promise<Facts> {
  const result = await execSshCommand(client, DEPLOY_PROBE_COMMAND, 15_000)
  if (result.exitCode !== 0 || result.truncated) throw new Error('环境探测失败或输出被截断')
  return parseDeployProbe(result.stdout, ports)
}
