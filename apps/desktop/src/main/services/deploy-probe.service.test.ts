import { beforeEach, describe, expect, it, vi } from 'vitest'
import { parseDeployProbe, DEPLOY_PROBE_COMMAND } from '../connectors/deploy-probe.connector'
import { assessDeployHost } from './deploy-probe.service'
import { createOpsTools } from '../ai/mcp/tools'

const mocks = vi.hoisted(() => ({
  resolve: vi.fn(), connect: vi.fn(), exec: vi.fn(), end: vi.fn(), audit: vi.fn(), approval: vi.fn()
}))
vi.mock('electron', () => new Proxy({ app: { getPath: () => process.env.TEMP ?? '.' } }, {
  get: (target, key) => Reflect.get(target, key) ?? {}
}))
vi.mock('./ssh.service', () => ({ resolveSshTarget: mocks.resolve }))
vi.mock('../connectors/ssh.connector', async importOriginal => ({
  ...await importOriginal<typeof import('../connectors/ssh.connector')>(),
  connectSshClient: mocks.connect,
  execSshCommand: mocks.exec
}))

const stdout = [
  'probe=1', 'ID=ubuntu', 'VERSION_ID=24.04', 'arch=x86_64', 'kernel=6.8.0-12',
  'cpu=4', 'memory=2000000', 'disk=12345678', 'uid=1000', 'home=1', 'kubectl=0',
  'docker=1', 'daemon=27.1.2', 'compose=v2.31.0', 'selinux=Enforcing', 'firewall=active',
  'listen=22', 'listen=443', 'sockets=1', 'ignored=private-token', 'end=1'
].join('\n')
const reply = { stdout, stderr: 'private-key', exitCode: 0, truncated: false }

function probe(ids = ['ssh-1'], revision = 'rev-1') {
  const tools = createOpsTools({
    scope: () => new Set(ids), scopeRevision: () => revision,
    audit: mocks.audit, requestApproval: mocks.approval
  })
  return tools.find(tool => tool.name === 'ops_env_probe')!
}

