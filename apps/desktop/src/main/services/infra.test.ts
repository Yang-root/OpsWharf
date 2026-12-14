import { describe, expect, it, vi } from 'vitest'
import type { InfraAction, InfraJob, InfraRead } from '../../shared/infra'
import { cleanEvidence, prepareDeployment, readCluster, rolloutState } from './infra.kube'
import { publicTarget, readTargets, validateTarget } from './infra.model'
import { createInfraService, restoreJobs } from './infra.service'

const vars = {
  OPSWHARF_K8S_DEMO_ENDPOINT: 'https://synthetic.invalid:6443',
  OPSWHARF_K8S_DEMO_CONTEXT: 'test-context',
  OPSWHARF_K8S_DEMO_NAMESPACE: 'demo',
  OPSWHARF_K8S_DEMO_ENV: 'test',
  OPSWHARF_K8S_DEMO_WRITABLE: 'true',
  OPSWHARF_S3_LOCAL_ENDPOINT: 'http://127.0.0.1:9999',
  OPSWHARF_S3_LOCAL_BUCKET: 'release',
  OPSWHARF_S3_LOCAL_ENV: 'local',
  OPSWHARF_S3_LOCAL_ACCESS_KEY: 'EXAMPLE_ID',
  OPSWHARF_S3_LOCAL_SECRET_KEY: 'EXAMPLE_SECRET'
}
const targets = readTargets(vars)
const cluster = targets.find((t) => t.type === 'k8s')!
const bucket = targets.find((t) => t.type === 's3')!
const profileId = cluster.id
const scale: InfraAction = { profileId, name: 'example', uid: '123', action: 'scale', replicas: 3 }
const metadata = { name: 'example', uid: '123', namespace: 'demo', generation: 3, resourceVersion: '112' }
const resource = { metadata, spec: { replicas: 2, template: { spec: {
  containers: [{ name: 'nginx', image: 'nginx:1.27' }]
} } } }
const changed = { ...resource, metadata: { ...metadata, generation: 4 },
  spec: { ...resource.spec, replicas: 3 }, status: {
    observedGeneration: 4, replicas: 3, updatedReplicas: 3, readyReplicas: 3, availableReplicas: 3
  } }
const change = { uid: '123', before: '2', after: '3' }
const runner = (results: unknown[]) => vi.fn(async (_args: string[]) => {
  const value = results.shift()
  if (!value) throw new Error('调用次数过多')
  return typeof value === 'string' ? value : JSON.stringify(value)
})

describe('060 目标范围与任务边界', () => {
  it('只返回脱敏摘要，拒绝不安全配置与目标漂移', () => {
    expect(targets).toHaveLength(2)
    expect(JSON.stringify(targets.map(publicTarget))).not.toContain('EXAMPLE')
    expect(readTargets({ ...vars, OPSWHARF_S3_LOCAL_ENDPOINT: 'http://synthetic.invalid' })).toHaveLength(1)
    expect(readTargets({ ...vars, OPSWHARF_K8S_DEMO_ENDPOINT: 'https://name:secret@example.com/' })).toHaveLength(1)
    const changed = readTargets({ ...vars, OPSWHARF_K8S_DEMO_NAMESPACE: 'other' })
    expect(() => validateTarget(changed, scale)).toThrow('目标未配置')
    expect(() => validateTarget(readTargets({ ...vars, OPSWHARF_K8S_DEMO_WRITABLE: 'false' }), scale)).toThrow('只读')
  })

  it('拒绝未注册资源、越界副本数、错配动作及伪造路径', () => {
    const invalid = [
      { profileId, kind: 'secrets' }, { profileId, kind: 'logs', filter: '--all-namespaces' },
      { profileId, kind: 'objects' }, { profileId, kind: 'pods', action: 'image' },
      { ...scale, replicas: -1 }, { ...scale, replicas: 101 }, { ...scale, name: '../bad' },
      { profileId: bucket.id, kind: 'objects', filter: '../elsewhere' },
      { profileId: bucket.id, name: 'archive', action: 'deleteVersion', version: 'null', etag: '"v"' }
    ]
    for (const item of invalid) expect(() => validateTarget(targets, item as InfraRead | InfraAction)).toThrow()
  })

  it('中断不推断成功，只读目标不允许伪造写入 IPC', async () => {
    expect(restoreJobs([{ id: 'demo', name: 'app', detail: '处理中', target: 'local',
      action: 'image', state: 'running' } as InfraJob])[0].state).toBe('unknown')
    const svc = createInfraService({
      targets: () => targets, load: async () => [], save: async () => {},
      approve: async () => false, chooseUpload: async () => [], chooseDownload: async () => undefined
    })
    await expect(svc.act({ profileId: bucket.id, action: 'upload', name: '' })).rejects.toThrow('只读')
    await expect(svc.act({ profileId, name: 'example', jobId: 'not-same', action: 'revert' })).resolves.toMatchObject({ state: 'failed' })
    expect((await svc.jobs())[0].detail).toContain('同范围')
  })
})

