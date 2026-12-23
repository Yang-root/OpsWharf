import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { KubeStore } from '../models/kube.repository'
import type { KubeResult } from '../../shared/infra'
import { createOpsTools } from '../ai/mcp/tools'
import { assertKubectl, contextQuery, sshKubectl } from '../connectors/kubectl-runner'
import { parseWorkload } from './kube-workload'
import { withDeploymentLock } from './deployment-lock'

const mock = vi.hoisted(() => ({
  store: undefined as KubeStore | undefined, exec: vi.fn(), approve: vi.fn(), audit: vi.fn(), end: vi.fn(),
  env: 'test', writable: true, revision:'rev1', checksum:'a'.repeat(64), denied: [] as string[],
  probe: vi.fn(), connect: vi.fn(), signal: new AbortController().signal
}))
vi.mock('electron', () => new Proxy({ app: { getPath: () => process.env.TEMP ?? '.' } }, {
  get: (target, key) => Reflect.get(target, key) ?? {}
}))
vi.mock('../connectors/deployment-executor', () => ({ sshDeploymentExecutor: () => ({ run:mock.exec }) }))
vi.mock('../connectors/ssh.connector', async original => ({
  ...await original<typeof import('../connectors/ssh.connector')>(), connectSshClient: mock.connect
}))
vi.mock('./ssh.service', () => ({
  resolveSshTarget: async () => ({ connection:{ name:'demo', env:mock.env }, target:{} })
}))
vi.mock('./deploy-probe.service',async original => ({
  ...await original<typeof import('./deploy-probe.service')>(), probeDeployHost: mock.probe
}))
vi.mock('../models/kube.repository', () => ({
  requireEncryption: async () => {},
  loadCluster: async () => structuredClone(mock.store),
  saveCluster: async (store: KubeStore) => { mock.store = structuredClone(store) }
}))

const yaml = [
  'apiVersion: apps/v1','kind: Deployment','metadata: {name: web, namespace: demo}',
  'spec:', '  replicas: 1', '  selector: {matchLabels: {app: web}}', '  template:',
  '    metadata: {labels: {app: web}}', '    spec:', '      containers:',
  '        - name: web', '          image: nginx:1.27'
].join('\n')
const connectionId = 'demo-ssh'
function call(suffix: string, input: Record<string,unknown> = {}) {
  const tool = createOpsTools({
    scope: () => new Set([connectionId]), scopeRevision: () => mock.revision, taskSignal: () => mock.signal,
    taskWriteBlock: () => mock.writable ? null : '任务只读',
    getPolicy: () => ({ deniedWriteTools:mock.denied, subagentEnabled:false, requireProdConfirm:true }),
    audit: mock.audit, requestApproval:mock.approve
  }).find(item => item.name === 'ops_k8s_' + suffix)!
  return tool.handler({ connectionId,...input }) as Promise<KubeResult>
}
const enroll = (writable = true) => call('cluster_import',{ namespace:'demo',writable })
const plan = (manifest = yaml) => call('workload_plan',{ manifest })
const apply = ({ planId,planHash }: KubeResult) => call('workload_apply',{ planId, planHash })
const ok = (value: unknown) => ({ exitCode:0, stdout: typeof value === 'string' ? value : JSON.stringify(value),
  stderr:'token=do-not-expose', signal:null, truncated:false, cancelled:false, timedOut:false })

