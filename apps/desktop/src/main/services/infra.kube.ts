import { KubectlError, localKubectl, type KubectlRunner } from '../connectors/kubectl-runner'
import type { InfraAction, InfraChange, InfraRead, InfraRow, InfraSnapshot } from '../../shared/infra'
import { maskSensitive } from '../ai/mask'
import { ensure, imageName, InfraError, type InfraTarget } from './infra.model'

type Cluster = Extract<InfraTarget, { type: 'k8s' }>
type Runner = KubectlRunner
type Container = {
  name: string
  image: string
  resources?: { limits?: Record<string, string>; requests?: Record<string, string> }
}
type State = { terminated?: { reason?: string; exitCode?: number }; waiting?: { reason?: string } }
interface Resource {
  metadata: {
    name: string; namespace: string; uid: string; creationTimestamp?: string
    generation?: number; resourceVersion?: string
  }
  spec?: {
    replicas?: number
    nodeName?: string
    containers?: Container[]
    template?: { spec?: { containers?: Container[] } }
    type?: string
    ports?: { port: number }[]
    rules?: { host?: string }[]
    storageClassName?: string
  }
  status?: {
    phase?: string; readyReplicas?: number; availableReplicas?: number; desiredNumberScheduled?: number
    observedGeneration?: number; updatedReplicas?: number; replicas?: number; numberReady?: number
    succeeded?: number; failed?: number; capacity?: { storage?: string }
    conditions?: { type: string; status: string; reason?: string; message?: string }[]
    containerStatuses?: { name: string; ready: boolean; restartCount: number; state: State; lastState?: State }[]
  }
  type?: string
  reason?: string
  message?: string
  lastTimestamp?: string
  involvedObject?: { kind?: string; name?: string }
}

