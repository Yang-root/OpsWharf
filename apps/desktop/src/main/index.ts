import { app, BrowserWindow, ipcMain } from 'electron'
import { join } from 'node:path'
import { aiEngine } from './ai/engine'
import { registerAiController } from './controllers/ai.controller'
import { registerAppController } from './controllers/app.controller'
import { registerConnectionController } from './controllers/connection.controller'
import { registerQueryController } from './controllers/query.controller'
import { registerRedisController } from './controllers/redis.controller'
import { registerSshController } from './controllers/ssh.controller'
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
  registerQueryController(ipcMain)
  registerRedisController(ipcMain)
  registerSshController(ipcMain)
  registerAiController(ipcMain)
  createWindow()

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
  void Promise.allSettled([aiEngine.stop(), closeAllTunnels()]).finally(() => app.quit())
})
