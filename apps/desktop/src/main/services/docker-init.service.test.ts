import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DeploymentPlan } from '../../shared/api'
import { createOpsTools } from '../ai/mcp/tools'

const mock = vi.hoisted(() => ({
  exec: vi.fn(), approve: vi.fn(), audit: vi.fn(), end: vi.fn(), root: true,
  signal: new AbortController().signal
}))
vi.mock('electron', () => new Proxy({ app: { getPath: () => process.env.TEMP ?? '.' } }, {
  get: (target, key) => Reflect.get(target, key) ?? {}
}))
vi.mock('./ssh.service', () => ({
  resolveSshTarget: async () => ({ connection: { id: 'ssh-test', name: 'host', env: 'prod', updatedAt: 'revision' }, target: {} })
}))
vi.mock('../connectors/ssh.connector', async original => ({
  ...await original<typeof import('../connectors/ssh.connector')>(),
  connectSshClient: async () => ({ end: mock.end })
}))
vi.mock('../connectors/deployment-executor', () => ({ sshDeploymentExecutor: () => ({ run: mock.exec }) }))
vi.mock('./deploy-probe.service', async original => ({
  ...await original<typeof import('./deploy-probe.service')>(),
  probeDeployHost: async () => ({
    os: 'ubuntu', version: '22.04', arch: 'x86_64', homeWritable: true, root: mock.root,
    cpuCount: 4, memoryAvailableKiB: 1024000, homeFreeKiB: 4000000, ports: [],
    connectionId: 'ssh-test', revision: 'revision'
  })
}))
const report = { before: 'absent', after: 'a'.repeat(64), active: false, enabled: false, packages: ['docker-ce'] }
const reply = (obj: unknown) => ({ exitCode: 0, stdout: JSON.stringify(obj), stderr: 'secret_content' })
function tool(name: string) {
  return createOpsTools({
    scope: () => new Set(['ssh-test']), scopeRevision: () => 'revision', taskSignal: () => mock.signal,
    requestApproval: mock.approve, audit: mock.audit
  }).find(item => item.name === name)!.handler
}
const input = { connectionId: 'ssh-test', logMaxSizeMB: 20, logMaxFiles: 3 }
async function prepare() {
  const { planId, planHash } = await tool('ops_env_init_plan')(input) as DeploymentPlan
  return { connectionId: input.connectionId, planId, planHash }
}

describe('106 Docker 初始化工具', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mock.root = true
    mock.exec.mockResolvedValueOnce(reply(report))
    mock.approve.mockResolvedValue(true)
  })
  it('先只读核对，生产审批携带完整哈希，执行参数绑定原配置', async () => {
    const plan = await prepare()
    expect(mock.approve).not.toHaveBeenCalled()
    expect(mock.exec.mock.calls[0][1][3]).not.toContain('expected')
    mock.exec.mockResolvedValueOnce(reply({ status: 'succeeded', engineVersion: '27.4.0', composeVersion: '2.31.0' }))
    const result = await tool('ops_env_init_apply')(plan)
    expect(result).toMatchObject({ status: 'succeeded', planHash: plan.planHash })
    expect(mock.approve.mock.calls[0][0]).toMatchObject({ deploymentEnv: 'prod', detail: expect.stringContaining(plan.planHash) })
    expect(JSON.parse(mock.exec.mock.calls[1][1][3])).toEqual({
      expected: report, options: { manager: 'apt-get', logMaxSizeMB: 20, logMaxFiles: 3 }
    })
    expect(JSON.stringify([mock.audit.mock.calls,result])).not.toContain('secret_content')
    expect(mock.end).toHaveBeenCalledTimes(2)
  })
  it('无权限或无效参数不执行脚本', async () => {
    await expect(tool('ops_env_init_plan')({ ...input, registryMirror: 'https://user:secret@mirror.test/' })).rejects.toThrow('镜像')
    expect(JSON.stringify(mock.audit.mock.calls)).not.toContain('secret')
    await expect(tool('ops_env_init_plan')({ ...input, logMaxFiles: 0 })).rejects.toThrow('日志')
    mock.root = false
    await expect(prepare()).rejects.toThrow('root')
    expect(mock.exec).not.toHaveBeenCalled()
  })
  it('添加可信镜像源需显示在审批计划，版本回执缺失转人工核对', async () => {
    const plan = await tool('ops_env_init_plan')({ connectionId: input.connectionId, registryMirror: 'https://mirror.test/' }) as DeploymentPlan
    expect(plan.changes.join(' ')).toContain('https://mirror.test')
    mock.exec.mockResolvedValueOnce(reply({ status: 'succeeded' }))
    const { connectionId, planId, planHash } = plan
    expect(await tool('ops_env_init_apply')({ connectionId, planId, planHash })).toMatchObject({ status: 'manual_takeover' })
  })
  it('审批拒绝后不得重复执行', async () => {
    const plan = await prepare()
    mock.approve.mockResolvedValue(false)
    await expect(tool('ops_env_init_apply')(plan)).rejects.toThrow('拒绝')
    await expect(tool('ops_env_init_apply')(plan)).rejects.toThrow('计划无效')
    expect(mock.exec).toHaveBeenCalledOnce()
  })
  it.each(['rolled_back', 'manual_takeover', 'invalidated'])('失败状态 %s 不记成功', async status => {
    const plan = await prepare()
    mock.exec.mockResolvedValueOnce(reply({ status, phase: 'verify' }))
    expect(await tool('ops_env_init_apply')(plan)).toMatchObject({ status })
    expect(mock.audit.mock.calls.at(-1)?.[0]).toMatchObject({ status: 'error', approval: 'allowed' })
  })
  it('连接中断后人工接管，不重放', async () => {
    const plan = await prepare()
    mock.exec.mockRejectedValueOnce(Error('secret_content'))
    expect(await tool('ops_env_init_apply')(plan)).toMatchObject({ status: 'manual_takeover' })
    expect(mock.exec).toHaveBeenCalledTimes(2)
    expect(mock.end).toHaveBeenCalledTimes(2)
  })
})