let live: { metadata: { uid:string; generation:number; resourceVersion:string } } | undefined
let writes = 0
let ready = true
let reachable = true
let rollout = true
let install = 'ready'
function reply(file: string, args: string[], _ms: number, _signal: AbortSignal, stdin?: string) {
  if (file === '/bin/sh') return ok(mock.checksum + '  -')
  if (file === '/usr/bin/python3') return ok(args.at(-1) === 'check' ? 'checked' : install)
  const line = args.join(' ')
  if (line.includes('.current-context')) return ok('example\nhttps://demo.invalid:6443\n\n\n')
  if (line.includes('config view')) return ok('https://demo.invalid:6443')
  if (!reachable) return { ...ok(''), exitCode:1 }
  if (line.includes('get deployment web')) return ok(live ?? '')
  if (stdin) {
    const data = JSON.parse(stdin)
    const result = { ...data, metadata: { ...data.metadata, uid:'uid', generation:writes+1, resourceVersion:String(writes+1) },
      status: { observedGeneration:writes+1, replicas:1, readyReplicas:1, updatedReplicas:1, availableReplicas:1 } }
    if (!line.includes('--dry-run=server')) { live = result; writes++ }
    return ok(result)
  }
  if (line.includes('rollout status')) return { ...ok(''), timedOut:!rollout }
  if (line.includes('get pods -l')) return ok({ items:[{ metadata:{ namespace:'demo',labels:{app:'web'} },
    status: { phase:'Running',conditions:[{type:'Ready',status:'True'}],containerStatuses:[{name:'web',ready}] } }] })
  if (line.includes('logs pod/')) return ok('token=do-not-expose\nrunning')
  if (line.includes('get events')) return ok({ items:[{metadata:{namespace:'demo',name:'e'},type:'Warning',message:'password=do-not-expose'}] })
  if (line.includes('get pods')) return ok({items:[]})
  throw Error('unexpected command')
}
beforeEach(() => {
  vi.resetAllMocks()
  mock.store = undefined
  mock.env = 'test'
  mock.denied = []
  mock.writable = true
  mock.revision = 'rev1'
  mock.checksum = 'a'.repeat(64)
  mock.connect.mockResolvedValue({ end:mock.end })
  mock.approve.mockResolvedValue(true)
  mock.exec.mockImplementation(reply)
  mock.probe.mockResolvedValue({ os:'ubuntu', version:'24.04', arch:'x86_64', root:true, homeWritable:true,
    cpuCount:4, memoryAvailableKiB:4096000, homeFreeKiB:10000000, ports:[], dockerInstalled:false, kubectlInstalled:false })
  live = undefined
  writes = 0
  ready = reachable = rollout = true
  install = 'ready'
  vi.stubEnv('OPSWHARF_K3S_SHA256', 'b'.repeat(64))
})
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers() })

describe('107 Kubernetes 范围和解析', () => {
  it.each(['exec','proxy','get secrets','get pods --all-namespaces','config view --raw','delete pods'])('拒绝 %s', cmd => {
    expect(() => assertKubectl(['--context=a','--namespace=demo','--server=https://demo.invalid','--request-timeout=12s',...cmd.split(' ')])).toThrow()
  })
  it('截断、取消、非零退出不泄漏回执', async () => {
    const runner = sshKubectl({ run:mock.exec }, false, mock.signal)
    for (const flag of [{truncated:true},{cancelled:true},{exitCode:2}]) {
      mock.exec.mockResolvedValueOnce({...ok('secret'), ...flag})
      await expect(runner(contextQuery)).rejects.toThrow(/输出超过|中断|请求失败/)
    }
  })
  it.each([yaml.replace('demo','other'), yaml.replace('Deployment','Secret'), yaml + '\n---\n' + yaml,
    yaml + '\n          env: []',yaml + '\n      hostPID: true',yaml.replace('nginx:1.27','nginx')])('拒绝不支持的清单 %#', value => {
    expect(() => parseWorkload(value,'demo')).toThrow()
  })
  it('越界、私传凭据、任务只读和策略禁用先于 SSH', async () => {
    await expect(call('status',{connectionId:'outside'})).rejects.toThrow()
    await expect(call('cluster_import',{namespace:'demo',kubeconfig:'secret'})).rejects.toThrow()
    mock.writable = false
    await expect(enroll()).rejects.toThrow('只读')
    mock.writable = true
    mock.denied = ['ops_k8s_cluster_import']
    await expect(enroll()).rejects.toThrow('禁用')
    expect(mock.connect).not.toHaveBeenCalled()
    expect(JSON.stringify(mock.audit.mock.calls)).not.toContain('secret')
  })
  it('API 不可达、拒绝审批和只读目标', async () => {
    reachable = false
    await expect(enroll()).rejects.toThrow('API Server')
    expect(mock.approve).not.toHaveBeenCalled()
    reachable = true
    mock.approve.mockResolvedValueOnce(false)
    await expect(enroll()).rejects.toThrow('拒绝')
    expect(mock.store).toBeUndefined()
    await enroll(false)
    await expect(plan()).rejects.toThrow('只读')
    expect(mock.connect.mock.calls.length).toBe(mock.end.mock.calls.length)
  })
  it('事件和日志不泄漏敏感行，禁止跨命名空间和凭据漂移', async () => {
    await enroll()
    const logs = await call('logs',{pod:'web-12'})
    expect(logs.rows?.[0].detail).toContain('running')
    expect(JSON.stringify([logs,await call('events')])).not.toContain('do-not-expose')
    await expect(call('status',{namespace:'other'})).rejects.toThrow()
    mock.checksum = 'c'.repeat(64)
    await expect(call('status')).rejects.toThrow('变化')
  })
})

