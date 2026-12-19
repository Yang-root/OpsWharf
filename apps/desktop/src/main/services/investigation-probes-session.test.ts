import { beforeEach, expect, it, vi } from 'vitest'
import { createProbeSession } from './investigation-probes'

const io = vi.hoisted(() => ({
  resolve: vi.fn(), connect: vi.fn(), metrics: vi.fn(), tail: vi.fn(), end: vi.fn(),
  ps: vi.fn(), topology: vi.fn(), logs: vi.fn(), query: vi.fn()
}))

vi.mock('../ai/audit', () => ({ appendAiAudit: vi.fn(), summarizeAuditArgs: vi.fn(() => '') }))
vi.mock('./query.service', () => ({ runQuery: io.query }))
vi.mock('./redis.service', () => ({ readInspectionInfo: vi.fn() }))
vi.mock('./docker.service', () => ({ getDockerLogs: vi.fn() }))
vi.mock('./ssh.service', () => ({
  resolveSshTarget: io.resolve,
  readClientLogTail: io.tail,
  readConnectionLogTail: vi.fn(),
  readConnectionMetrics: vi.fn()
}))
vi.mock('../connectors/ssh.connector', () => ({
  connectSshClient: io.connect,
  readSshMetrics: io.metrics
}))
vi.mock('../connectors/docker.connector', () => ({
  listDockerContainers: io.ps,
  listTopologyContainers: io.topology,
  readDockerContainerLogs: io.logs
}))
vi.mock('../models/connection.repository', () => ({
  readConnections: async () => [
    { id: 'ssh', type: 'ssh' },
    { id: 'mysql', type: 'mysql' }
  ]
}))

const connection = {
  id: 'ssh', name: '主机', type: 'ssh', host: '127.0.0.1', port: 22, username: 'u',
  database: '', env: 'test', readonly: true, createdAt: '2020-01-01', updatedAt: '2020-01-01'
}
const client = { end: io.end }
const metrics = {
  load1: 0.2, load5: 0, load15: 0, cpuCount: 2, memoryUsed: 20, memoryTotal: 100,
  diskUsed: 30, diskTotal: 100, uptimeSeconds: 1000, netRxBytes: 0, netTxBytes: 0
}
const now = Date.now()
const at = (minutesAgo: number) => new Date(now - minutesAgo * 60_000).toISOString()

beforeEach(() => {
  for (const mock of Object.values(io)) mock.mockReset()
  io.resolve.mockResolvedValue({ connection, target: {} })
  io.connect.mockResolvedValue(client)
  io.metrics.mockResolvedValue(metrics)
  io.tail.mockImplementation(async (_client: unknown, source: string) => source === 'system'
    ? { lines: [`${at(1)} ERROR disk failure token=secret-1`, 'plain'], totalLines: 2, truncated: false }
    : { lines: [`${at(1)} Failed password for root from 192.0.2.1`], totalLines: 1, truncated: false })
  io.ps.mockResolvedValue([{ id: 'a'.repeat(64), state: 'running', health: 'unhealthy', name: 'private-name' }])
  io.logs.mockResolvedValue({
    text: [
      `${at(7)} ERROR pool timeout token=private-token-1`,
      `${at(2)} ERROR pool timeout password=private-pass-2`,
      'unparsable line'
    ].join('\n'),
    truncated: false
  })
})

it('一次取证只解析、连接和采样一次，主机与日志探针共享会话', async () => {
  const session = createProbeSession('ssh')
  try {
    const host = await session.read('host', 'ssh')
    expect(host.values).toEqual({ memoryPercent: 20, diskPercent: 30, loadPerCpu: 0.1 })
    const system = await session.read('systemLog', 'ssh')
    expect(system.values).toEqual({ lines: 2, errors: 1, timeouts: 0 })
    expect(system.hostCheck?.steps.map(step => step.title)).toEqual(['主机资源指标', '系统日志尾部', '认证日志尾部'])
    expect(system.hostCheck?.steps.every(step => step.status === 'ok' || step.status === 'warn')).toBe(true)
    const docker = await session.read('docker', 'ssh')
    expect(docker.values).toEqual({ total: 1, unhealthy: 1 })
    expect(docker.containerId).toBe('a'.repeat(64))
    const log = await session.read('containerLog', 'ssh', 'a'.repeat(64))
    expect(log.values).toEqual({ lines: 3, errors: 2, timeouts: 2 })
    expect(log.logAnalysis).toMatchObject({ current: 1, previous: 1, skippedLines: 1, truncated: false })
    expect(log.logAnalysis?.context.candidates[0]?.cause).toBe('连接容量不足或下游不可达')
    expect(JSON.stringify({ host, system, docker, log }))
      .not.toMatch(/private-token|private-pass|secret-1|disk failure|Failed password|private-name/)
    expect(io.resolve).toHaveBeenCalledTimes(1)
    expect(io.connect).toHaveBeenCalledTimes(1)
    expect(io.metrics).toHaveBeenCalledTimes(1)
    expect(io.end).not.toHaveBeenCalled()
  } finally {
    session.close()
  }
  expect(io.end).toHaveBeenCalledTimes(1)
})

