import type { K8sClusterTarget, K8sGraphSnapshot } from '../../shared/contracts/k8s-graph'
import type { KubectlRunner } from '../connectors/kubectl-runner'
import { localKubectl } from '../connectors/kubectl-runner'
import { connectSshClient } from '../connectors/ssh.connector'
import { sshDeploymentExecutor } from '../connectors/deployment-executor'
import { readConnections } from '../models/connection.repository'
import { loadCluster, type KubeStore } from '../models/kube.repository'
import { loadImports, withConfig, type Imported } from '../models/k8s-graph-config'
import { ensure, readTargets, type InfraTarget } from './infra.model'
import { collectGraph, graphBatch } from './k8s-graph.service'
import { resolveSshTarget } from './ssh.service'
import { connectRef } from './kube.service'
import { digest } from './kube-workload'

type LocalTarget = Extract<InfraTarget,{type:'k8s'}>
export function localProfile(item: Imported): LocalTarget {
  return { type:'k8s', id:item.target.id, context:item.context, endpoint:item.endpoint,
    scope:item.target.namespace, env:item.target.env, writable:!item.target.readOnly }
}
export async function infraTargets() {
  const imported = await loadImports().catch(() => [])
  return [...readTargets(process.env), ...imported.map(localProfile)]
}
export function infraRunner(id: string): KubectlRunner {
  if (!id.startsWith('file/')) return localKubectl
  return async (args,timeout,stdin) => {
    const item = (await loadImports()).find(c => c.target.id === id)
    ensure(item,'集群已移除')
    return withConfig(item,run => run(args,timeout,stdin))
  }
}
export async function localProbe<T>(profile: LocalTarget, run: KubectlRunner, work:(run:KubectlRunner)=>Promise<T>) {
  const context = '--context=' + profile.context
  const server = await run(['config','view','--minify', context,'-o','jsonpath={.clusters[0].cluster.server}'],8000)
  ensure(server.trim().replace(/\/$/,'') === profile.endpoint,'context 与 API 地址不匹配')
  return work((args,timeout) => run([context,'--namespace=' + profile.scope,'--server=' + profile.endpoint,
    '--request-timeout=12s',...args],timeout))
}
export function sshGraphTarget(store: KubeStore, name: string): K8sClusterTarget {
  const {connectionId,scope,env,writable,context,endpoint} = store.ref
  return { id:'ssh/' + connectionId + '/' + digest([context,endpoint,scope]).slice(0,16),
    connectionId, revision:store.ref.revision, name:name + ' · ' + context, namespace:scope, env, readOnly:!writable, source:'ssh' }
}
export async function withSshGraph<T>(connectionId:string,revision:string,signal:AbortSignal,
  work:(target:K8sClusterTarget,store:KubeStore,run:KubectlRunner,scoped:KubectlRunner)=>Promise<T>) {
  const store = await loadCluster(connectionId)
  ensure(store && store.ref.revision === revision,'集群未纳管或连接已变化，请重新核对')
  const { connection, target } = await resolveSshTarget(connectionId,revision)
  signal.throwIfAborted()
  const client = await connectSshClient(target)
  try {
    const {name,env} = connection
    const {run,scoped} = await connectRef({connectionId,revision,name,env},sshDeploymentExecutor(client),signal,store.ref)
    return await work(sshGraphTarget(store,name),store,run,scoped)
  } finally { client.end() }
}

async function sources() {
  const errors:string[] = []
  const local = readTargets(process.env).filter((v): v is LocalTarget => v.type === 'k8s')
  const targets: K8sClusterTarget[] = local.map(t => ({
    id:t.id, name:t.id.split('/')[1], env:t.env, namespace:t.scope, readOnly:!t.writable, source:'infra'
  }))
  const imported = await loadImports().catch(() => { errors.push('加密集群列表读取失败'); return [] })
  targets.push(...imported.map(c => c.target))
  const hosts = await readConnections().catch(() => { errors.push('SSH 目标读取失败'); return [] })
  for (const host of hosts.filter(c => c.type === 'ssh')) {
    try {
      const store = await loadCluster(host.id)
      if (store) targets.push(sshGraphTarget(store,host.name))
    } catch { errors.push('SSH 集群加密引用读取失败') }
  }
  const key = digest([targets,hosts.map(h => [h.id,h.updatedAt]),errors])
  return { targets, local, imported, hosts, errors, key }
}
export async function projectClusters() {
  const {targets}=await sources()
  return targets.filter(t=>!t.readOnly)
}

let cache: { key:string; value:K8sGraphSnapshot } | undefined
let version = 0
let active: Promise<K8sGraphSnapshot> | undefined
let activeVersion = 0
export function clearGraphCache() { cache = undefined; version++ }
export async function graphSnapshot(force = false):Promise<K8sGraphSnapshot> {
  if (active) {
    if (activeVersion === version) return active
    await active.catch(() => undefined)
    return graphSnapshot(force)
  }
  const current = version
  activeVersion = current
  active = (async () => {
    const {targets,local,imported,hosts,errors,key} = await sources()
    if (!force && cache?.key === key && Date.now() - cache.value.syncedAt < 12000) return cache.value
    if (targets.length > 10) errors.push('仅展示前 10 个目标')
    const deadline = Date.now() + 60000
    const value = await graphBatch(targets.slice(0,10),async t => {
      ensure(Date.now() < deadline && current === version,'刷新已超时或目标已更改')
      const read = (run:KubectlRunner) => collectGraph(t,run)
      if (t.source === 'ssh') {
        const host = hosts.find(h => h.id === t.connectionId)!
        return withSshGraph(host.id,host.updatedAt,AbortSignal.timeout(30000),(actual,_store,_run,scoped) => {
          ensure(t.id === actual.id,'集群已变化')
          return read(scoped)
        })
      }
      if (t.source === 'infra') return localProbe(local.find(c => c.id === t.id)!,localKubectl,read)
      const item = imported.find(c => c.target.id === t.id)!
      return withConfig(item,run => localProbe(localProfile(item),run,read))
    },errors)
    ensure(current === version,'集群列表已变更，请刷新')
    cache = {key,value}
    return value
  })()
  try { return await active } finally { active = undefined }
}
