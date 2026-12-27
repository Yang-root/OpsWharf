import { randomUUID } from 'node:crypto'
import type { KubeAction, KubeRequest, KubeResult, InfraRead } from '../../shared/infra'
import type { Environment } from '../../shared/api'
import { connectSshClient } from '../connectors/ssh.connector'
import { sshDeploymentExecutor, type DeploymentExecutor } from '../connectors/deployment-executor'
import { contextQuery, KubectlError, sshKubectl, type KubectlRunner } from '../connectors/kubectl-runner'
import bootstrap from '../connectors/k3s-init.py?raw'
import { loadCluster, requireEncryption, saveCluster, type ClusterRef, type KubeStore, type KubeRun } from '../models/kube.repository'
import { resolveSshTarget } from './ssh.service'
import { DeploymentBusyError, withDeploymentLock } from './deployment-lock'
import { readCluster } from './infra.kube'
import { ensure, InfraError, validateTarget } from './infra.model'
import { digest, dns, previewWorkload, publishWorkload, type WorkloadPreview } from './kube-workload'
import { assessDeployHost, probeDeployHost } from './deploy-probe.service'

export interface KubeAuthorization {
  signal: AbortSignal
  check(): void
  approve(detail: string, env: Environment, id: string): Promise<boolean>
}
type Host = Pick<KubeRequest, 'connectionId' | 'revision'> & { env: Environment; name: string }
type Intent = { type: 'create'; checksum: string } |
  { type: 'apply' | 'rollback'; ref: ClusterRef; preview: WorkloadPreview }
type Plan = { host: Host; intent: Intent; summary: string; planId: string; expiresAt: number }
const plans = new Map<string, Plan>()
const actions: Record<KubeAction, string[]> = {
  import: ['namespace','writable','k3s'], clusterPlan: [], create: ['planId','planHash'],
  workloadPlan: ['manifest'], apply: ['planId','planHash'], rollback: ['runId'],
  status: ['kind'], events: [], logs: ['pod']
}
export const kubeWrites = new Set<KubeAction>(['import','create','apply','rollback'])

function validate(input: KubeRequest) {
  ensure(input && Object.hasOwn(actions, input.action) && typeof input.action === 'string' &&
    Object.keys(input).every(k => ['connectionId','revision','action',...actions[input.action]].includes(k)), '无效的 Kubernetes 参数')
  for (const key of ['connectionId','revision'] as const) {
    ensure(typeof input[key] === 'string' && input[key].length && input[key].length <= 128, '缺少已授权 SSH 目标或修订')
  }
  for (const key of ['k3s','writable'] as const) ensure(input[key] === undefined || typeof input[key] === 'boolean', '集群选项无效')
  if (input.action === 'import') dns(input.namespace)
  if (input.action === 'logs') ensure(typeof input.pod === 'string' && input.pod.length, '请指定 Pod')
  if (input.action === 'rollback') ensure(typeof input.runId === 'string' && input.runId.length, '缺少原发布编号')
}
function plan(host: Host, intent: Intent, summary: string): Plan {
  return { host, intent, summary, planId: randomUUID(), expiresAt: Date.now() + 300000 }
}
function offer(value: Plan): KubeResult {
  ensure(plans.size < 32, '待确认计划过多，请稍后再试')
  plans.set(value.planId, value)
  setTimeout(() => plans.delete(value.planId), 300000).unref()
  return { status: 'planned', summary: value.summary, planId: value.planId, planHash: digest(value), expiresAt: value.expiresAt }
}
function consume(input: KubeRequest, host: Host) {
  const stored = plans.get(input.planId ?? '')
  ensure(stored && stored.intent.type === input.action && digest(stored.host) === digest(host) &&
    digest(stored) === input.planHash && stored.expiresAt > Date.now(), '计划已过期、类型或目标不符')
  plans.delete(stored.planId)
  return stored
}

