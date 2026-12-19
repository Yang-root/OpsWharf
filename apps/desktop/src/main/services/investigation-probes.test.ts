import { beforeEach, expect, it, vi } from 'vitest'
import { assertReadOnlySql } from './sql-guard'
import { probe } from './investigation-probes'

const io = vi.hoisted(() => ({
  signals: vi.fn(), system: vi.fn(), logs: vi.fn(), ps: vi.fn(), topology: vi.fn(),
  end: vi.fn(), info: vi.fn(), query: vi.fn()
}))
vi.mock('../models/connection.repository', () => ({
  readConnections: async () => ['ssh', 'mysql', 'postgres', 'redis'].map(id => ({ id, type: id }))
}))
vi.mock('./diagnosis.service', () => ({ collectIncidentSignals: io.signals }))
vi.mock('./query.service', () => ({ runQuery: io.query }))
vi.mock('./redis.service', () => ({ readInspectionInfo: io.info }))
vi.mock('./ssh.service', () => ({ readConnectionLogTail: io.system, resolveSshTarget: async () => ({ target: {} }) }))
vi.mock('../connectors/ssh.connector', () => ({ connectSshClient: async () => ({ end: io.end }) }))
vi.mock('../connectors/docker.connector', () => ({ listDockerContainers: io.ps, listTopologyContainers: io.topology }))
vi.mock('./docker.service', () => ({ getDockerLogs: io.logs }))

beforeEach(() => vi.resetAllMocks())

it('仅返回本步骤允许的数值，部分缺失保留，全部缺失不报正常', async () => {
  io.signals.mockResolvedValue({
    memoryPercent: 0, diskPercent: NaN, loadPerCpu: -1, connectionPercent: 93.5, secret: 100
  })
  expect(await probe('host', 'ssh')).toEqual({ values: { memoryPercent: 0 } })
  expect(await probe('capacity', 'mysql')).toEqual({ values: { connectionPercent: 93.5 } })
  io.signals.mockResolvedValue({})
  await expect(probe('host', 'ssh')).rejects.toThrow('未取得有效数据')
  await expect(probe('capacity', 'ssh')).rejects.toThrow('未取得有效数据')
  expect(io.signals).toHaveBeenCalledTimes(3)
})

it('统计最近两百行日志，命中数按行计算，不保留原文', async () => {
  io.system.mockResolvedValue({ lines: ['fatal', ...Array(198).fill('ok'), 'ERROR: timeout timeout', '超时 secret'] })
  expect(await probe('systemLog', 'ssh')).toEqual({ values: { lines: 200, errors: 1, timeouts: 2 } })
  expect(io.system).toHaveBeenCalledWith('ssh', 'system')
  io.logs.mockResolvedValue({ text: 'OOMKilled secret\r\n\r\nrequest timed out\n' })
  const id = 'a'.repeat(64)
  expect(await probe('containerLog', 'ssh', id)).toEqual({ values: { lines: 2, errors: 1, timeouts: 1 } })
  expect(io.logs).toHaveBeenCalledWith({ connectionId: 'ssh', containerId: id, tail: 200 })
  await expect(probe('containerLog', 'ssh', '--all')).rejects.toThrow('未取得有效数据')
  expect(io.logs).toHaveBeenCalledTimes(1)
  io.system.mockResolvedValue({ lines: [' '] })
  await expect(probe('systemLog', 'ssh')).rejects.toThrow('未取得有效数据')
})

it('不把正常退出算作异常，仅向下一步传递一个完整 Docker ID，失败关闭客户端', async () => {
  const id = 'c'.repeat(64)
  io.ps.mockResolvedValue([
    { id: 'b'.repeat(64), state: 'exited', status: 'Exited (1) 2 hours ago' },
    { id: 'secret', state: 'dead' },
    { id: 'private-name', state: 'running', health: 'unhealthy' },
    { id, state: 'restarting', name: 'private-name' },
    { state: 'exited', status: 'Exited (0) 2 hours ago' },
    { state: 'running', health: 'starting' }
  ])
  expect(await probe('docker', 'ssh')).toEqual({ values: { total: 6, unhealthy: 4 }, containerId: id })
  io.ps.mockResolvedValueOnce([])
  expect(await probe('docker', 'ssh')).toEqual({ values: { total: 0, unhealthy: 0 } })
  io.ps.mockRejectedValueOnce(new Error('secret'))
  await expect(probe('docker', 'ssh')).rejects.toThrow(/^未取得有效数据，请检查连接、权限和采集条件$/)
  expect(io.end).toHaveBeenCalledTimes(3)
})

