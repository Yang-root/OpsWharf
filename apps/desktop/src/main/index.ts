import { registerWorkerController, stopWorker, workerActive } from './controllers/worker.controller'
import { registerMaintenanceController } from './controllers/maintenance.controller'
import { registerInsightsController } from './controllers/insights.controller'
import { registerInfraController } from './controllers/infra.controller'
import { app, BrowserWindow, ipcMain } from 'electron'
import { join } from 'node:path'
import { aiEngine } from './ai/engine'
import { registerAiController } from './controllers/ai.controller'
import { probeImageInput } from './ai/probe-image'
import { registerAlertController } from './controllers/alert.controller'
import { registerAttachmentController } from './controllers/attachment.controller'
import { registerAppController } from './controllers/app.controller'
import { registerConnectionController } from './controllers/connection.controller'
import { registerDashboardController } from './controllers/dashboard.controller'
import { registerDiagnosisController } from './controllers/diagnosis.controller'
import { registerDockerController } from './controllers/docker.controller'
import { registerFaultController, shutdownFaultController } from './controllers/fault.controller'
import { registerHandoverController } from './controllers/handover.controller'
import { registerInspectionController } from './controllers/inspection.controller'
import { registerKnowledgeController } from './controllers/knowledge.controller'
import { registerMongodbController } from './controllers/mongodb.controller'
import { registerPostmortemController } from './controllers/postmortem.controller'
import { registerQueryController } from './controllers/query.controller'
import { registerRedisController } from './controllers/redis.controller'
import { registerScheduledController } from './controllers/scheduled.controller'
import { registerScriptController } from './controllers/script.controller'
import { registerServiceController } from './controllers/service.controller'
import { registerRunbookController } from './controllers/runbook.controller'
import { registerReleaseController } from './controllers/release.controller'
import { registerSqlObjectsController } from './controllers/sql-objects.controller'
import { registerSqlOptimizeController } from './controllers/sql-optimize.controller'
import { registerSshController } from './controllers/ssh.controller'
import { registerStorageController } from './controllers/storage.controller'
import { prepareAttachments } from './services/attachment.service'
import { startScheduler, stopScheduler } from './services/scheduler.service'
import {
  applyNavigationGuards,
  appOrigins,
  guardIpc,
  installContentSecurityPolicy,
  isTrustedSenderFrame,
  rendererEntryPath
} from './security'
import { closeAllTunnels, closeTunnelsByOwner } from './services/tunnel.service'

/** 允许的应用源与控制器的 IPC 入口：开发为 dev server，打包为 renderer 文件。 */
const RENDERER_FILE = rendererEntryPath(__dirname)
const APP_ORIGINS = appOrigins(RENDERER_FILE, process.env.ELECTRON_RENDERER_URL)

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 700,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#0e1014',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // 渲染进程进沙箱：preload 只允许用 electron 提供的接口
      sandbox: true,
      webviewTag: false,
      allowRunningInsecureContent: false
    }
  })

  applyNavigationGuards(win, APP_ORIGINS)
  win.once('ready-to-show', () => win.show())

  // 窗口销毁时释放该窗口创建的隧道，避免端口残留
  const ownerId = win.webContents.id
  win.on('closed', () => {
    void closeTunnelsByOwner(ownerId)
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

function openWorkspace(): void {
  const win = BrowserWindow.getAllWindows()[0]
  if (!win) return createWindow()
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

const probe = process.argv.includes('--probe-image-input')
const headless = process.argv.includes('--worker')
const primary = probe || app.requestSingleInstanceLock()
if (!primary) app.quit()
else void app.whenReady().then(async () => {
  // 诊断入口：探测当前模型是否支持图像输入，打一行 JSON 后退出（不建窗口）
  if (probe) {
    const result = await probeImageInput()
    process.stdout.write(`PROBE_RESULT ${JSON.stringify(result)}\n`)
    app.exit(result.ok ? 0 : 1)
    return
  }

  installContentSecurityPolicy()
  // 所有 IPC 统一校验来源：只接受应用主框架的调用
  const ipc = guardIpc(ipcMain, (event) => isTrustedSenderFrame(event, APP_ORIGINS))
  await registerWorkerController(ipc, openWorkspace)
  if (headless && !workerActive()) {
    app.quit()
    return
  }
  app.on('second-instance', (_, argv) => {
    if (!argv.includes('--worker')) openWorkspace()
  })
  registerAppController(ipc)
  registerMaintenanceController(ipc)
  registerInsightsController(ipc)
  registerInfraController(ipc)
  registerAttachmentController(ipc)
  registerConnectionController(ipc)
  registerDashboardController(ipc)
  registerQueryController(ipc)
  registerSqlObjectsController(ipc)
  registerSqlOptimizeController(ipc)
  registerInspectionController(ipc)
  registerHandoverController(ipc)
  registerDiagnosisController(ipc)
  registerScheduledController(ipc)
  registerAlertController(ipc)
  registerRedisController(ipc)
  registerMongodbController(ipc)
  registerSshController(ipc)
  registerStorageController(ipc)
  registerScriptController(ipc)
  registerServiceController(ipc)
  registerRunbookController(ipc)
  registerReleaseController(ipc)
  registerDockerController(ipc)
  registerFaultController(ipc)
  registerPostmortemController(ipc)
  registerKnowledgeController(ipc)
  registerAiController(ipc)
  if (!headless) createWindow()

  void prepareAttachments()
  void startScheduler().catch((error) => {
    console.error('定时任务调度启动失败', error instanceof Error ? error.message : error)
  })

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && !workerActive()) app.quit()
})

let quitting = false
app.on('before-quit', (event) => {
  if (quitting || !primary || probe) return
  event.preventDefault()
  quitting = true
  stopWorker()
  stopScheduler()
  shutdownFaultController()
  void Promise.allSettled([aiEngine.stop(), closeAllTunnels()]).finally(() => app.quit())
})