/** 纯只读窥视 K8s 私有计划池：不消费、不续期。 */
export function peekKubePlan(planId: string, planHash: string): {
  planId: string
  planHash: string
  action: 'create' | 'apply' | 'rollback'
  connectionId: string
  revision: string
  env: Environment
  connectionName: string
  summary: string
  expiresAt: number
} | null {
  const stored = plans.get(planId)
  if (!stored || stored.expiresAt <= Date.now() || digest(stored) !== planHash) return null
  return {
    planId: stored.planId,
    planHash,
    action: stored.intent.type,
    connectionId: stored.host.connectionId,
    revision: stored.host.revision,
    env: stored.host.env,
    connectionName: stored.host.name,
    summary: stored.summary,
    expiresAt: stored.expiresAt
  }
}
function bind(run: KubectlRunner, ref: ClusterRef): KubectlRunner {
  return (args, timeout, stdin) => run(['--context=' + ref.context, '--namespace=' + ref.scope,
    '--server=' + ref.endpoint, args[0] === 'rollout' ? '--request-timeout=95s' : '--request-timeout=12s', ...args], timeout, stdin)
}
async function fingerprint(exec: DeploymentExecutor, k3s: boolean, signal: AbortSignal) {
  const file = k3s ? '/etc/rancher/k3s/k3s.yaml' : '"$HOME/.kube/config"'
  const cmd = 'f=' + file + '; test -f "$f" && test ! -L "$f" && test "$(stat -c %u "$f")" = "$(id -u)" && ' +
    'case "$(stat -c %a "$f")" in 400|600) sha256sum < "$f";; *) exit 1;; esac'
  const result = await exec.run('/bin/sh',['-c',cmd],10000,signal)
  const hash = result.stdout.trim().split(/\s+/)[0]
  ensure(result.exitCode === 0 && !result.truncated && !result.cancelled && !result.timedOut &&
    /^[a-f0-9]{64}$/.test(hash), '请核对远端 kubeconfig 属主与权限，要求 0400 或 0600')
  return hash
}
async function identify(host: Host, executor: DeploymentExecutor, signal: AbortSignal, scope: string, writable: boolean, k3s: boolean) {
  const hash = await fingerprint(executor, k3s, signal)
  const run = sshKubectl(executor,k3s,signal)
  const [context, endpoint, insecure, plugin, proxy, ...extra] = (await run(contextQuery)).split('\n')
  ensure(context && /^[\w.:@/-]{1,200}$/.test(context) && endpoint && /^https:\/\/[\w.:[\]-]+\/?$/.test(endpoint) &&
    (!insecure || insecure === 'false') && !plugin && !proxy && !extra.length, '需要可信的 HTTPS context，不接受跳过证书校验、外部插件或代理')
  const ref: ClusterRef = { connectionId: host.connectionId, revision: host.revision, env: host.env, scope, writable,
    k3s, fingerprint: hash, context, endpoint: endpoint.replace(/\/$/, '') }
  return ref
}
export async function connectRef(host: Host, executor: DeploymentExecutor, signal: AbortSignal, ref: ClusterRef) {
  ensure(ref.revision === host.revision && ref.env === host.env, '连接已变化，请重新纳管')
  const fresh = await identify(host,executor,signal,ref.scope,ref.writable,ref.k3s)
  ensure(digest(fresh) === digest(ref), '集群引用或凭据已变化，请重新纳管')
  const run = sshKubectl(executor,ref.k3s,signal)
  return { run, scoped: bind(run,ref) }
}
async function snapshot(ref: ClusterRef, run: KubectlRunner, input: Partial<KubeRequest>) {
  const target = { ...ref, id: ref.connectionId, type: 'k8s' as const }
  const kind = input.action === 'logs' ? 'logs' : input.action === 'events' ? 'events' : input.kind ?? 'pods'
  ensure(kind !== 'logs' || input.action === 'logs', '请使用日志查询')
  const query: InfraRead = { profileId: target.id, kind: kind as InfraRead['kind'], filter: input.pod }
  validateTarget([target], query)
  const result = await readCluster(target, query, run)
  const rows = result.rows.slice(0, 40).map(r => ({ name: r.name.slice(0,253), state: r.state.slice(0,100),
    warning: r.warning, detail: r.detail.slice(0, kind === 'logs' ? 4096 : 300) }))
  return { rows, summary: ref.scope + ' · ' + kind + ' · ' + result.note + '，本次展示 ' + rows.length + ' 项' }
}
async function checkHost(host: Host, executor: DeploymentExecutor, signal: AbortSignal) {
  const checksum = process.env.OPSWHARF_K3S_SHA256
  ensure(host.env !== 'prod', '单节点引导仅用于隔离测试环境')
  ensure(checksum && /^[a-f0-9]{64}$/.test(checksum), '桌面未配置可信 OPSWHARF_K3S_SHA256')
  ensure(!await loadCluster(host.connectionId), '此连接已纳管，不允许创建集群')
  const facts = await probeDeployHost({ connectionId: host.connectionId, ports: [6443,10250,2379,2380] },host.revision)
  const { blockers } = assessDeployHost(facts,true)
  ensure(facts.root && !facts.kubectlInstalled && !facts.dockerInstalled && (facts.cpuCount ?? 0) >= 2 &&
    (facts.memoryAvailableKiB ?? 0) >= 2097152 && !blockers.length, '需要独立 root 测试机、2 核、2 GiB 可用内存和空闲端口 ' + blockers.join('，'))
  const result = await executor.run('/usr/bin/python3',['-I','-c',bootstrap,checksum,'check'],30000,signal)
  ensure(result.exitCode === 0 && result.stdout.trim() === 'checked', '请核对安装包、哈希、systemd、空间和残留集群')
  return checksum
}

