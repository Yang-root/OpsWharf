import { expect, it, vi } from 'vitest'
import { runInspection, exportInspectionReport } from './inspection.service'
import { containerFacts } from '../domain/container-facts'

const mocks = vi.hoisted(() => ({ list: vi.fn(), end: vi.fn(), metrics: vi.fn(), write: vi.fn() }))
vi.mock('node:fs/promises', () => ({ writeFile: mocks.write }))
vi.mock('electron', () => ({
  BrowserWindow: { getFocusedWindow: () => null },
  dialog: { showSaveDialog: async () => ({ filePath: 'mock.md' }) }
}))
vi.mock('../models/connection.repository', () => ({
  readConnections: async () => [{ id:'h', type:'ssh', name:'test', updatedAt:'v1' }]
}))
vi.mock('./ssh.service', () => ({
  readConnectionMetrics: mocks.metrics,
  resolveSshTarget: async () => ({target:{}, connection:{updatedAt:'v1'}})
}))
vi.mock('../connectors/ssh.connector', () => ({connectSshClient: async () => ({end:mocks.end})}))
vi.mock('../connectors/docker.connector', () => ({listDockerContainers:mocks.list}))
vi.mock('./query.service', () => ({}))
vi.mock('./redis.service', () => ({}))

it('只采集一次，保留采样时间、修订与证据缺口', async () => {
  mocks.list.mockResolvedValueOnce([{state:'running', health:'none'}]).mockResolvedValueOnce([])
    .mockRejectedValueOnce(new Error('模拟采集失败'))
  const collect = async () => (await runInspection({templateId:'ssh-docker-health',connectionIds:['h','h']})).items[0]
  const item = await collect()
  expect(item.containerSample).toMatchObject({source:'docker-ps',targetRevision:'v1',missing:'缺少明确健康检查结果'})
  expect(Date.parse(item.containerSample!.collectedAt)).toBeGreaterThan(0)
  expect(mocks.list).toHaveBeenCalledTimes(1)
  expect((await collect()).containerSample?.missing).toBe('未发现容器')
  expect(await collect()).toMatchObject({ok:false,containerSample:{missing:'采集失败'}})
  expect(mocks.end).toHaveBeenCalledTimes(3)
})

it('正常退出不计为健康，未知退出码保留缺口，非零退出告警', () => {
  expect(containerFacts({state:'exited',status:'Exited (0) 4m ago'}))
    .toMatchObject({completed:true,healthy:false,abnormal:false})
  expect(containerFacts({state:'exited'}).missing).toBe('退出码未知')
  expect(containerFacts({state:'exited',exitCode:2,status:'Exited (0)'}).abnormal).toBe(true)
})

it('主机报告显示采样来源、连接修订和缺失项，失败时不附加旧数据', async () => {
  mocks.metrics.mockResolvedValueOnce({ load1: 1, cpuCount: 2, memoryUsed: 0, memoryTotal: 1024 })
    .mockRejectedValueOnce(new Error('模拟失败'))
  const input = { templateId: 'ssh-host-metrics', connectionIds: ['h'] }
  const notify = vi.fn()
  const report = await runInspection(input, undefined, notify)
  expect(notify).toHaveBeenNthCalledWith(1, expect.objectContaining({ processed: 0, total: 1 }))
  expect(notify).toHaveBeenLastCalledWith(expect.objectContaining({ processed: 1, failed: 0 }))
  expect(mocks.metrics).toHaveBeenCalledWith('h', 'v1')
  expect(report.items[0].containerSample).toBeUndefined()
  await exportInspectionReport({ defaultName: 'host', format: 'markdown', report })
  const markdown = mocks.write.mock.calls[0][1]
  expect(markdown).toContain('SSH 主机采样')
  expect(markdown).toContain('连接修订 v1')
  expect(markdown).toContain('缺少有效指标：磁盘使用率')
  expect(markdown).toContain('0 B / 1.0 KB（0.0%）')
  const failed = (await runInspection(input, undefined, notify)).items[0]
  expect(notify).toHaveBeenLastCalledWith(expect.objectContaining({ processed: 1, failed: 1 }))
  expect(failed).toMatchObject({ ok: false, hostSample: { missing: '采集失败' } })
  expect(failed.metrics).toBeUndefined()
})
