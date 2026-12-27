import { createHash } from 'node:crypto'
import { parseDocument } from 'yaml'
import type { KubectlRunner } from '../connectors/kubectl-runner'
import type { KubeRun } from '../models/kube.repository'
import { ensure, imageName } from './infra.model'

export function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}
export function dns(value: unknown): asserts value is string {
  ensure(typeof value === 'string' && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(value), '名称需为合法 DNS 标签')
}
function fields(value: unknown, allowed: string[]): asserts value is Record<string, unknown> {
  ensure(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(k => allowed.includes(k)), '清单包含未支持字段或缺少必要结构')
}

// Canonical subset only. Do not pass arbitrary YAML, credentials or file references to kubectl.
export function parseWorkload(raw: unknown, namespace: string) {
  ensure(typeof raw === 'string' && Buffer.byteLength(raw) <= 32768, '仅支持 32 KiB 内单个 Deployment')
  const doc = parseDocument(raw, { schema: 'core', uniqueKeys: true })
  ensure(!doc.errors.length && !doc.warnings.length, 'YAML 格式错误或包含多个文档')
  const obj: unknown = doc.toJS({ maxAliasCount: 0 })
  fields(obj, ['apiVersion','kind','metadata','spec'])
  ensure(obj.apiVersion === 'apps/v1' && obj.kind === 'Deployment', '仅支持 apps/v1 Deployment')
  fields(obj.metadata, ['name','namespace','labels'])
  const name = obj.metadata.name
  dns(name)
  ensure(obj.metadata.namespace === namespace, '必须明确指定已纳管的命名空间')
  const checkLabel = (label: unknown) => {
    fields(label, ['app'])
    ensure(label.app === name, 'app 标签需与 Deployment 名称一致')
  }
  if (obj.metadata.labels) checkLabel(obj.metadata.labels)
  fields(obj.spec, ['replicas','selector','template'])
  const { replicas, selector, template } = obj.spec
  ensure(typeof replicas === 'number' && Number.isInteger(replicas) && replicas >= 1 && replicas <= 100, '副本数需为 1 至 100')
  fields(selector, ['matchLabels'])
  checkLabel(selector.matchLabels)
  fields(template, ['metadata','spec'])
  fields(template.metadata, ['labels'])
  checkLabel(template.metadata.labels)
  fields(template.spec, ['containers','automountServiceAccountToken'])
  ensure(template.spec.automountServiceAccountToken === undefined || template.spec.automountServiceAccountToken === false,
    '不允许挂载服务账号令牌')
  const list = template.spec.containers
  ensure(Array.isArray(list) && list.length && list.length <= 8, '需要 1 至 8 个容器')
  const seen = new Set<string>()
  const containers = list.map((c: unknown) => {
    fields(c,['name','image','ports'])
    dns(c.name)
    ensure(!seen.has(c.name), '容器名重复')
    seen.add(c.name)
    ensure(typeof c.image === 'string' && imageName.test(c.image) &&
      /(:[a-zA-Z0-9_.-]+|@sha256:[a-f0-9]{64})$/.test(c.image), '镜像必须指定标签或摘要')
    const ports = c.ports ?? []
    ensure(Array.isArray(ports) && ports.length <= 16, '容器端口配置无效')
    return { name: c.name, image: c.image, ...(ports.length && { ports: ports.map((port: unknown) => {
      fields(port, ['containerPort'])
      const n = port.containerPort
      ensure(typeof n === 'number' && Number.isInteger(n) && n > 0 && n <= 65535, '容器端口无效')
      return { containerPort: n }
    }) }) }
  })
  const labels = { app: name }
  return { apiVersion: 'apps/v1', kind: 'Deployment', metadata: { name, namespace, labels },
    spec: { replicas, selector: { matchLabels: labels }, template: { metadata: { labels },
      spec: { automountServiceAccountToken: false, containers } } } }
}

interface Deployment {
  metadata: { name: string; namespace: string; uid: string; generation: number; resourceVersion: string }
  spec: ReturnType<typeof parseWorkload>['spec']
  status?: Record<string, number>
}
function checkResource(d: Deployment, name: string, scope: string) {
  ensure(d.metadata?.name === name && d.metadata.namespace === scope && d.spec?.template, '工作负载响应与目标不符')
}
async function current(run: KubectlRunner, name: string, scope: string) {
  const text = await run(['get','deployment',name,'--ignore-not-found=true','-o','json'])
  if (!text.trim()) return
  const d: Deployment = JSON.parse(text)
  checkResource(d, name, scope)
  ensure(d.metadata.uid && d.metadata.resourceVersion && d.metadata.generation, '缺少 UID 或资源版本')
  return d
}