it('只统计拓扑指定项目和服务，并从匹配的异常副本中选取日志目标', async () => {
  const wanted = 'c'.repeat(64)
  io.topology.mockResolvedValue([
    { project:'shop-old', service:'api', id:'a'.repeat(64), state:'restarting' },
    { project:'shop', service:'API', id:'b'.repeat(64), state:'restarting' },
    { project:'shop', service:'api', id:wanted, state:'dead' },
    { project:'shop', service:'api', id:'d'.repeat(64), state:'running' },
    { name:'shop-api-1', id:'e'.repeat(64), state:'restarting' }
  ])
  expect(await probe('docker','ssh',undefined,{project:'shop',service:'api'}))
    .toEqual({ values:{total:2,unhealthy:1}, containerId:wanted })
  expect(io.ps).not.toHaveBeenCalled()
  expect(await probe('docker','ssh',undefined,{project:'shop'}))
    .toEqual({ values:{total:3,unhealthy:2}, containerId:'b'.repeat(64) })
})

it('暂停、正常退出和健康检查启动中的容器不能用来确认服务可用', async () => {
  io.topology.mockResolvedValue([
    {project:'shop',state:'paused'}, {project:'shop',state:'exited',status:'Exited (0)'},
    {project:'shop',state:'running',health:'starting'}, {project:'shop',state:'running',health:'healthy'}
  ])
  expect(await probe('docker','ssh',undefined,{project:'shop'}))
    .toEqual({values:{total:4,unhealthy:0,inactive:3}})
})

it('标签缺失和服务不匹配均不回退到同名容器或其他项目', async () => {
  const bad = { name:'shop-api-1', state:'dead', id:'a'.repeat(64) }
  io.topology.mockResolvedValue([{...bad,service:'api'}, {...bad,project:'shop'}, {...bad,project:'shop',service:'api-v2'}])
  expect(await probe('docker','ssh',undefined,{project:'shop',service:'api'}))
    .toEqual({values:{total:0,unhealthy:0}})
  await expect(probe('docker','ssh',undefined,{project:''})).rejects.toThrow('未取得有效数据')
  await expect(probe('docker','ssh',undefined,{project:'shop',service:''})).rejects.toThrow('未取得有效数据')
  expect(io.topology).toHaveBeenCalledTimes(1)
  expect(io.ps).not.toHaveBeenCalled()
})

it.each(['mysql', 'postgres'] as const)('%s 只做固定计数查询，兼容字符串 0', async type => {
  io.query.mockResolvedValueOnce({ columns: ['observed'], rows: [['0']] })
    .mockResolvedValueOnce({ columns: ['OBSERVED'], rows: [[3]] })
  expect(await probe('activity', type)).toEqual({ values: { longQueries: 0 } })
  expect(await probe('locks', type)).toEqual({ values: { lockWaits: 3 } })
  for (const [{ sql, connectionId }] of io.query.mock.calls) {
    expect(connectionId).toBe(type)
    expect(assertReadOnlySql(sql, type)).toMatch(/^SELECT COUNT\(\*\) AS observed FROM /)
    expect(sql).not.toMatch(/\b(?:INFO|query|trx_query)\b\s+FROM/i)
  }
  expect(io.query.mock.calls[0][0].sql).toContain(type === 'mysql' ? 'TIME >= 10' : "INTERVAL '10 seconds'")
  expect(io.query.mock.calls[1][0].sql).toContain(type === 'mysql' ? 'LOCK WAIT' : 'wait_event_type')
})

it('缺失数值、类型不符时不编造零值，错误不泄露连接内容', async () => {
  for (const raw of [null, ' ', false, -1, '0.3', 'secret', '99999999999999999']) {
    io.query.mockResolvedValueOnce({ columns: ['observed'], rows: [[raw]] })
    await expect(probe('locks', 'mysql')).rejects.toThrow('未取得有效数据')
  }
  io.query.mockRejectedValueOnce(new Error('secret'))
  await expect(probe('activity', 'mysql')).rejects.toThrow(/^未取得有效数据，请检查连接、权限和采集条件$/)
  io.query.mockClear()
  await expect(probe('activity', 'redis')).rejects.toThrow('未取得有效数据')
  expect(io.query).not.toHaveBeenCalled()
})

it('Redis 只查询指定分区，区分未配置、上限为零和无读数', async () => {
  io.info.mockResolvedValueOnce('# Memory\r\nused_memory:14\r\nmaxmemory:0\r\nsecret:999\r\n')
    .mockResolvedValueOnce('used_memory:14')
    .mockResolvedValueOnce('connected_clients:5\nblocked_clients:0')
    .mockResolvedValueOnce('connected_clients:5')
  expect(await probe('redisMemory', 'redis')).toEqual({ values: { usedBytes: 14, maxBytes: 0 } })
  expect(await probe('redisMemory', 'redis')).toEqual({ values: { usedBytes: 14 } })
  expect(await probe('redisClients', 'redis')).toEqual({ values: { clients: 5, blocked: 0 } })
  await expect(probe('redisClients', 'redis')).rejects.toThrow('未取得有效数据')
  expect(io.info.mock.calls).toEqual([['redis', 'memory'], ['redis', 'memory'], ['redis', 'clients'], ['redis', 'clients']])
})