export async function kubeRequest(input: KubeRequest, auth: KubeAuthorization): Promise<KubeResult> {
  try {
    validate(input)
    auth.check()
    auth.signal.throwIfAborted()
    const { connectionId, revision, action } = input
    return await withDeploymentLock(connectionId, async (): Promise<KubeResult> => {
      const { connection, target } = await resolveSshTarget(connectionId,revision)
      const host = { connectionId, revision, name: connection.name, env: connection.env }
      const { signal } = auth
      const client = await connectSshClient(target)
      const exec = sshDeploymentExecutor(client)
      const check = async (expiresAt: number) => {
        const current = (await resolveSshTarget(connectionId,revision)).connection
        ensure(current.env === host.env && current.name === host.name, '连接已变化')
        auth.check()
        signal.throwIfAborted()
        ensure(expiresAt > Date.now(), '审批已过期，请重新规划')
      }
      async function approve(summary: string, hash: string, expiresAt: number) {
        await check(expiresAt)
        const detail = [host.name + ' · ' + host.env + ' · ' + connectionId, summary, '计划哈希 ' + hash,
          '有效期至 ' + new Date(expiresAt).toISOString()].join('\n')
        ensure(await auth.approve(detail,host.env,randomUUID()), '用户拒绝或审批超时')
        await check(expiresAt)
      }
      try {
        if (action === 'clusterPlan' || action === 'create') {
          await requireEncryption()
          const checksum = await checkHost(host,exec,signal)
          if (action === 'clusterPlan') return offer(plan(host,{ type:'create', checksum },
            '在独立测试机安装单节点 k3s，使用 /opt/opswharf/k3s，SHA256 ' + checksum +
            '。创建并启用 systemd 服务，使用 6443 端口，禁用 Traefik 与 ServiceLB。Ready 后只读纳管 default。失败仅尝试移除本次服务与二进制，保留集群数据。'))
          const p = consume(input,host)
          ensure(p.intent.type === 'create' && checksum === p.intent.checksum, '安装材料已变化')
          const planHash = digest(p)
          await approve(p.summary,planHash,p.expiresAt)
          ensure(await checkHost(host,exec,signal) === checksum, '安装材料已变化')
          await check(p.expiresAt)
          try {
            const result = await exec.run('/usr/bin/python3',['-I','-c',bootstrap,checksum,'install'],420000,signal)
            if (result.stdout.trim() === 'cleaned') return { status:'manual_takeover', planHash, summary:'安装失败，已清理本次服务和二进制，请核对残留数据' }
            ensure(result.exitCode === 0 && !result.cancelled && !result.timedOut && !result.truncated && result.stdout.trim() === 'ready', '节点未确认')
            const ref = await identify(host,exec,signal,'default',false,true)
            const run = sshKubectl(exec,true,signal)
            await snapshot(ref,run,{})
            auth.check()
            await saveCluster({ ref, runs: [] })
            return { status:'succeeded', planHash, summary:'单节点 k3s 已 Ready，default 已只读纳管' }
          } catch { return { status:'manual_takeover', planHash, summary:'集群创建或登记未能确认，请核对服务和节点，不要重复安装' } }
        }
        const store = await loadCluster(connectionId)
        if (action === 'import') {
          await requireEncryption()
          const ref = await identify(host,exec,signal,input.namespace!,!!input.writable,!!input.k3s)
          const evidence = await snapshot(ref,sshKubectl(exec,ref.k3s,signal),{})
          const same = store && digest({ ...store.ref, writable: ref.writable }) === digest(ref)
          const summary = '纳管 ' + ref.context + ' · ' + ref.endpoint + ' · ' + ref.scope +
            (ref.writable ? '，允许逐次审批发布' : '，只读') + (store && !same ? '。替换已有引用并清空本连接的工作负载恢复记录' : '')
          const expires = Date.now() + 300000
          const planHash = digest({ host, ref, expires })
          await approve(summary,planHash,expires)
          await connectRef(host,exec,signal,ref)
          await check(expires)
          await saveCluster(same ? { ...store, ref } : { ref, runs: [] })
          return { status:'succeeded', planHash, summary: '已加密保存引用。' + evidence.summary }
        }
        ensure(store, '请先纳管 SSH 集群')
        const { ref, runs } = store
        const { run, scoped } = await connectRef(host,exec,signal,ref)
        if (['status','events','logs'].includes(action)) {
          const evidence = await snapshot(ref,run,input)
          const recent = runs.slice(0,5).map(r => r.name + ' ' + r.id + ' ' + (r.status === 'pending' ? '未确认' : r.status))
          return { status:'succeeded', rows: evidence.rows, summary: evidence.summary + (ref.writable ? ' · 可审批发布' : ' · 只读') +
            (recent.length ? '\n近期发布\n' + recent.join('\n') : '') }
        }
        ensure(ref.writable, '只读集群禁止发布与恢复')
        const label = ref.context + ' · ' + ref.endpoint + ' · ' + ref.scope + '\n'
        let p: Plan
        if (action === 'apply') p = consume(input,host)
        else {
          const rollback = action === 'rollback' ? runs.find(row => row.id === input.runId) : undefined
          if (action === 'rollback') ensure(rollback?.previous, '找不到可恢复的上一份清单')
          const preview = await previewWorkload(scoped,ref.scope,rollback?.previous ?? input.manifest,runs,rollback?.id)
          p = plan(host,{ type: rollback ? 'rollback' : 'apply', ref, preview }, label + (rollback ? '恢复 ' + rollback.id + '\n' : '') + preview.diff)
          if (!rollback) return offer(p)
        }
        ensure(p.intent.type !== 'create' && digest(p.intent.ref) === digest(ref), '集群引用已变化')
        const { preview } = p.intent
        const planHash = digest(p)
        await approve(p.summary + '\n' + preview.manifest,planHash,p.expiresAt)
        const refreshed = await connectRef(host,exec,signal,ref)
        const latest = await previewWorkload(refreshed.scoped,ref.scope,preview.manifest,runs,preview.rollbackOf)
        ensure(digest(latest) === digest(preview), '预检结果已变化，请重新规划')
        await check(p.expiresAt)
        return await executeWorkload(store, preview, planHash, refreshed.scoped, signal, () => check(p.expiresAt))
      } finally { client.end() }
    })
  } catch (error) {
    if (error instanceof InfraError || error instanceof KubectlError || error instanceof DeploymentBusyError) throw error
    throw new InfraError('未能完成集群请求，请核对 SSH、连接修订、系统加密及集群配置')
  }
}

async function executeWorkload(store: KubeStore, preview: WorkloadPreview, planHash: string,
  run: KubectlRunner, signal: AbortSignal, check: () => Promise<void>): Promise<KubeResult> {
  const row: KubeRun = { id: randomUUID(), planHash, name: preview.name, status: 'pending',
    manifest: preview.manifest, previous: preview.previous, rollbackOf: preview.rollbackOf }
  const receipt = { planHash, runId: row.id }
  store.runs = [row,...store.runs].slice(0,60)
  await saveCluster(store)
  try {
    await check()
    await publishWorkload(run,preview,row,signal,() => saveCluster(store))
    row.status = 'succeeded'
    await saveCluster(store)
    return { ...receipt, status:'succeeded', summary: (row.rollbackOf ? '恢复' : '发布') + '通过 rollout 和两次 Pod 就绪检查，未验证业务入口' }
  } catch {
    row.status = 'manual_takeover'
    await saveCluster(store).catch(() => {})
    return { ...receipt, status:'manual_takeover', summary:'未确认发布成功，请按编号核对 Pod 和事件，不要重复提交' }
  }
}