describe('106 SSH 主机预检', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.resolve.mockResolvedValue({ target: { password: 'private-password' } })
    mocks.connect.mockResolvedValue({ end: mocks.end })
    mocks.exec.mockResolvedValue(reply)
  })

  it('经正式工具入口绑定修订，一次只读采集，仅返回指定端口和白名单字段', async () => {
    const tool = probe()
    expect(tool.write).not.toBe(true)
    const result = await tool.handler({ connectionId: 'ssh-1', ports: [8080] })
    expect(result).toMatchObject({
      revision: 'rev-1', os: 'ubuntu', cpuCount: 4, root: false, daemonVersion: '27.1.2',
      ports: [{ port: 8080, state: 'not_listening' }], blockers: []
    })
    expect(mocks.resolve).toHaveBeenCalledWith('ssh-1', 'rev-1')
    expect(mocks.exec).toHaveBeenCalledExactlyOnceWith(expect.anything(), DEPLOY_PROBE_COMMAND, 15000)
    expect(DEPLOY_PROBE_COMMAND).not.toMatch(/8080|sudo |apt |yum |curl |wget /)
    expect(mocks.end).toHaveBeenCalledOnce()
    expect(mocks.approval).not.toHaveBeenCalled()
    expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({ status: 'ok', tool: 'ops_env_probe' }))
    expect(JSON.stringify([result, mocks.audit.mock.calls])).not.toContain('private-')
  })

  it.each([
    { connectionId: 'ssh-1', ports: [0] }, { connectionId: 'ssh-1', ports: [65536] },
    { connectionId: 'ssh-1', ports: [80, 80] }, { connectionId: 'ssh-1', ports: ['22'] },
    { connectionId: 'ssh-1', ports: [1.5] }, { connectionId: 'ssh-1', command: 'private-input' },
    { connectionId: 'ssh-1', ports: Array.from({ length: 33 }, (_, i) => i + 1) },
    { connectionId: '' }
  ])('非法输入不进入目标解析 %#', async input => {
    await expect(probe().handler(input)).rejects.toThrow()
    expect(mocks.resolve).not.toHaveBeenCalled()
    expect(JSON.stringify(mocks.audit.mock.calls)).not.toContain('private-input')
  })

  it('未授权、缺失修订、连接变更均拒绝连接', async () => {
    const input = { connectionId: 'ssh-1' }
    await expect(probe([]).handler(input)).rejects.toThrow('范围')
    await expect(probe(['ssh-1'], '').handler(input)).rejects.toThrow('范围')
    mocks.resolve.mockRejectedValueOnce(new Error('连接已更新'))
    await expect(probe().handler(input)).rejects.toThrow('连接已更新')
    expect(mocks.resolve).toHaveBeenCalledOnce()
    expect(mocks.connect).not.toHaveBeenCalled()
  })

  it('连接失败不转发底层异常', async () => {
    mocks.connect.mockRejectedValueOnce(new Error('private-password'))
    await expect(probe().handler({ connectionId: 'ssh-1' })).rejects.toThrow('SSH 连接失败')
    expect(mocks.exec).not.toHaveBeenCalled()
    expect(JSON.stringify(mocks.audit.mock.calls)).not.toContain('private-password')
  })

  it.each([{ truncated: true }, { exitCode: null }, { exitCode: 1 }, { stdout: '' }, { stdout: 'probe=1' }])(
    '异常或缺失回执关闭连接并拒绝报告成功 %#', async changes => {
      mocks.exec.mockResolvedValueOnce({ ...reply, ...changes })
      await expect(probe().handler({ connectionId: 'ssh-1' })).rejects.toThrow('探测失败')
      expect(mocks.end).toHaveBeenCalledOnce()
    }
  )

  it('超时关闭连接', async () => {
    mocks.exec.mockRejectedValueOnce(new Error('命令执行超时'))
    await expect(probe().handler({ connectionId: 'ssh-1' })).rejects.toThrow('超时')
    expect(mocks.end).toHaveBeenCalledOnce()
  })

  it.each([
    ['ubuntu', '22.04'], ['debian', '12'], ['rocky', '8.10'], ['almalinux', '9.4'], ['centos-stream', '9']
  ])('支持 %s %s', (os, version) => {
    expect(assessDeployHost({ ...parseDeployProbe(stdout, [80]), os, version }).blockers).toEqual([])
  })

  it('识别 Stream，与 CentOS 7 和未知发行版区分', () => {
    const facts = parseDeployProbe(stdout.replace('ID=ubuntu', 'ID=centos\nstream=1'), [])
    expect(facts.os).toBe('centos-stream')
    expect(assessDeployHost({ ...facts, os: 'centos', version: '7' }).blockers.join()).toContain('停止维护')
    expect(assessDeployHost({ ...facts, os: 'other' }).blockers.join()).toContain('发行版')
    expect(assessDeployHost({ ...facts, arch: 'aarch64' }).blockers.join()).toContain('架构')
  })

  it('监听、套接字不可达、磁盘不足、权限不足均报告阻塞', () => {
    const facts = parseDeployProbe(stdout, [443])
    const report = assessDeployHost({ ...facts, homeWritable: false, homeFreeKiB: 100, daemonVersion: null })
    expect(report.blockers.join()).toMatch(/空间.*可写.*Docker.*443/)
    expect(report.summary).toContain('未执行部署')
  })

  it('采集缺项保留未知，无法解析的端口不能判定为未监听', () => {
    const facts = parseDeployProbe('probe=1\nsockets=1\nlisten=bad\nend=1', [443])
    expect(facts).toMatchObject({ memoryAvailableKiB: null, dockerInstalled: null, ports: [{ state: 'unknown' }] })
    expect(assessDeployHost(facts).blockers.join()).toMatch(/Docker CLI.*Compose.*监听/)
  })
})
