import { beforeEach, expect, it, vi } from 'vitest'
import type { Client } from 'ssh2'
import type { SshMetrics } from '../../shared/api'
import type { StoredConnection } from '../models/connection.repository'
import { diagnoseCollectedHost, runDiagnosis } from './diagnosis.service'

const mocks = vi.hoisted(() => ({ sample: vi.fn(), logs: vi.fn(), clientLogs: vi.fn(), audit: vi.fn() }))
vi.mock('../models/connection.repository', () => ({
  readConnections: async () => Array.from({ length: 9 }, (_, i) => ({
    id: String(i), name: '节点' + i, type: i === 8 ? 'mysql' : 'ssh', host: 'local', port: 22
  }))
}))
vi.mock('../ai/audit', () => ({ appendAiAudit: mocks.audit, summarizeAuditArgs: vi.fn() }))
vi.mock('./ssh.service', () => ({
  readConnectionMetrics: mocks.sample,
  readConnectionLogTail: mocks.logs,
  readClientLogTail: mocks.clientLogs
}))
vi.mock('./query.service', () => ({}))

const empty: SshMetrics = {
  load1: null, load5: null, load15: null, cpuCount: null, memoryUsed: null, memoryTotal: null,
  diskUsed: null, diskTotal: null, uptimeSeconds: null, netRxBytes: null, netTxBytes: null
}
const healthy = { ...empty, memoryUsed: 50, memoryTotal: 100, diskUsed: 5, diskTotal: 10, load1: 1, cpuCount: 2 }
const run = (...sshConnectionIds: string[]) => runDiagnosis({ playbookId: 'host-group', sshConnectionIds })
beforeEach(() => vi.resetAllMocks())

it('先校验全组，后续目标无效时不连接首台', async () => {
  await expect(run('1', '8')).rejects.toThrow('SSH')
  await expect(run('1', 'unknown')).rejects.toThrow('不存在')
  expect(mocks.sample).not.toHaveBeenCalled()
})

it('八台乱序返回，峰值两台，按输入排序并逐台审计', async () => {
  let active = 0
  let peak = 0
  const order: string[] = []
  mocks.sample.mockImplementation(async (id: string) => {
    peak = Math.max(peak, ++active)
    if (id === '7') await new Promise(resolve => setTimeout(resolve, 10))
    order.push(id)
    active--
    return healthy
  })
  const ids = ['7', '5', '3', '1', '2', '6', '4', '0']
  const counts: number[] = []
  const report = await runDiagnosis({ playbookId: 'host-group', sshConnectionIds: ids },
    p => counts.push(p.processed))
  expect(counts).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8])
  expect(peak).toBe(2)
  expect(order[0]).toBe('5')
  expect(report.steps.map(step => step.connectionId)).toEqual(ids)
  expect(report.scopeConnectionIds).toEqual(ids)
  expect(report.targets.map(t => t.connectionId)).toEqual(ids)
  expect(report.findings).toEqual([])
  expect(mocks.sample).toHaveBeenCalledTimes(8)
  expect(mocks.audit.mock.calls.map(([entry]) => entry.connectionId).sort()).toEqual([...ids].sort())
})

it('按阈值合并共同异常，区分缺失和失败，保留可核对的证据', async () => {
  mocks.sample.mockResolvedValueOnce({ ...healthy, memoryUsed: 80, load1: 2 })
    .mockResolvedValueOnce({ ...empty, memoryUsed: 90, memoryTotal: 100 })
    .mockRejectedValueOnce(new Error('secret-message'))
  const result = await run('0', '1', '2')
  expect(result.conclusion).toContain('内存使用率多台超限')
  expect(result.conclusion).toContain('每核负载单台超限')
  expect(result.conclusion).toContain('部分缺失 1 台，失败 1 台')
  expect(result.steps.map(s => s.status)).toEqual(['warn', 'warn', 'error'])
  expect(result.findings).toHaveLength(3)
  expect(result.findings[0].severity).toBe('critical')
  expect(result.findings[0].evidenceStepIds).toEqual([result.steps[1].id])
  expect(JSON.stringify([result, mocks.audit.mock.calls])).not.toContain('secret-message')
})