describe('107 审批、部署与恢复', () => {
  it('无提交预检、哈希错配、拒绝、重放、审批中撤权', async () => {
    await enroll()
    const p = await plan()
    expect(p.status).toBe('planned')
    expect(mock.exec.mock.calls.some(c => c[1].includes('--dry-run=server'))).toBe(true)
    expect(JSON.stringify(mock.audit.mock.calls)).not.toContain('nginx')
    await expect(apply({...p,planHash:'other'})).rejects.toThrow('计划')
    mock.approve.mockResolvedValueOnce(false)
    await expect(apply(p)).rejects.toThrow('拒绝')
    await expect(apply(p)).rejects.toThrow('计划')
    const queued = await plan()
    mock.approve.mockImplementationOnce(async () => { mock.writable = false; return true })
    await expect(apply(queued)).rejects.toThrow()
    expect(writes).toBe(0)
  })
  it('过期和跨操作并发均不提交', async () => {
    vi.useFakeTimers()
    await enroll()
    const p = await plan()
    vi.advanceTimersByTime(301000)
    await expect(apply(p)).rejects.toThrow('过期')
    await withDeploymentLock(connectionId,async () => { await expect(plan()).rejects.toThrow('正在') })
    expect(writes).toBe(0)
  })
  it('创建、更新、Pod 异常、独立审批恢复并防止二次回滚',async () => {
    vi.useFakeTimers()
    mock.env = 'prod'
    await enroll()
    const first = apply(await plan())
    await vi.advanceTimersByTimeAsync(2500)
    expect((await first).status).toBe('succeeded')
    expect(mock.approve.mock.calls.at(-1)?.[0].deploymentEnv).toBe('prod')
    const update = await plan(yaml.replace('1.27','1.28'))
    ready = false
    const failed = await apply(update)
    expect(failed.status).toBe('manual_takeover')
    expect(mock.audit.mock.calls.at(-1)?.[0].status).toBe('error')
    ready = true
    const restore = call('workload_rollback',{runId:failed.runId})
    await vi.advanceTimersByTimeAsync(2500)
    expect((await restore).status).toBe('succeeded')
    expect(mock.store?.runs[0].manifest).toContain('1.27')
    expect(mock.store?.runs[0].rollbackOf).toBe(failed.runId)
    await expect(call('workload_rollback',{runId:failed.runId})).rejects.toThrow('失效')
    expect(writes).toBe(3)
  })
  it('rollout 超时转人工，未确认不得重放',async () => {
    await enroll()
    rollout = false
    const p = await plan()
    expect((await apply(p)).status).toBe('manual_takeover')
    await expect(apply(p)).rejects.toThrow()
    expect(writes).toBe(1)
  })
  it.each(['ready','cleaned','manual'])('固定安装材料，单节点引导回执 %s',async status => {
    install = status
    const {planId,planHash} = await call('cluster_plan')
    const result = await call('cluster_create',{planId,planHash})
    expect(result.status).toBe(status === 'ready' ? 'succeeded' : 'manual_takeover')
    if (status === 'ready') expect(mock.store?.ref).toMatchObject({writable:false,k3s:true,scope:'default'})
    else expect(mock.store).toBeUndefined()
  })
  it('生产和未配置可信安装材料时不创建集群', async () => {
    mock.env = 'prod'
    await expect(call('cluster_plan')).rejects.toThrow('测试环境')
    mock.env = 'test'
    vi.stubEnv('OPSWHARF_K3S_SHA256','')
    await expect(call('cluster_plan')).rejects.toThrow('SHA256')
    expect(mock.exec).not.toHaveBeenCalled()
  })
})