export async function previewWorkload(run: KubectlRunner, scope: string, raw: unknown, history: KubeRun[], rollbackOf?: string) {
  const manifest = parseWorkload(raw, scope)
  const { name } = manifest.metadata
  const existing = await current(run, name, scope)
  const prior = history.find(row => row.name === name)
  if (rollbackOf) ensure(existing && prior?.id === rollbackOf && prior.previous === JSON.stringify(manifest), '恢复记录已失效')
  if (existing) {
    ensure(prior && prior.uid === existing.metadata.uid && prior.generation === existing.metadata.generation &&
      prior.specHash === digest(existing.spec), '仅允许更新本工具纳管且未漂移的 Deployment')
    ensure(prior.status === 'succeeded' || rollbackOf, '上次发布未通过，请核对或恢复')
    ensure(prior.manifest !== JSON.stringify(manifest), '清单未变化')
  }
  const payload = existing ? { ...manifest, metadata: { ...manifest.metadata,
    uid: existing.metadata.uid, resourceVersion: existing.metadata.resourceVersion } } : manifest
  const command = existing ? ['apply','--server-side','--field-manager=opswharf'] : ['create','--field-manager=opswharf']
  const stdin = JSON.stringify(payload)
  const result: Deployment = JSON.parse(await run([...command,'--dry-run=server','-f','-','-o','json'], 20000, stdin))
  checkResource(result, name, scope)
  const describe = (spec: Deployment['spec']) => spec.replicas + ' 副本 ' +
    spec.template.spec.containers.map(c => c.name + '=' + c.image + (c.ports?.length ? ' 端口 ' + c.ports.map(p => p.containerPort).join(',') : '')).join('、')
  return { name, command, stdin, manifest: JSON.stringify(manifest), expected: digest(result.spec),
    previous: existing ? prior?.manifest : undefined, rollbackOf,
    diff: 'Deployment/' + name + '\n原配置 ' + (existing ? describe(existing.spec) : '不存在') +
      '\n新配置 ' + describe(manifest.spec) + '\n关闭服务账号令牌挂载。' + (existing ? '可单独审批恢复上一份清单。' : '首次创建失败需人工处理，不自动删除。') }
}

export type WorkloadPreview = Awaited<ReturnType<typeof previewWorkload>>
export async function publishWorkload(run: KubectlRunner, preview: WorkloadPreview, row: KubeRun,
  signal: AbortSignal, checkpoint: () => Promise<void>) {
  const { command, stdin, name, expected } = preview
  const { metadata, spec } = JSON.parse(preview.manifest) as Deployment
  const result: Deployment = JSON.parse(await run([...command,'-f','-','-o','json'], 20000, stdin))
  checkResource(result, name, metadata.namespace)
  ensure(result.metadata.uid && result.metadata.generation && digest(result.spec) === expected, '实际发布与预检结果不一致')
  Object.assign(row, { uid: result.metadata.uid, generation: result.metadata.generation, specHash: expected })
  await checkpoint()
  await run(['rollout','status','deployment/' + name,'--timeout=90s'], 100000)
  for (let i = 0; i < 2; i++) {
    signal.throwIfAborted()
    const latest = await current(run, name, metadata.namespace)
    const status = latest?.status
    ensure(latest && latest.metadata.uid === row.uid && latest.metadata.generation === row.generation &&
      digest(latest.spec) === expected && status && status.observedGeneration === row.generation &&
      ['replicas','readyReplicas','updatedReplicas','availableReplicas'].every(k => status[k] === spec.replicas),
    '副本数、代次或实际清单未通过复核')
    const pods = JSON.parse(await run(['get','pods','-l','app=' + name,'-o','json'])).items
    ensure(Array.isArray(pods) && pods.length === spec.replicas, 'Pod 数量未通过核验')
    for (const pod of pods) {
      ensure(pod.metadata?.namespace === metadata.namespace && pod.metadata.labels?.app === name &&
        !pod.metadata.deletionTimestamp && pod.status?.phase === 'Running' &&
        pod.status.conditions?.some((c: {type: string; status: string}) => c.type === 'Ready' && c.status === 'True') &&
        spec.template.spec.containers.every(container => pod.status.containerStatuses?.some(
          (s: {name: string; ready: boolean}) => s.name === container.name && s.ready === true)), 'Pod 未就绪')
    }
    if (i === 0) await new Promise(resolve => setTimeout(resolve, 2000))
  }
  signal.throwIfAborted()
}
