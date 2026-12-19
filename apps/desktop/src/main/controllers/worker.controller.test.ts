import { it, expect, vi, afterEach } from 'vitest'
import type { IpcMain } from 'electron'
import { registerWorkerController, stopWorker, handoffEnabled } from './worker.controller'
import { recoverScheduledGap } from '../services/scheduler.service'
import { writeJsonFile } from '../models/json-file'

const login = vi.hoisted(() => ({ enabled: false, independent: false, set: vi.fn() }))
vi.mock('electron', () => ({
  app: {
    getPath: () => '.', getAppPath: () => '.', isPackaged: true,
    getLoginItemSettings: () => ({ openAtLogin: login.enabled }),
    setLoginItemSettings: (settings: { openAtLogin: boolean }) => {
      login.set(settings)
      login.enabled = settings.openAtLogin
    }
  },
  Tray: class { setToolTip() {} on() {} setContextMenu() {} destroy() {} },
  Menu: { buildFromTemplate: vi.fn() }
}))
vi.mock('../models/json-file', () => ({
  readJsonFile: async (path: string) => path.endsWith('inspection-node.json') ?
    { version: 1, enabled: login.independent } : path.endsWith('inspection-node-history.json') ?
      { events: [], heartbeat: '' } : { enabled: false, heartbeat: '2026-01-01T00:00:00Z' },
  writeJsonFile: vi.fn(async (path: string, value: { enabled: boolean }) => {
    if (path.endsWith('inspection-node.json')) login.independent = value.enabled
  })
}))
vi.mock('../models/scheduled-task.repository', () => ({
  readScheduledTasks: async () => [{ name: '巡检', enabled: true, updatedAt: '2025-12-01', cron: '* * * * *' }]
}))
vi.mock('../services/scheduler.service', () => ({ recoverScheduledGap: vi.fn(async () => ['巡检']) }))

afterEach(() => { stopWorker(); vi.useRealTimers() })

it('等待调度器就绪再补检，临时存储错误恢复后继续心跳，登录启动需用户显式开启', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-01-01T00:04:12Z'))
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const ipc = { handle: (key: string, fn: (...args: unknown[]) => unknown) => handlers.set(key, fn) }
  const ready = await registerWorkerController(ipc as unknown as IpcMain, vi.fn())
  expect(recoverScheduledGap).not.toHaveBeenCalled()
  ready()
  expect(recoverScheduledGap).toHaveBeenCalledTimes(1)
  expect(login.set).not.toHaveBeenCalled()
  const status = handlers.get('worker:status')!
  vi.mocked(writeJsonFile).mockRejectedValueOnce(new Error('busy'))
  await vi.advanceTimersByTimeAsync(30000)
  expect(status()).toHaveProperty('error', expect.stringContaining('心跳'))
  await vi.advanceTimersByTimeAsync(30000)
  expect(status()).toMatchObject({ error: undefined, heartbeat: '2026-01-01T00:05:12.000Z' })
  const startup = handlers.get('worker:login')!
  const configure = handlers.get('worker:configure')!
  if (process.platform !== 'win32') {
    expect(() => startup(null, true)).toThrow('不支持')
    return
  }
  expect(() => startup(null, true)).toThrow('托盘')
  await configure(null, true)
  startup(null, true)
  expect(login.set).toHaveBeenCalledWith({ openAtLogin: true, args: ['--worker'], path: process.execPath })
  await expect(configure(null, false)).rejects.toThrow('登录启动')
  startup(null, false)
  await configure(null, false)
  expect(login.enabled).toBe(false)
  const independent = handlers.get('worker:independent')!
  expect(await handoffEnabled()).toBe(false)
  await expect(independent(null, 'true')).rejects.toThrow('设置无效')
  await independent(null, true)
  expect(await handoffEnabled()).toBe(true)
  await expect(configure(null, true)).rejects.toThrow('独立巡检')
  await independent(null, false)
  expect(await handoffEnabled()).toBe(false)
  await configure(null, true)
  await expect(independent(null, true)).rejects.toThrow('托盘')
  await configure(null, false)
})
