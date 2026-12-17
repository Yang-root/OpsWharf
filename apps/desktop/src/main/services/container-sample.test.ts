import { expect, it, vi } from 'vitest'
import { runInspection } from './inspection.service'
import { containerFacts } from '../domain/container-facts'

const mocks = vi.hoisted(() => ({ list: vi.fn(), end: vi.fn() }))
vi.mock('electron', () => ({}))
vi.mock('../models/connection.repository', () => ({
  readConnections: async () => [{ id:'h', type:'ssh', name:'test', updatedAt:'v1' }]
}))
vi.mock('./ssh.service', () => ({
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
