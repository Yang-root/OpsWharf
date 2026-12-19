import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { nodeEnabled, nodeStatus, recordNode, setNodeEnabled } from './inspection-node.repository'
import { supervise } from '../services/inspection-supervisor'

let dir: string
vi.mock('electron', () => ({ app: { isPackaged: true, getPath: () => dir } }))
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'ops066-')) })
afterEach(async () => { await rm(dir, { recursive: true, force: true }) })
const enable = () => writeFile(join(dir, 'inspection-node.json'), JSON.stringify({ version: 1, enabled: true }))

it('无授权和损坏配置都不得启动', async () => {
  const launch = vi.fn()
  expect(await nodeEnabled()).toBe(false)
  await supervise(launch)
  await writeFile(join(dir, 'inspection-node.json'), '{"version":1,"enabled":"true"}')
  await expect(supervise(launch)).rejects.toThrow()
  expect(launch).not.toHaveBeenCalled()
  expect(await nodeStatus()).toMatchObject({ enabled: false, error: expect.any(String) })
})

it('日志和授权分别保存，丢弃非固定事件与任意字段，只保留最近一百条', async () => {
  await enable()
  const at = new Date().toISOString()
  const events = Array.from({ length: 110 }, () => ({ at, kind: 'success', error: 'SECRET' }))
  await writeFile(join(dir, 'inspection-node-history.json'), JSON.stringify({
    heartbeat: 'SECRET', events: [{ at, kind: 'SECRET' }, ...events]
  }))
  await Promise.all([recordNode('started', true), recordNode('retry')])
  const status = await nodeStatus()
  expect(status.events).toHaveLength(100)
  expect(status.events.slice(0, 2).map(e => e.kind)).toEqual(['retry', 'started'])
  expect(status.enabled).toBe(true)
  expect(status.heartbeat).toBeTruthy()
  expect(JSON.stringify(status)).not.toContain('SECRET')
  if (process.platform === 'win32') {
    await setNodeEnabled(false)
    expect(await nodeEnabled()).toBe(false)
  }
})

it('异常退出最多三次退避，超过上限后停止', async () => {
  await enable()
  const launch = vi.fn(async (_attempt: number) => false)
  const delays: number[] = []
  await supervise(launch, async ms => { delays.push(ms) })
  expect(delays).toEqual([2000, 5000, 15000])
  expect(launch.mock.calls.flat()).toEqual([0, 1, 2, 3])
  expect((await nodeStatus()).events[0].kind).toBe('exhausted')
})

it('正常关闭、交还桌面或退避期间撤权不再拉起', async () => {
  await enable()
  const launch = vi.fn(async () => true)
  await supervise(launch)
  expect(launch).toHaveBeenCalledTimes(1)
  launch.mockResolvedValue(false)
  await supervise(launch, async () => {
    await writeFile(join(dir, 'inspection-node.json'), '{"version":1,"enabled":false}')
  })
  expect(launch).toHaveBeenCalledTimes(2)
})