it('缺失全部可比信号时不能输出健康结论', async () => {
  mocks.sample.mockResolvedValue({ ...empty, uptimeSeconds: 60 })
  const report = await run('0', '1')
  expect(report.conclusion).toContain('全部主机采集失败')
  expect(report.steps.every(step => step.status === 'error')).toBe(true)
})

it('单机诊断按步骤推进，日志失败与未取到日志分别记录，进度不传证据', async () => {
  mocks.sample.mockResolvedValueOnce(healthy)
  mocks.logs.mockRejectedValueOnce(new Error('private-log')).mockResolvedValueOnce({ lines: [] })
  const updates = vi.fn()
  const result = await runDiagnosis({ playbookId: 'host-resource', sshConnectionId: '1' }, updates)
  expect(result.steps.map(step => step.status)).toEqual(['ok', 'error', 'warn'])
  expect(updates.mock.calls.map(([p]) => p.processed)).toEqual([0, 1, 2, 3])
  expect(updates).toHaveBeenLastCalledWith(expect.objectContaining({ total: 3, failed: 1, warnings: 1 }))
  expect(JSON.stringify(updates.mock.calls)).not.toContain('private-log')
})

const hostConnection: StoredConnection = {
  id: 'conn-1', name: '节点', type: 'ssh', host: 'local', port: 22,
  username: 'ops', database: '', env: 'test', readonly: true,
  createdAt: '2026-01-01T00:00:00.000Z', updatedAt: 'v1'
}

it('087 故障剧本复用传入的客户端和指标，不重新连接或补采', async () => {
  const client = { end: vi.fn() } as unknown as Client
  mocks.clientLogs.mockResolvedValueOnce({
    lines: ['2026-01-01T00:00:00Z ERROR disk full'], totalLines: 1, truncated: false
  }).mockResolvedValueOnce({ lines: [], totalLines: 0, truncated: false })
  const report = await diagnoseCollectedHost(hostConnection, client, healthy)
  expect(mocks.sample).not.toHaveBeenCalled()
  expect(mocks.logs).not.toHaveBeenCalled()
  expect(mocks.clientLogs.mock.calls).toEqual([[client, 'system'], [client, 'auth']])
  expect(report.playbookId).toBe('host-resource')
  expect(report.steps.map(step => step.id)).toEqual(['ssh-metrics', 'ssh-log-system', 'ssh-log-auth'])
  expect(report.steps.map(step => step.status)).toEqual(['ok', 'warn', 'warn'])
  expect(report.steps[0].evidence).toEqual({ kind: 'metrics', metrics: healthy })
  expect(report.scopeConnectionIds).toEqual(['conn-1'])
})

it('087 指标缺失不补采，日志步骤仍使用同一客户端读取', async () => {
  const client = { end: vi.fn() } as unknown as Client
  mocks.clientLogs.mockResolvedValue({ lines: [], totalLines: 0, truncated: false })
  const report = await diagnoseCollectedHost(hostConnection, client, null)
  expect(mocks.sample).not.toHaveBeenCalled()
  expect(mocks.clientLogs).toHaveBeenCalledTimes(2)
  expect(report.steps.map(step => step.status)).toEqual(['error', 'warn', 'warn'])
  expect(report.steps[0]).toMatchObject({ summary: '执行失败', error: '本次取证未取得主机指标' })
  expect(report.conclusion).toContain('未能采集')
})

it('087 单步日志读取失败不阻断后续步骤', async () => {
  const client = { end: vi.fn() } as unknown as Client
  mocks.clientLogs.mockRejectedValueOnce(new Error('private-log'))
    .mockResolvedValueOnce({ lines: ['Failed password for root'], totalLines: 1, truncated: false })
  const report = await diagnoseCollectedHost(hostConnection, client, healthy)
  expect(report.steps.map(step => step.status)).toEqual(['ok', 'error', 'warn'])
  expect(report.steps[1].summary).toBe('执行失败')
  expect(mocks.clientLogs.mock.calls[1][0]).toBe(client)
})
