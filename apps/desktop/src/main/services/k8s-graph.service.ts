import type { K8sClusterTarget, K8sGraphCluster, K8sGraphNode, K8sGraphSnapshot, GraphEvent } from '../../shared/contracts/k8s-graph'
import type { KubectlRunner } from '../connectors/kubectl-runner'
import { KubectlError } from '../connectors/kubectl-runner'
import { ensure, imageName, InfraError } from './infra.model'

interface Resource {
  metadata: { name: string; uid: string; namespace?: string; creationTimestamp?: string; labels?: Record<string,string>; ownerReferences?: {name:string}[] }
  spec?: { nodeName?: string; replicas?: number; template?: {spec?: {containers?: {name:string; image:string}[]}} }
  status?: {
    conditions?: { type: string; status: string; lastHeartbeatTime?: string; lastTransitionTime?: string }[]
    addresses?: {type:string; address:string}[]
    nodeInfo?: {kubeletVersion:string; osImage:string}
    capacity?: Record<string,string>
    phase?: string; readyReplicas?: number
  }
  type?: string
  reason?: string
  lastTimestamp?: string
  eventTime?: string
  involvedObject?: { kind: string; name: string }
}
const label = (v: unknown, fallback = '—') => typeof v === 'string' && /^[\w.:/@-]{1,253}$/.test(v) ? v : fallback
const time = (v?: string) => v && Number.isFinite(Date.parse(v)) ? new Date(v).toISOString() : '—'
const environment = { prod: '生产', test: '测试', local: '本地' }
function list(text: string, namespace?: string): Resource[] {
  const data = JSON.parse(text)
  ensure(Array.isArray(data?.items) && data.items.every((r: Resource) =>
    r?.metadata?.namespace === namespace && label(r?.metadata?.name, '') &&
    (!r.status?.conditions || Array.isArray(r.status.conditions))), '资源范围或格式异常')
  return data.items
}
export function graphFailure(error: unknown) {
  if (error instanceof KubectlError) return error.message
  if (error instanceof InfraError) return error.message.slice(0,150)
  return '无法连接或解析响应，请检查授权、配置与网络'
}
function base(target: K8sClusterTarget): K8sGraphCluster {
  return { ...target, status:'offline', envLabel:environment[target.env], version:'—', region:target.region || '—',
    healthy:false, observedAt:Date.now(), issues:[], servers:[], cpu:null, mem:null, metricsAvailable:false,
    nodesTotal:0, nodesReady:0, podsReady:null, podsTotal:null, controlPlane:0, workers:0,
    deployments:[], services:[], events:[], radius:115 }
}
export function unavailable(target: K8sClusterTarget, error: unknown) {
  const cluster = base(target)
  cluster.issues.push(graphFailure(error))
  return cluster
}

function metrics(raw: string) {
  const values = new Map<string,{cpu:number; mem:number}>()
  for (const line of raw.trim().split('\n')) {
    const [node,,cpu,,mem] = line.trim().split(/\s+/)
    if (/^\d{1,4}%$/.test(cpu) && /^\d{1,4}%$/.test(mem)) values.set(node, { cpu:parseInt(cpu), mem:parseInt(mem) })
  }
  return values
}

