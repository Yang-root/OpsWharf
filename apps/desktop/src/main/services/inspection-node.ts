import { app, Menu, powerMonitor, Tray } from 'electron'
import { join } from 'node:path'
import type { WorkerStatus, NodeEvent } from '../../shared/api'
import { readJsonFile, writeJsonFile } from '../models/json-file'
import { nodeEnabled, recordNode, setNodeEnabled } from '../models/inspection-node.repository'
import { readScheduledTasks } from '../models/scheduled-task.repository'
import { drainScheduler, recoverScheduledGap, startScheduler } from './scheduler.service'
import { detectGap } from './worker.model'
import { GUARD_FLAG, NODE_FLAG } from './inspection-supervisor'

export function isWorkspaceRequest(argv: string[]) {
  return ![NODE_FLAG, GUARD_FLAG, '--worker', '--probe-image-input'].some(flag => argv.includes(flag))
}

export async function runInspectionNode() {
  let tray: Tray | undefined
  let timer: NodeJS.Timeout | undefined
  let stopping = false
  let ready = false
  let request: { open: boolean; disable: boolean } | undefined
  let pending = Promise.resolve()
  const path = join(app.getPath('userData'), 'worker.json')
  const log = (kind: NodeEvent) => {
    void recordNode(kind).catch(() => console.error('巡检节点日志写入失败'))
  }

  async function close(open: boolean, disable: boolean) {
    if (!ready) {
      if (!request?.disable) request = { open, disable }
      return
    }
    if (stopping) return
    stopping = true
    if (disable) {
      try { await setNodeEnabled(false) }
      catch { tray?.setToolTip('停止失败，请打开工作台检查独立巡检设置'); stopping = false; return }
    }
    clearInterval(timer)
    powerMonitor.removeListener('resume', resume)
    const drained = await drainScheduler()
    await pending
    if (!drained) log('drainTimeout')
    await recordNode(open ? 'desktop' : 'stopped').catch(() => {})
    tray?.destroy()
    if (open) app.relaunch({ args: [] })
    app.exit(0)
  }
  function resume() {
    if (stopping) return
    log('resumed')
    tick()
  }
  function tick() {
    pending = pending.then(async () => {
      if (stopping) return
      if (!await nodeEnabled()) { void close(false, false); return }
      const state = await readJsonFile<WorkerStatus>(path, { enabled: false, heartbeat: '' })
      if (state.enabled !== false || typeof state.heartbeat !== 'string') throw new Error('心跳配置无效')
      const now = new Date()
      const gap = now.getTime() - Date.parse(state.heartbeat) >= 60000
        ? detectGap(state.heartbeat, now, await readScheduledTasks()) : undefined
      await writeJsonFile(path, { ...state, heartbeat: now.toISOString(), ...(gap ? { gap } : {}) })
      await recordNode(gap ? 'gap' : undefined, true)
      if (gap?.pending.length && !stopping) {
        void recoverScheduledGap(gap.from, now).then(async recovered => {
          if (stopping) return
          pending = pending.then(async () => {
            const current = await readJsonFile<WorkerStatus>(path, state)
            if (current.gap?.until === gap.until) {
              current.gap.recovered = recovered
              await writeJsonFile(path, current)
            }
          }).catch(() => log('storageError'))
        }).catch(() => log('storageError'))
      }
    }).catch(() => {
      log('storageError')
      void close(false, false)
    })
    return pending
  }

  app.on('second-instance', (_, argv) => {
    if (isWorkspaceRequest(argv)) void close(true, false)
  })
  app.on('before-quit', event => {
    event.preventDefault()
    void close(false, false)
  })
  try {
    if (!await nodeEnabled()) { app.exit(0); return }
    const state = await readJsonFile<WorkerStatus>(path, { enabled: false, heartbeat: '' })
    if (state.enabled !== false || typeof state.heartbeat !== 'string') { app.exit(0); return }
    tray = new Tray(join(app.getAppPath(), 'resources', 'icons', 'opswharf.ico'))
    tray.setToolTip('OpsWharf · 独立只读巡检')
    tray.on('click', () => { void close(true, false) })
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: '打开工作台', click: () => { void close(true, false) } },
      { label: '停止并关闭独立巡检', click: () => { void close(false, true) } }
    ]))
    await startScheduler(log)
    await recordNode(process.argv.includes('--attempt=0') ? 'started' : 'restarted')
    ready = true
    if (request) { await close(request.open, request.disable); return }
    powerMonitor.on('resume', resume)
    timer = setInterval(tick, 30000)
    await tick()
  } catch {
    await recordNode('startupError').catch(() => {})
    tray?.destroy()
    app.exit(1)
  }
}