it('指标缺失不重采，主机排查标注部分失败且不透传错误原文', async () => {
  io.metrics.mockRejectedValueOnce(new Error('secret-metrics'))
  const session = createProbeSession('ssh')
  try {
    await expect(session.read('host', 'ssh')).rejects.toThrow('未取得有效数据')
    const system = await session.read('systemLog', 'ssh')
    expect(system.hostCheck?.steps[0]).toMatchObject({
      title: '主机资源指标', status: 'error', error: '本次取证未取得主机指标'
    })
    expect(system.values).toEqual({ lines: 2, errors: 1, timeouts: 0 })
    expect(JSON.stringify(system)).not.toMatch(/secret-metrics/)
    expect(io.metrics).toHaveBeenCalledTimes(1)
    expect(io.connect).toHaveBeenCalledTimes(1)
  } finally {
    session.close()
  }
  expect(io.end).toHaveBeenCalledTimes(1)
})

it('连接失败不重复尝试，后续 SSH 探针直接缺失且不创建额外连接', async () => {
  io.connect.mockRejectedValueOnce(new Error('secret-connect'))
  const session = createProbeSession('ssh')
  try {
    await expect(session.read('host', 'ssh')).rejects.toThrow('未取得有效数据')
    await expect(session.read('systemLog', 'ssh')).rejects.toThrow('未取得有效数据')
    await expect(session.read('docker', 'ssh')).rejects.toThrow('未取得有效数据')
    expect(io.resolve).toHaveBeenCalledTimes(1)
    expect(io.connect).toHaveBeenCalledTimes(1)
    expect(io.metrics).not.toHaveBeenCalled()
    expect(io.end).not.toHaveBeenCalled()
  } finally {
    session.close()
  }
  expect(io.end).not.toHaveBeenCalled()
})

it('会话内 Docker 探针沿用拓扑范围且非法范围不提前连接', async () => {
  const wanted = 'b'.repeat(64)
  io.topology.mockResolvedValue([
    { project: 'shop', service: 'api', id: 'a'.repeat(64), state: 'dead' },
    { project: 'shop', service: 'api', id: wanted, state: 'restarting' },
    { project: 'shop', service: 'api', id: 'c'.repeat(64), state: 'running' }
  ])
  const session = createProbeSession('ssh')
  try {
    await expect(session.read('docker', 'ssh', undefined, { project: '', service: 'api' }))
      .rejects.toThrow('未取得有效数据')
    expect(io.connect).not.toHaveBeenCalled()
    expect(await session.read('docker', 'ssh', undefined, { project: 'shop', service: 'api' }))
      .toEqual({ values: { total: 3, unhealthy: 2 }, containerId: wanted })
    expect(io.resolve).toHaveBeenCalledTimes(1)
    expect(io.connect).toHaveBeenCalledTimes(1)
    expect(io.ps).not.toHaveBeenCalled()
  } finally {
    session.close()
  }
  expect(io.end).toHaveBeenCalledTimes(1)
})

it('无错误样本与截断保持可见，依赖连接仍走独立探针', async () => {
  io.logs.mockResolvedValueOnce({
    text: `${at(1)} INFO started`, truncated: true
  })
  io.query.mockResolvedValueOnce({ columns: ['observed'], rows: [[2]] })
  const session = createProbeSession('ssh')
  try {
    const log = await session.read('containerLog', 'ssh', 'a'.repeat(64))
    expect(log.logAnalysis).toMatchObject({ current: 1, previous: 0, truncated: true })
    const gaps = log.logAnalysis?.context.gaps.join('') ?? ''
    expect(gaps).toContain('缺少比较基线')
    expect(gaps).toContain('不能仅凭无错误样本推定服务健康')
    expect(await session.read('activity', 'mysql')).toEqual({ values: { longQueries: 2 } })
    expect(io.query).toHaveBeenCalledTimes(1)
    expect(io.resolve).toHaveBeenCalledTimes(1)
  } finally {
    session.close()
  }
})
