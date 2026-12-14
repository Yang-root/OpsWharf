import { app, Menu, nativeImage, Tray, type IpcMain } from 'electron'
import { join } from 'node:path'
import { readJsonFile, writeJsonFile } from '../models/json-file'
import { readScheduledTasks } from '../models/scheduled-task.repository'
import { detectGap } from '../services/worker.model'
import type { WorkerStatus } from '../../shared/api'

let tray: Tray | undefined
let timer: NodeJS.Timeout | undefined
const state: WorkerStatus = { enabled: false, heartbeat: '' }

export function workerActive() { return !!tray }

function createTray(open: () => void) {
  const pixels = Buffer.alloc(32 * 32 * 4)
  for (let y = 2; y < 30; y++) {
    for (let x = 2; x < 30; x++) {
      const mark = (x < 16 && Math.abs(Math.abs(y - 16) - (15 - x)) <= 1 && x >= 8) ||
        (x >= 16 && x <= 24 && y >= 21 && y <= 23)
      pixels.writeUInt32LE(mark ? 0xffffffff : 0xff4f46e5, (y * 32 + x) * 4)
    }
  }
  const icon = new Tray(nativeImage.createFromBitmap(pixels, { width: 32, height: 32 }))
  icon.setToolTip('OpsWharf · 后台调度已开启')
  icon.on('click', open)
  icon.setContextMenu(Menu.buildFromTemplate([
    { label: '打开工作台', click: open },
    { label: '退出并停止调度', click: () => app.quit() }
  ]))
  return icon
}

export async function registerWorkerController(ipc: IpcMain, open: () => void) {
  const path = join(app.getPath('userData'), 'worker.json')
  try {
    const stored = await readJsonFile<WorkerStatus>(path, state)
    if (typeof stored.enabled !== 'boolean' || typeof stored.heartbeat !== 'string') throw new Error()
    if (stored.enabled) tray = createTray(open)
    state.enabled = stored.enabled
    state.heartbeat = stored.heartbeat
    if (stored.gap && Array.isArray(stored.gap.pending)) state.gap = stored.gap
  } catch { state.error = '后台配置读取失败，请检查本地 worker.json 或托盘支持' }

  let queue: Promise<unknown> = Promise.resolve()
  const update = (enabled?: boolean) => {
    const next = queue.then(async () => {
      if (state.error && enabled === undefined) return
      const now = new Date()
      if (now.getTime() - Date.parse(state.heartbeat) >= 60000) {
        state.gap = detectGap(state.heartbeat, now, await readScheduledTasks())
      }
      const candidate = { ...state, enabled: enabled ?? state.enabled, heartbeat: now.toISOString(), error: undefined }
      const newTray = candidate.enabled && !tray ? createTray(open) : undefined
      try { await writeJsonFile(path, candidate) }
      catch (e) { newTray?.destroy(); throw e }
      Object.assign(state, candidate)
      if (!state.enabled) tray?.destroy()
      tray = state.enabled ? newTray ?? tray : undefined
    })
    queue = next.catch(() => { state.error = '心跳或配置保存失败，请检查本地存储并重新设置' })
    return next
  }
  await update().catch(() => {})
  timer = setInterval(() => void update().catch(() => {}), 30000)
  ipc.handle('worker:status', () => state)
  ipc.handle('worker:configure', async (_, enabled: unknown) => {
    if (typeof enabled !== 'boolean') throw new Error('无效的后台设置')
    await update(enabled)
    return state
  })
}

export function stopWorker() {
  clearInterval(timer)
  tray?.destroy()
  tray = undefined
}
