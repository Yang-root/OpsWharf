import { execFile } from 'node:child_process'
import type { DeploymentExecutor } from './deployment-executor'

export type KubectlRunner = (args: string[], timeoutMs?: number, stdin?: string) => Promise<string>
export class KubectlError extends Error {}
export const contextQuery = ['config', 'view', '--minify',
  '-o', 'jsonpath={.current-context}{"\\n"}{.clusters[0].cluster.server}{"\\n"}{.clusters[0].cluster.insecure-skip-tls-verify}{"\\n"}{.users[0].user.exec.command}{"\\n"}{.clusters[0].cluster.proxy-url}']

const name = '[a-z0-9][a-z0-9.-]{0,252}'
const kinds = 'pods|deployments|statefulsets|daemonsets|jobs|services|ingresses|persistentvolumeclaims|events'
const same = (args: string[], template: string[]) => args.length === template.length && args.every((s,i) => s === template[i])

// Validate exact argument boundaries. No free-form flags, paths, config dumps or plugin invocation.
export function assertKubectl(args: string[], stdin?: string) {
  const deny = () => { throw new KubectlError('kubectl 操作不在白名单内') }
  if (args.some(a => typeof a !== 'string' || /[\0\r\n]/.test(a))) deny()
  const ctx = /^--context=[a-zA-Z0-9][a-zA-Z0-9.:_@/-]{0,199}$/
  if (stdin === undefined && (same(args, contextQuery) ||
    (ctx.test(args[3]) && same(args, ['config','view','--minify',args[3],'-o','jsonpath={.clusters[0].cluster.server}'])))) return
  if (!ctx.test(args[0]) || !/^--namespace=[a-z0-9][a-z0-9-]{0,62}$/.test(args[1]) ||
      !/^--server=https?:\/\/[a-zA-Z0-9.:[\]-]+$/.test(args[2]) ||
      args[3] !== (args[4] === 'rollout' ? '--request-timeout=95s' : '--request-timeout=12s')) deny()
  const cmd = args.slice(4)
  if (stdin !== undefined) {
    if (Buffer.byteLength(stdin) > 65536 || !stdin.length) deny()
    for (const base of [['create', '--field-manager=opswharf'], ['apply', '--server-side', '--field-manager=opswharf']]) {
      for (const flags of [[], ['--dry-run=server']]) {
        if (same(cmd, [...base, ...flags, '-f','-','-o','json'])) return
      }
    }
    deny()
  }
  const valid = new RegExp('^' + name + '$')
  if (cmd[0] === 'patch' && valid.test(cmd[2]) &&
      [[],['--dry-run=server']].some(flags=>same(cmd, ['patch','deployment',cmd[2],'--type=json','-p',cmd[5],...flags,'-o','json'])) && cmd[5]?.startsWith('[')) return
  if (cmd.some(s => /\s/.test(s))) deny()
  const commands = [
    'get (' + kinds + ') -o json --chunk-size=100',
    'get deployment ' + name + ' (--ignore-not-found=true )?-o json',
    'get (pods|replicasets) -l app=' + name + ' -o json',
    'get (service|pdb|hpa|ingress|ingressclass) ' + name + ' --ignore-not-found=true -o json',
    'get hpa -o json',
    'get endpointslices -l kubernetes\\.io/service-name=opslb-[a-z0-9-]{1,40} -o json',
    'delete (service|pdb|hpa|ingress) opslb-[a-z0-9-]{1,40} --wait=true --timeout=10s',
    'get nodes -o json',
    'top nodes --no-headers',
    'top pods -l app=' + name + ' --no-headers',
    'auth can-i delete (services|poddisruptionbudgets|horizontalpodautoscalers|ingresses)/opslb-[a-z0-9-]{1,40}',
    'version -o json',
    'logs pod/' + name + ' --all-containers=true --tail=200 --limit-bytes=32768 --timestamps --prefix --previous=(true|false)',
    'rollout status deployment/' + name + ' --timeout=90s'
  ]
  if (!commands.some(pattern => new RegExp('^' + pattern + '$').test(cmd.join(' ')))) deny()
}

function failure(stderr: string): KubectlError {
  return new KubectlError(/forbidden|unauthorized/i.test(stderr) ? '访问被拒绝，请核对 RBAC 和凭据'
    : /notfound|not found/i.test(stderr) ? '未找到 kubectl、资源或 context'
    : /conflict|test failed|invalid/i.test(stderr) ? '资源已变化或校验失败，请重新规划'
    : /timeout|deadline/i.test(stderr) ? '集群请求超时，请核对原状态'
    : 'kubectl 请求失败，请检查 API Server、证书及连接')
}

export const localKubectl: KubectlRunner = (args, timeout, stdin) => runLocal(args,timeout,stdin)

export function fileKubectl(path: string): KubectlRunner {
  return (args, timeout, stdin) => runLocal(args,timeout,stdin,path)
}

async function runLocal(args: string[], timeout = 16000, stdin?: string, path?: string): Promise<string> {
  assertKubectl(args, stdin)
  if (path) args = ['--kubeconfig=' + path, ...args]
  return new Promise((resolve, reject) => {
    const child = execFile('kubectl', args, { shell: false, windowsHide: true, timeout,
      maxBuffer: 4 * 1024 * 1024, encoding: 'utf8' }, (error, stdout, stderr) => {
      if (!error) return resolve(stdout)
      if (error.code === 'ENOENT') return reject(new KubectlError('未找到 kubectl，请检查 PATH'))
      if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return reject(new KubectlError('响应超过 4 MiB，请缩小目标范围'))
      reject(failure(error.killed ? 'timeout' : stderr))
    })
    child.stdin?.on('error', () => reject(new KubectlError('无法传入工作负载清单')))
    child.stdin?.end(stdin)
  })
}

export function sshKubectl(executor: DeploymentExecutor, k3s: boolean, signal: AbortSignal): KubectlRunner {
  return async (args, timeout = 16000, stdin) => {
    assertKubectl(args, stdin)
    signal.throwIfAborted()
    const command = k3s ? ['/usr/local/bin/k3s', 'kubectl', '--kubeconfig=/etc/rancher/k3s/k3s.yaml'] : ['kubectl']
    const result = await executor.run('/usr/bin/env', ['-u', 'KUBECONFIG', ...command, ...args], timeout, signal, stdin)
    if (result.truncated) throw new KubectlError('kubectl 输出超过 256 KiB，请缩小查询范围')
    if (signal.aborted || result.cancelled || result.timedOut || result.signal || result.exitCode === null) {
      throw new KubectlError('kubectl 超时或中断，结果未确认')
    }
    if (result.exitCode !== 0) throw failure(result.stderr)
    return result.stdout
  }
}