describe('060 Kubernetes 离线响应', () => {
  it('只查询指定命名空间，不回显环境变量，区分 GPU 调度和内存 OOM', async () => {
    const run = runner([cluster.endpoint, { items: [
      { metadata, spec: { containers: [{ name: 'trainer', env: [{ name: 'PRIVATE', value: 'hidden' }],
        resources: { limits: { 'nvidia.com/gpu': '2' } } }] },
      status: { phase: 'Pending', conditions: [{ status: 'False', reason: 'FailedScheduling', message: 'Insufficient nvidia.com/gpu' }] } },
      { metadata: { ...metadata, name: 'terminated' }, status: { phase: 'Failed',
        containerStatuses: [{ name: 'w', state: { terminated: { reason: 'OOMKilled' } }, restartCount: 2 }] } }
    ] }])
    const snapshot = await readCluster(cluster, { profileId, kind: 'pods' }, run)
    expect(snapshot.rows[0].detail).toContain('GPU 资源不足')
    expect(snapshot.rows[1].detail).toContain('尚不能判定为显存不足')
    expect(JSON.stringify(snapshot)).not.toContain('hidden')
    expect(run.mock.calls[1][0]).toContain('--namespace=demo')
    expect(run.mock.calls[1][0]).toContain('--context=test-context')
  })

  it('禁止 context 地址漂移和异命名空间结果', async () => {
    const run = runner(['https://other.invalid'])
    await expect(readCluster(cluster, { profileId, kind: 'events' }, run)).rejects.toThrow('地址已变化')
    expect(run).toHaveBeenCalledTimes(1)
    await expect(readCluster(cluster, { profileId, kind: 'pods' }, runner([cluster.endpoint, {
      items: [{ metadata: { ...metadata, namespace: 'else' } }]
    }]))).rejects.toThrow('未授权命名空间')
  })

  it('GPU 日志证据按规则脱敏', async () => {
    expect(cleanEvidence('Authorization: Bearer demo\npassword="hello"\nexample')).not.toMatch(/hello|demo/)
    const result = await readCluster(cluster, { profileId, kind: 'logs', filter: 'example' },
      runner([cluster.endpoint, 'CUDA out of memory\nsecret=hidden']))
    expect(result.rows[0].state).toContain('显存')
    expect(JSON.stringify(result.rows)).not.toContain('hidden')
  })

  it('预览不执行，发布绑定 UID、resourceVersion 和原值并复核目标副本', async () => {
    const run = runner([cluster.endpoint, resource, changed, changed])
    const plan = await prepareDeployment(cluster, scale, undefined, run)
    expect(run).toHaveBeenCalledTimes(2)
    expect(plan.patch.map((item) => item.value)).toEqual(['123', '112', 2, 3])
    await expect(plan.apply()).resolves.toContain('全部副本')
    expect(run.mock.calls[2][0]).toContain('--type=json')
    expect(run.mock.calls[3][0]).toContain('get')
  })

  it('仅还原已验证的同一字段，漂移时拒绝', async () => {
    const revert: InfraAction = { profileId, action: 'revert', name: 'example', jobId: 'demo' }
    const plan = await prepareDeployment(cluster, revert, change, runner([cluster.endpoint, changed]))
    expect(plan.change.after).toBe('2')
    await expect(prepareDeployment(cluster, revert, change, runner([cluster.endpoint, resource]))).rejects.toThrow('历史变更不符')
  })

  it('就绪缺失、其他发布、超时或资源被替换均不判定成功', () => {
    expect(rolloutState({ ...changed, status: { ...changed.status, availableReplicas: 2 } }, change, 4)).toBe(false)
    expect(() => rolloutState(changed, change, 8)).toThrow('其他操作')
    expect(() => rolloutState(changed, { ...change, uid: 'other' }, 4)).toThrow('其他操作')
    expect(() => rolloutState({ ...changed, status: { ...changed.status, conditions: [
      { type: 'Progressing', status: 'False', reason: 'ProgressDeadlineExceeded' }
    ] } }, change, 4)).toThrow('超过发布期限')
  })
})