export function cleanEvidence(value: string): string {
  const masked = maskSensitive(value)
    .replace(/^.*(?:kubeconfig|client-key|client-certificate|certificate-authority|[a-zA-Z0-9+/_-]{100,}).*$/gim, '[已隐藏凭据行]')
    .replace(/-----BEGIN [^\n]*PRIVATE KEY-----[\s\S]*/gi, '[已隐藏私钥]')
    .replace(/^.*(?:authorization|cookie|password|passwd|secret|token|api.?key|access.?key|private.?key|x-amz-signature|credential|bearer\s|\bpwd\b).*$/gim, '[已隐藏敏感行]')
    .replace(/[\x00-\x09\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/gu, '')
  return masked.slice(0, 32768)
}

const run: Runner = async (args, timeout) => {
  try { return await localKubectl(args, timeout) }
  catch (error) { throw new InfraError(error instanceof KubectlError ? error.message : 'kubectl 执行失败') }
}

async function command(target: Cluster, execute: Runner) {
  const context = '--context=' + target.context
  const view = await execute(['config', 'view', '--minify', context, '-o', 'jsonpath={.clusters[0].cluster.server}'])
  ensure(view.replace(/\/$/, '') === target.endpoint, 'context 对应地址已变化，拒绝访问')
  const args = [context, '--namespace=' + target.scope, '--server=' + target.endpoint, '--request-timeout=12s']
  return (extra: string[]) => execute([...args, ...extra])
}

function showPod(item: Resource, base: InfraRow): InfraRow {
  const { phase, conditions = [], containerStatuses: statuses = [] } = item.status ?? {}
  const containers = item.spec?.containers ?? []
  const unavailable = conditions.filter((condition) => condition.status === 'False' && condition.reason)
    .map((condition) => [condition.reason, condition.message?.slice(0, 350)].filter(Boolean).join(' '))
  const gpu = containers.flatMap(({ name, resources }) => {
    const count = resources?.requests?.['nvidia.com/gpu'] ?? resources?.limits?.['nvidia.com/gpu']
    return count ? [name + ' 申请 GPU × ' + count] : []
  })
  const restarts = statuses.map((s) => [s.name, '重启 ' + s.restartCount, s.state.waiting?.reason,
    s.state.terminated?.reason, s.lastState?.terminated?.reason && '上次 ' + s.lastState.terminated.reason]
    .filter(Boolean).join(' '))
  const reason = [...restarts, ...unavailable].join(' · ')
  const hints = /insufficient nvidia.com\/gpu/i.test(reason) ? '调度报告 GPU 资源不足'
    : /oomkilled/i.test(reason) ? '容器 OOM，尚不能判定为显存不足'
    : /nodenotready/i.test(reason) ? '需补充节点与网络证据' : ''
  const ready = statuses.filter((s) => s.ready).length
  return { ...base, state: (phase || '未知') + ' · ' + ready + '/' + containers.length,
    warning: phase !== 'Succeeded' && (phase !== 'Running' || !containers.length || ready < containers.length || !!hints),
    detail: cleanEvidence([item.spec?.nodeName, ...gpu, reason, hints].filter(Boolean).join(' · ')).slice(0, 1600) }
}

function row(item: Resource, kind: InfraRead['kind'], namespace: string): InfraRow {
  ensure(item.metadata?.namespace === namespace, '返回结果包含未授权命名空间')
  const { spec, status } = item
  const base = { name: item.metadata.name, time: item.metadata.creationTimestamp, uid: item.metadata.uid, state: '未知', detail: '' }
  switch (kind) {
    case 'pods': return showPod(item, base)
    case 'events': return { ...base, state: item.reason || '事件', time: item.lastTimestamp || base.time,
      warning: item.type === 'Warning', name: [item.involvedObject?.kind, item.involvedObject?.name].filter(Boolean).join('/'),
      detail: cleanEvidence(item.message ?? '').slice(0, 1024) }
    case 'services': return { ...base, state: spec?.type ?? '未知', detail: '端口 ' + (spec?.ports?.map((p) => p.port).join(', ') || '未提供') }
    case 'ingresses': return { ...base, state: '入口', detail: spec?.rules?.map((r) => r.host ?? '*').join(', ') || '未提供' }
    case 'persistentvolumeclaims': return { ...base, state: status?.phase || '未知', warning: status?.phase !== 'Bound',
      detail: [spec?.storageClassName, status?.capacity?.storage].filter(Boolean).join(' · ') }
    case 'jobs': return { ...base, state: '成功 ' + (status?.succeeded ?? 0) + ' · 失败 ' + (status?.failed ?? 0),
      warning: !!status?.failed, detail: status?.conditions?.map((c) => c.type).join(', ') ?? '' }
    default: {
      const replicas = kind === 'daemonsets' ? status?.desiredNumberScheduled : spec?.replicas
      const ready = (kind === 'daemonsets' ? status?.numberReady : status?.readyReplicas) ?? 0
      const containers = (spec?.template?.spec?.containers ?? []).map(({ name, image }) => ({
        name, image: imageName.test(image) ? image : '[未展示的镜像引用]'
      }))
      return { ...base, state: ready + '/' + (replicas ?? '?') + ' 就绪', warning: replicas !== ready,
        containers, replicas, detail: containers.map((c) => c.name + ' → ' + c.image).join(' · ') }
    }
  }
}

export async function readCluster(target: Cluster, input: InfraRead, execute: Runner = run): Promise<InfraSnapshot> {
  const kubectl = await command(target, execute)
  if (input.kind === 'logs') {
    const output = await kubectl(['logs', 'pod/' + input.filter, '--all-containers=true', '--tail=200',
      '--limit-bytes=32768', '--timestamps', '--prefix', '--previous=' + !!input.previous])
    const detail = cleanEvidence(output)
    const gpu = /CUDA out of memory|CUDA_ERROR_OUT_OF_MEMORY|CUDNN_STATUS_ALLOC_FAILED/i.test(detail)
    return { rows: [{ name: input.filter!, detail: detail || '未返回日志', warning: gpu,
      state: gpu ? '显存分配失败线索，需核实显存与任务' : '日志采样' }],
      note: '每容器末尾最多 200 行，合并展示前 32 KiB 字符。敏感行已按规则过滤。', at: new Date().toISOString() }
  }
  const result = JSON.parse(await kubectl(['get', input.kind, '-o', 'json', '--chunk-size=100'])) as { items: Resource[] }
  ensure(Array.isArray(result.items), '集群响应缺少资源列表')
  const rows = result.items.map((item) => row(item, input.kind, target.scope))
    .filter((r) => !input.filter || r.name.includes(input.filter))
    .sort((a, b) => Number(!!b.warning) - Number(!!a.warning) || (b.time ?? '').localeCompare(a.time ?? ''))
  return { rows: rows.slice(0, 300), note: '匹配 ' + rows.length + ' 项，异常优先' + (rows.length > 300 ? '，仅显示前 300 项' : ''),
    at: new Date().toISOString() }
}

export function deploymentPlan(resource: Resource, input: InfraAction, revert?: InfraChange) {
  const { uid, resourceVersion } = resource.metadata
  ensure(uid && resourceVersion && resource.metadata.name === input.name, '部署缺少资源版本')
  ensure(input.action === 'image' || input.action === 'scale' || input.action === 'revert', '集群操作无效')
  ensure(uid === (input.action === 'revert' ? revert?.uid : input.uid), '资源已重建或历史失效，请重新检查')
  const container = input.action === 'image' ? input.container : input.action === 'revert' ? revert?.container : undefined
  const containers = resource.spec?.template?.spec?.containers ?? []
  const index = containers.findIndex((c) => c.name === container)
  const before = container ? containers[index]?.image : resource.spec?.replicas
  const raw = input.action === 'scale' ? input.replicas : input.action === 'image' ? input.image : revert?.before
  const after = container ? String(raw) : Number(raw)
  ensure(container ? index >= 0 && typeof before === 'string' && imageName.test(before) && raw && imageName.test(String(after))
    : Number.isInteger(before) && Number.isInteger(after) && Number(after) >= 1 && Number(after) <= 100, '无法安全应用此项变更')
  ensure(!revert || revert.after === String(before), '当前值与历史变更不符，请重新检查')
  ensure(before !== after, '新值与当前值相同')
  const path = container ? '/spec/template/spec/containers/' + index + '/image' : '/spec/replicas'
  const patch = [
    { op: 'test', path: '/metadata/uid', value: uid },
    { op: 'test', path: '/metadata/resourceVersion', value: resourceVersion },
    { op: 'test', path, value: before }, { op: 'replace', path, value: after }
  ]
  return { patch, change: { uid, container, before: String(before), after: String(after) },
    diff: 'Deployment/' + input.name + ' · ' + (container || '副本数') + '\n' + path + '\n- ' + before + '\n+ ' + after }
}

export function rolloutState(resource: Resource, change: InfraChange, generation: number) {
  const { metadata, status, spec } = resource
  ensure(metadata.uid === change.uid && metadata.generation === generation, '部署已被其他操作修改，请人工核对')
  const value = change.container ? spec?.template?.spec?.containers?.find((c) => c.name === change.container)?.image : spec?.replicas
  ensure(String(value) === change.after, '实际部署与审批值不一致，请人工核对')
  ensure(!status?.conditions?.some((c) => c.reason === 'ProgressDeadlineExceeded'), '部署超过发布期限，未通过验证')
  const expected = spec?.replicas
  return !!expected && status?.observedGeneration === generation && status.replicas === expected &&
    status.updatedReplicas === expected && status.readyReplicas === expected && status.availableReplicas === expected
}

export async function verifyDeploymentImage(target:Cluster,input:InfraAction,generation:number,execute:Runner) {
  ensure(input.action==='image','请指定镜像变更')
  const kubectl=await command(target,execute)
  const result=JSON.parse(await kubectl(['get','deployment',input.name,'-o','json'])) as Resource
  ensure(result.metadata.namespace===target.scope && result.metadata.name===input.name,'返回资源范围不匹配')
  return rolloutState(result,{uid:input.uid,container:input.container,before:'',after:input.image},generation)
}

export async function prepareDeployment(target: Cluster, input: InfraAction, revert?: InfraChange, execute: Runner = run) {
  const kubectl = await command(target, execute)
  async function get() {
    const resource = JSON.parse(await kubectl(['get', 'deployment', input.name, '-o', 'json'])) as Resource
    ensure(resource.metadata.namespace === target.scope, '返回命名空间不匹配')
    return resource
  }
  const initial = await get()
  const plan = deploymentPlan(initial, input, revert)
  let appliedGeneration:number|undefined
  return {
    ...plan,
    initialGeneration:initial.metadata.generation,
    get generation() { return appliedGeneration },
    async verify() {
      ensure(appliedGeneration,'缺少发布代次')
      return rolloutState(await get(),plan.change,appliedGeneration)
    },
    async apply(onSubmitted?:(generation:number)=>Promise<void>) {
      const result = JSON.parse(await kubectl(['patch', 'deployment', input.name, '--type=json', '-p', JSON.stringify(plan.patch), '-o', 'json'])) as Resource
      const generation = result.metadata.generation
      ensure(generation && result.metadata.namespace === target.scope, '发布状态未知，请核对')
      appliedGeneration=generation
      await onSubmitted?.(generation)
      const deadline = Date.now() + 90_000
      do {
        if (rolloutState(await get(), plan.change, generation)) return '第 ' + generation + ' 代全部副本已更新、就绪且可用，未验证业务入口'
        await new Promise((resolve) => setTimeout(resolve, 2000))
      } while (Date.now() < deadline)
      throw new InfraError('90 秒内未验证全部副本就绪，请人工核对')
    }
  }
}
