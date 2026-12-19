import { app, Menu, Tray, type IpcMain } from 'electron'
import { join } from 'node:path'
import { readJsonFile, writeJsonFile } from '../models/json-file'
import { readScheduledTasks } from '../models/scheduled-task.repository'
import { recoverScheduledGap } from '../services/scheduler.service'
import { nodeEnabled, nodeStatus, setNodeEnabled, supportsNode } from '../models/inspection-node.repository'
import { detectGap } from '../services/worker.model'
import type { WorkerStatus } from '../../shared/api'

let tray: Tray | undefined
let independent: WorkerStatus['independent']
let settingsQueue = Promise.resolve()
function serializeSetting<T>(operation: () => Promise<T>) {
  const result = settingsQueue.then(operation)
  settingsQueue = result.then(() => undefined, () => undefined)
  return result
}

export async function handoffEnabled() {
  await settingsQueue
  return supportsNode() && !state.enabled && !state.error && independent?.enabled === true && await nodeEnabled()
}
let timer: NodeJS.Timeout | undefined
const state: WorkerStatus = { enabled: false, heartbeat: '' }

export function workerActive() { return !!tray }

function createTray(open: () => void) {
  const icon = new Tray(join(app.getAppPath(), 'resources', 'icons',
    process.platform === 'win32' ? 'opswharf.ico' : 'opswharf.32.png'))
  icon.setToolTip('OpsWharf · 后台调度已开启')
  icon.on('click', open)
  icon.setContextMenu(Menu.buildFromTemplate([
    { label: '打开工作台', click: open },
    { label: '退出并停止调度', click: () => app.quit() }
  ]))
  return icon
}

export async function registerWorkerController(ipc: IpcMain, open: () => void) {
  independent = await nodeStatus()
  let invalidConfig = false
  const path = join(app.getPath('userData'), 'worker.json')
  try {
    const stored = await readJsonFile<WorkerStatus>(path, state)
    if (typeof stored.enabled !== 'boolean' || typeof stored.heartbeat !== 'string') throw new Error()
    if (stored.enabled) tray = createTray(open)
    state.enabled = stored.enabled
    state.heartbeat = stored.heartbeat
    if (stored.gap && Array.isArray(stored.gap.pending)) {
      const { from, until, pending, recovered } = stored.gap
      state.gap = { from, until, pending, recovered: Array.isArray(recovered) ? recovered : [] }
    }
  } catch { invalidConfig = true; state.error = '后台配置读取失败，请检查本地 worker.json 或托盘支持' }

  let ready = false
  let initial: WorkerStatus['gap']
  function recover(gap: NonNullable<WorkerStatus['gap']>) {
    if (!ready) { initial = gap; return }
    void recoverScheduledGap(gap.from, new Date(gap.until)).then(names => {
      if (state.gap === gap) { gap.recovered = names; delete state.recoveryError }
    }).catch(() => { state.recoveryError = '补检遇到错误，请核对巡检历史与本地存储' })
  }
  let queue: Promise<unknown> = Promise.resolve()
  const update = (enabled?: boolean) => {
    const next = queue.then(async () => {
      if (invalidConfig && enabled === undefined) return
      const now = new Date()
      let gap: WorkerStatus['gap']
      if (now.getTime() - Date.parse(state.heartbeat) >= 60000) {
        gap = detectGap(state.heartbeat, now, await readScheduledTasks())
      }
      const candidate = { ...state, ...(gap ? { gap } : {}), enabled: enabled ?? state.enabled, heartbeat: now.toISOString(), error: undefined }
      const newTray = candidate.enabled && !tray ? createTray(open) : undefined
      try { await writeJsonFile(path, candidate) }
      catch (e) { newTray?.destroy(); throw e }
      invalidConfig = false
      Object.assign(state, candidate)
      if (gap?.pending.length) recover(gap)
      if (!state.enabled) tray?.destroy()
      tray = state.enabled ? newTray ?? tray : undefined
    })
    queue = next.catch(() => { state.error = '心跳或配置保存失败，请检查本地存储并重新设置' })
    return next
  }
  await update().catch(() => {})
  timer = setInterval(() => void update().catch(() => {}), 30000)
  const login = { path: process.execPath, args: ['--worker'] }
  const supported = process.platform === 'win32' && app.isPackaged
  const status = (): WorkerStatus => ({
    ...state, independent,
    ...(supported ? { loginStartup: app.getLoginItemSettings(login).openAtLogin } : {})
  })
  ipc.handle('worker:status', status)
  ipc.handle('worker:login', (_, enabled: unknown) => {
    if (!supported || typeof enabled !== 'boolean') throw new Error('当前环境不支持登录启动')
    if (enabled && !workerActive()) throw new Error('请先开启托盘运行')
    app.setLoginItemSettings({ ...login, openAtLogin: enabled })
    const result = status()
    if (result.loginStartup !== enabled) throw new Error('请检查 Windows 启动应用设置')
    return result
  })
  ipc.handle('worker:configure', (_, enabled: unknown) => serializeSetting(async () => {
    if (typeof enabled !== 'boolean') throw new Error('无效的后台设置')
    if (!enabled && status().loginStartup) throw new Error('请先关闭登录启动')
    if (enabled && independent?.enabled) throw new Error('请先关闭独立巡检')
    await update(enabled)
    return status()
  }))
  ipc.handle('worker:independent', (_, enabled: unknown) => serializeSetting(async () => {
    if (!supported || typeof enabled !== 'boolean') throw new Error('独立巡检设置无效')
    if (enabled && (state.enabled || state.error || status().loginStartup || independent?.error)) {
      throw new Error('请检查本地配置并先关闭登录启动与托盘运行')
    }
    await setNodeEnabled(enabled)
    independent = await nodeStatus()
    if (independent.enabled !== enabled) throw new Error('无法核对独立巡检配置')
    return status()
  }))
  return () => {
    ready = true
    if (initial) recover(initial)
  }
}

export function stopWorker() {
  clearInterval(timer)
  tray?.destroy()
  tray = undefined
}
