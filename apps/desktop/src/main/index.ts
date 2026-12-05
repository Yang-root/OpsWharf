import { app, BrowserWindow, ipcMain } from 'electron'
import { join } from 'node:path'
import { aiEngine } from './ai/engine'
import { registerAiController } from './controllers/ai.controller'
import { registerAlertController } from './controllers/alert.controller'
import { registerAppController } from './controllers/app.controller'
import { registerConnectionController } from './controllers/connection.controller'
import { registerDashboardController } from './controllers/dashboard.controller'
import { registerDiagnosisController } from './controllers/diagnosis.controller'
import { registerInspectionController } from './controllers/inspection.controller'
import { registerMongodbController } from './controllers/mongodb.controller'
import { registerQueryController } from './controllers/query.controller'
import { registerRedisController } from './controllers/redis.controller'
import { registerScheduledController } from './controllers/scheduled.controller'
import { registerSqlObjectsController } from './controllers/sql-objects.controller'
import { registerSqlOptimizeController } from './controllers/sql-optimize.controller'
import { registerSshController } from './controllers/ssh.controller'
import { startScheduler, stopScheduler } from './services/scheduler.service'
import { closeAllTunnels, closeTunnelsByOwner } from './services/tunnel.service'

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
      sandbox: false
    }
  })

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

void app.whenReady().then(() => {
  registerAppController(ipcMain)
  registerConnectionController(ipcMain)
  registerDashboardController(ipcMain)
  registerQueryController(ipcMain)
  registerSqlObjectsController(ipcMain)
  registerSqlOptimizeController(ipcMain)
  registerInspectionController(ipcMain)
  registerDiagnosisController(ipcMain)
  registerScheduledController(ipcMain)
  registerAlertController(ipcMain)
  registerRedisController(ipcMain)
  registerMongodbController(ipcMain)
  registerSshController(ipcMain)
  registerAiController(ipcMain)
  createWindow()

  void startScheduler().catch((error) => {
    console.error('定时任务调度启动失败', error instanceof Error ? error.message : error)
  })

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

let quitting = false
app.on('before-quit', (event) => {
  if (quitting) return
  event.preventDefault()
  quitting = true
  stopScheduler()
  void Promise.allSettled([aiEngine.stop(), closeAllTunnels()]).finally(() => app.quit())
})
