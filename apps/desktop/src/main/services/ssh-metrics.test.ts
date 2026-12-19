import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { WebContents } from 'electron'
import { connect, disconnect, metrics, metricsHistory, readConnectionMetrics } from './ssh.service'

const fake = vi.hoisted(() => ({ read: vi.fn(), connect: vi.fn(), secret: vi.fn(), close: vi.fn() }))
vi.mock('electron', () => ({ BrowserWindow: {}, dialog: {} }))
vi.mock('../ai/audit', () => ({ appendAiAudit: vi.fn() }))
vi.mock('../models/connection.repository', () => ({
  withConnections: (fn: (rows: unknown[]) => unknown) => fn([{ id: 'h', type: 'ssh', updatedAt: 'r1' }])
}))
vi.mock('../models/secret.store', () => ({ getSecret: fake.secret }))
vi.mock('../connectors/ssh.connector', () => ({
  readSshMetrics: fake.read, connectSsh: fake.connect, closeSshSession: fake.close
}))

const sample = { load1: 2, cpuCount: 4, netRxBytes: 10, netTxBytes: 20 }
const sessions: { sessionId: string }[] = []
async function open() {
  const sender = { id: 7, isDestroyed: () => false, send: vi.fn() } as unknown as WebContents
  const session = await connect({ token: 'test-085', connectionId: 'h', cols: 80, rows: 24 }, sender)
  sessions.push(session)
  return session
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(1000)
  vi.resetAllMocks()
  fake.secret.mockResolvedValue('fixture')
  fake.read.mockResolvedValue(sample)
  fake.connect.mockImplementation(async () => ({ client: {}, stream: {}, sftp: null, homePath: null }))
})
afterEach(async () => {
  for (const session of sessions.splice(0)) await disconnect(session, 7)
  vi.useRealTimers()
})

it('同一终端前后台合并，先校验归属，五秒只记一条', async () => {
  let finish!: (result: typeof sample) => void
  fake.read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const session = await open()
  const both = Promise.all([metrics(session, 7), metrics(session, 7)])
  await expect(metrics(session, 8)).rejects.toThrow('无权')
  expect(fake.read).toHaveBeenCalledTimes(1)
  finish(sample)
  expect(await both).toEqual([sample, sample])
  await vi.advanceTimersByTimeAsync(4999)
  await metrics(session, 7)
  expect(metricsHistory(session, 7).samples).toHaveLength(1)
  expect(fake.read).toHaveBeenCalledTimes(1)
  fake.read.mockResolvedValueOnce({ ...sample, netRxBytes: 110 })
  await vi.advanceTimersByTimeAsync(1)
  await metrics(session, 7)
  expect(fake.read).toHaveBeenCalledTimes(2)
  expect(metricsHistory(session, 7).samples[1].netRxBps).toBe(20)
})

it('同一连接的两个终端和两次短连接互相隔离', async () => {
  await open()
  await open()
  await readConnectionMetrics('h', 'r1')
  await readConnectionMetrics('h', 'r1')
  expect(fake.read).toHaveBeenCalledTimes(4)
  expect(fake.close).toHaveBeenCalledTimes(2)
})

it('过期后读取失败不能兜底旧值，下一次可重试', async () => {
  const session = await open()
  await metrics(session, 7)
  vi.setSystemTime(6000)
  fake.read.mockRejectedValueOnce(new Error('offline'))
  await expect(metrics(session, 7)).rejects.toThrow('offline')
  expect(metricsHistory(session, 7).samples).toHaveLength(1)
  expect(metricsHistory(session, 7).stale).toBe(true)
  fake.read.mockResolvedValueOnce({ ...sample, load1: 0 })
  expect(await metrics(session, 7)).toMatchObject({ load1: 0 })
  expect(metricsHistory(session, 7).samples).toHaveLength(2)
  expect(metricsHistory(session, 7).stale).toBe(false)
})

it('断开后丢弃迟到的结果，并停止轮询', async () => {
  let finish!: (result: typeof sample) => void
  fake.read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const session = await open()
  const pending = metrics(session, 7)
  await disconnect(session, 7)
  finish(sample)
  await expect(pending).rejects.toThrow('断开')
  expect(() => metricsHistory(session, 7)).toThrow('断开')
  await vi.advanceTimersByTimeAsync(10000)
  expect(fake.read).toHaveBeenCalledTimes(1)
})

it('短连接发现修订不一致时，不读取密钥、不建立连接', async () => {
  await expect(readConnectionMetrics('h', 'r0')).rejects.toThrow('连接已更新')
  expect(fake.secret).not.toHaveBeenCalled()
  expect(fake.connect).not.toHaveBeenCalled()
})

it('长时间没有新读数时保留趋势，但不作为当前值', async () => {
  const session = await open()
  await metrics(session, 7)
  vi.setSystemTime(11000)
  expect(metricsHistory(session, 7).stale).toBe(true)
  expect(metricsHistory(session, 7).samples).toHaveLength(1)
  vi.setSystemTime(0)
  expect(metricsHistory(session, 7).stale).toBe(true)
})
