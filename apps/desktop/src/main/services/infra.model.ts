import { createHash } from 'node:crypto'
import { infraKinds, type InfraAction, type InfraProfile, type InfraRead } from '../../shared/infra'

export class InfraError extends Error {}
export class InfraCancelled extends InfraError {}
export function ensure(condition: unknown, reason: string): asserts condition {
  if (!condition) throw new InfraError(reason)
}

export type InfraTarget =
  | (InfraProfile & { type: 'k8s'; context: string })
  | (InfraProfile & { type: 's3'; accessKey: string; secretKey: string; region: string })

export function publicTarget({ id, env, type, endpoint, scope, writable, context }: InfraTarget): InfraProfile {
  return { id, env, type, endpoint, scope, writable, context }
}

export function profileLabel(profile: InfraProfile) {
  return [profile.id, profile.env, profile.context, profile.endpoint, profile.scope].filter(Boolean).join(' · ')
}

const dns = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const contextName = /^[a-zA-Z0-9][a-zA-Z0-9.:_@/-]{0,199}$/
export const imageName = /^[a-zA-Z0-9][a-zA-Z0-9.:_/-]{0,230}(?:@sha256:[a-f0-9]{64})?$/

// 不接受从渲染层传入的服务器地址、凭据或授权范围。
export function readTargets(vars: NodeJS.ProcessEnv): InfraTarget[] {
  const result: InfraTarget[] = []
  for (const key of Object.keys(vars)) {
    const match = /^OPSWHARF_(K8S|S3)_([A-Z0-9_]{1,36})_ENDPOINT$/.exec(key)
    if (!match) continue
    const prefix = key.slice(0, -8)
    const get = (name: string) => vars[prefix + name] ?? ''
    const env = get('ENV')
    const type = match[1] === 'K8S' ? 'k8s' : 's3'
    let endpoint: URL
    try {
      endpoint = new URL(get('ENDPOINT'))
    } catch { continue }
    if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash || endpoint.pathname !== '/') continue
    if (endpoint.protocol !== 'https:' &&
       !(endpoint.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname))) continue
    if (env !== 'prod' && env !== 'test' && env !== 'local') continue
    const scope = get(type === 'k8s' ? 'NAMESPACE' : 'BUCKET')
    const context = get('CONTEXT')
    const writable = get('WRITABLE') === 'true'
    const keyHash = createHash('sha256').update(JSON.stringify([endpoint.origin, scope, env, context])).digest('hex').slice(0, 12)
    const id = type + '/' + match[2] + '/' + keyHash
    if (type === 'k8s') {
      if (!dns.test(scope) || !contextName.test(context)) continue
      result.push({ id, type, env, scope, endpoint: endpoint.origin, writable, context })
    } else {
      const region = get('REGION') || 'us-east-1'
      const accessKey = get('ACCESS_KEY')
      const secretKey = get('SECRET_KEY')
      if (!accessKey || !secretKey || !/^[a-z0-9-]{1,50}$/.test(region)) continue
      if (scope.length < 3 || scope.length > 63 || !scope.split('.').every((part) => dns.test(part))) continue
      result.push({ id, type, env, scope, endpoint: endpoint.origin, writable, region, accessKey, secretKey })
    }
  }
  return result
}

export function safeText(value: unknown, max = 1024): value is string {
  return typeof value === 'string' && Buffer.byteLength(value) <= max &&
    !/[\x00-\x1f\x7f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(value)
}

export function validObject(value: unknown): value is string {
  return safeText(value) && !value.startsWith('/') && !value.includes('\\') &&
    !value.split('/').some((part) => part === '.' || part === '..')
}

export function validateTarget(targets: InfraTarget[], input: InfraRead | InfraAction): InfraTarget {
  ensure(input && typeof input === 'object', '缺少操作参数')
  const target = targets.find((item) => item.id === input.profileId)
  ensure(target, '目标未配置或范围已变更，请刷新')
  const kube = target.type === 'k8s'
  const resource = (name: unknown) => safeText(name, 253) && name.split('.').every((part) => dns.test(part))
  if ('kind' in input) {
    ensure(!('action' in input) && Object.hasOwn(infraKinds, input.kind) && typeof input.kind === 'string', '不支持的资源')
    ensure(kube !== ['objects', 'versions', 'metadata', 'governance'].includes(input.kind), '资源与连接类型不匹配')
    if (input.previous !== undefined) ensure(typeof input.previous === 'boolean', '日志参数无效')
    if (input.kind === 'logs') ensure(resource(input.filter), 'Pod 名无效')
    else ensure(input.filter === undefined || validObject(input.filter), '筛选条件无效')
    if (input.kind === 'metadata') ensure(input.filter, '需要指定对象')
    if (input.cursor !== undefined) ensure(safeText(input.cursor, 4096), '分页标识无效')
  } else {
    ensure('action' in input, '缺少操作类型')
    ensure(target.writable || input.action === 'download', '只读目标不可修改')
    if (kube) {
      ensure(resource(input.name), 'Deployment 名无效')
      ensure(['scale', 'image', 'revert'].includes(input.action), '不支持的集群操作')
      if (input.action === 'revert') ensure(safeText(input.jobId, 64) && input.jobId, '缺少历史记录')
      if (input.action === 'scale' || input.action === 'image') ensure(safeText(input.uid, 128) && input.uid, '资源 UID 缺失')
      if (input.action === 'scale') {
        ensure(Number.isInteger(input.replicas) && input.replicas >= 1 && input.replicas <= 100, '副本数范围为 1 至 100')
      }
      if (input.action === 'image') {
        ensure(safeText(input.container) && dns.test(input.container) && safeText(input.image) &&
          imageName.test(input.image) && /(:[a-zA-Z0-9_.-]+|@sha256:[0-9a-f]{64})$/.test(input.image), '容器名或镜像版本无效')
      }
    } else {
      ensure(['download', 'upload', 'deleteVersion'].includes(input.action), '不支持的对象操作')
      ensure(validObject(input.name) && (input.name || input.action === 'upload'), '对象名无效')
      if (input.action === 'download' || input.action === 'deleteVersion') {
        ensure(safeText(input.etag, 128) && input.etag && input.etag !== '*', '缺少 ETag，请刷新')
      }
      if (input.action === 'deleteVersion') ensure(input.version && input.version !== 'null', '只允许删除明确的非空版本')
    }
  }
  if ('version' in input && input.version !== undefined) ensure(safeText(input.version) && input.version, '版本无效')
  return target
}

export interface InfraControl {
  confirm: (detail: string) => Promise<void>
  progress: (percent: number, detail: string) => void
}