export async function collectGraph(target: K8sClusterTarget, run: KubectlRunner): Promise<K8sGraphCluster> {
  const cluster = base(target)
  const get = (kind:string) => [...['get',kind,'-o','json'], ...(kind === 'nodes' ? [] : ['--chunk-size=100'])]
  const nodes = list(await run(get('nodes'),10000))
  async function optional<T>(name:string,args:string[],parse:(text:string)=>T) {
    try { return parse(await run(args,10000)) }
    catch { cluster.issues.push(name + '不可用'); return null }
  }
  const scoped = (text:string) => list(text,target.namespace)
  const [version,pods,deployments,events,usage,services] = await Promise.all([
    // Resolve each optional permission independently.
    optional('版本',['version','-o','json'],text => label(JSON.parse(text).serverVersion.gitVersion)),
    optional('Pod',get('pods'),scoped), optional('Deployment',get('deployments'),scoped),
    optional('事件',get('events'),scoped), optional('指标',['top','nodes','--no-headers'],metrics),
    optional('Service',get('services'),scoped)
  ])
  cluster.version = version ?? '—'
  const byNode = new Map<string,Resource[]>()
  const podNode = new Map<string,string>()
  const isReady = (pod: Resource) => pod.status?.phase === 'Running' &&
    !!pod.status.conditions?.some(c => c.type === 'Ready' && c.status === 'True')
  if (pods) {
    cluster.podsReady = pods.filter(isReady).length
    cluster.podsTotal = pods.length
    for (const pod of pods) {
      const name = pod.spec?.nodeName
      if (!name) continue
      const set = byNode.get(name) ?? []
      set.push(pod)
      byNode.set(name,set)
      podNode.set(pod.metadata.name,name)
    }
  }
  const regions = new Set<string>()
  const ids = new Map<string,string>()
  const servers = nodes.map((n): K8sGraphNode => {
    const { name, labels = {} } = n.metadata
    const id = target.id + '/' + label(n.metadata.uid,name)
    ids.set(name,id)
    const cp = ['control-plane','master'].some(role => Object.hasOwn(labels,'node-role.kubernetes.io/' + role))
    const status = n.status
    const condition = status?.conditions?.find(c => c.type === 'Ready')
    const ready = condition?.status === 'True' ? 'Ready' : condition?.status === 'False' ? 'NotReady' : 'Unknown'
    const conditions = (status?.conditions ?? []).filter(c => c.status === 'True' &&
      ['MemoryPressure','DiskPressure','PIDPressure','NetworkUnavailable'].includes(c.type)).map(c => c.type)
    const entry = usage?.get(name)
    const load = entry ? Math.max(entry.cpu,entry.mem) : null
    const pressure = conditions.length || (load !== null && load >= 85)
    const stamp = time(condition?.lastHeartbeatTime ?? condition?.lastTransitionTime)
    const region = label(labels['topology.kubernetes.io/region'],'')
    if (region) regions.add(region)
    const capacity = Number(status?.capacity?.pods)
    const samples = byNode.get(name) ?? []
    const alert = ready !== 'Ready' ? 'Ready 条件为 ' + ready : conditions.length ? conditions.join('、')
      : pressure ? 'CPU 或内存达到 ' + load + '%' : ''
    return { id, clusterId:target.id, name, label:name, kind:cp ? 'cp' : 'worker',
      roleKnown:cp || Object.hasOwn(labels,'node-role.kubernetes.io/worker'),
      ready, conditions, load, cpu:entry?.cpu ?? null, mem:entry?.mem ?? null,
      status: ready !== 'Ready' ? 'bad' : pressure ? 'warn' : 'ready',
      ip:label(status?.addresses?.find(a => a.type === 'InternalIP')?.address),
      zone:label(labels['topology.kubernetes.io/zone']), kubelet:label(status?.nodeInfo?.kubeletVersion),
      os:typeof status?.nodeInfo?.osImage === 'string' ? status.nodeInfo.osImage.replace(/[^\w .()/-]/g,'').slice(0,80) : '—',
      heartbeat:stamp === '—' ? stamp : new Date(stamp).toLocaleString(),
      capacityCpu:label(status?.capacity?.cpu), capacityMem:label(status?.capacity?.memory),
      podCount:pods ? samples.length : null, podCapacity:Number.isInteger(capacity) && capacity > 0 ? capacity : null,
      pods:samples.slice(0,12).map(p => ({name:p.metadata.name, ready:isReady(p), state:label(p.status?.phase),
        owner:label(p.metadata.ownerReferences?.[0]?.name)})),
      alert:alert ? {level:ready !== 'Ready' ? 'Critical' : 'Warning', message:alert,
        meta:ready !== 'Ready' || conditions.length ? 'Node Conditions · ' + stamp : 'kubectl top nodes'} : undefined }
  })
  cluster.nodesTotal = servers.length
  cluster.nodesReady = servers.filter(s => s.ready === 'Ready').length
  cluster.controlPlane = servers.filter(s => s.kind === 'cp').length
  cluster.workers = servers.length - cluster.controlPlane
  cluster.region = target.region || [...regions].slice(0,4).join(' / ') || '—'
  cluster.services = (services ?? []).slice(0,60).map(s => s.metadata.name)
  if ((services?.length ?? 0) > 60) cluster.issues.push('仅展示前 60 个 Service')
  cluster.metricsAvailable = !!servers.length && servers.every(s => s.load !== null)
  if (cluster.metricsAvailable) {
    for (const k of ['cpu','mem'] as const) cluster[k] = Math.round(servers.reduce((n,s) => n + s[k]!,0) / servers.length)
  } else if (usage && servers.length) cluster.issues.push('部分节点指标不可用')
  cluster.events = (events ?? []).filter(e => e.type === 'Warning').map((e): GraphEvent => {
    const obj = e.involvedObject
    const name = label(obj?.name)
    const which = obj?.kind === 'Node' ? name : obj?.kind === 'Pod' ? podNode.get(name) : undefined
    return { name:label(obj?.kind) + '/' + name, reason:label(e.reason), nodeId:which ? ids.get(which) : undefined,
      time:time(e.lastTimestamp ?? e.eventTime ?? e.metadata.creationTimestamp) }
  }).sort((a,b) => b.time.localeCompare(a.time)).slice(0,40)
  cluster.deployments = (deployments ?? []).slice(0,60).map(d => ({
    name:d.metadata.name, uid:label(d.metadata.uid,''), replicas:d.spec?.replicas,
    state:String(d.status?.readyReplicas ?? 0) + '/' + (d.spec?.replicas ?? '?'), detail:'',
    warning:d.status?.readyReplicas !== d.spec?.replicas,
    containers:d.spec?.template?.spec?.containers?.slice(0,8).map(c => ({name:label(c.name),image:imageName.test(c.image) ? c.image : '—'}))
  }))
  if (servers.length > 300) cluster.issues.push('仅展示前 300 个节点，异常优先')
  if ((deployments?.length ?? 0) > 60) cluster.issues.push('仅展示前 60 个 Deployment')
  if ((events?.filter(e => e.type === 'Warning').length ?? 0) > 40) cluster.issues.push('仅展示最近 40 条 Warning')
  if (!servers.length) cluster.issues.push('未获取到节点')
  cluster.servers = servers.sort((a,b) => Number(a.status === 'ready') - Number(b.status === 'ready')).slice(0,300)
  cluster.observedAt = Date.now()
  cluster.healthy = !cluster.issues.length && servers.every(s => s.status === 'ready') &&
    !cluster.deployments.some(d => d.warning) && !cluster.events.length && cluster.podsReady === cluster.podsTotal
  cluster.status = cluster.healthy ? 'online' : 'degraded'
  return cluster
}

export async function graphBatch(targets: K8sClusterTarget[], read: (target: K8sClusterTarget) => Promise<K8sGraphCluster>,
  errors: string[] = []): Promise<K8sGraphSnapshot> {
  const clusters: K8sGraphCluster[] = []
  let next = 0
  await Promise.all(Array.from({length:Math.min(3, targets.length)}, async () => {
    while (next < targets.length) {
      const index = next++
      const target = targets[index]
      try { clusters[index] = await read(target) }
      catch (error) { clusters[index] = unavailable(target,error) }
    }
  }))
  return { clusters, syncedAt:Date.now(), errors, partial:!!errors.length || clusters.some(c => c.issues.length > 0) }
}
