import { recoverRunbooks } from './models/runbook.repository'
import { recoverInterruptedLlmDeployments } from './models/llm-deploy.repository'
import { configureScheduledAnalysis } from './services/scheduled-analysis'
import { mkdirSync } from 'node:fs'
import { supportsNode, recordNode } from './models/inspection-node.repository'
import { runInspectionNode, isWorkspaceRequest } from './services/inspection-node'
import { GUARD_FLAG, NODE_FLAG, supervise } from './services/inspection-supervisor'
import { registerWorkerController, stopWorker, workerActive, handoffEnabled } from './controllers/worker.controller'
import { registerMaintenanceController } from './controllers/maintenance.controller'
import { registerInsightsController } from './controllers/insights.controller'
import { registerInfraController } from './controllers/infra.controller'
import { app, BrowserWindow, ipcMain } from 'electron'
import { join } from 'node:path'
import { aiEngine } from './ai/engine'
import { registerAiController } from './controllers/ai.controller'
import { agentTaskService } from './services/agent-task.service'
import { registerAgentTaskController } from './controllers/agent-task.controller'
import { registerActivityController } from './controllers/activity.controller'
import { probeImageInput } from './ai/probe-image'
import { registerIncidentController } from './controllers/incident.controller'
import { stopIncidents } from './services/incident.service'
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
import { registerTaskHistoryController } from './controllers/task-history.controller'
import { registerWorkflowController } from './controllers/workflow.controller'
import { registerRunbookController } from './controllers/runbook.controller'
import { registerReleaseController } from './controllers/release.controller'
import { registerSqlObjectsController } from './controllers/sql-objects.controller'
import { registerSqlOptimizeController } from './controllers/sql-optimize.controller'
import { registerSshController } from './controllers/ssh.controller'
import { registerServerHealthController } from './controllers/server-health.controller'
import { registerStorageController } from './controllers/storage.controller'
import {
  cancelAllServerHealth,
  cancelServerHealthByOwner
} from './services/server-health.service'
import { prepareAttachments } from './services/attachment.service'
import { startScheduler, drainScheduler, saveScheduledTask } from './services/scheduler.service'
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
    icon: join(app.getAppPath(), 'resources', 'icons', process.platform === 'win32' ? 'opswharf.ico' : 'opswharf.512.png'),
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 700,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#f2f0ec',
    // Windows：隐藏系统白色标题栏，内容延伸到顶部；原生最小化/最大化/关闭按钮以浮层形式保留
    ...(process.platform === 'win32'
      ? {
          titleBarStyle: 'hidden' as const,
          titleBarOverlay: { color: '#f2f0ec', symbolColor: '#2f2b26', height: 32 }
        }
      : {}),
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

  // 窗口销毁时释放该窗口创建的隧道与在途服务器健康采集，避免端口与连接残留
  const ownerId = win.webContents.id
  win.on('closed', () => {
    void closeTunnelsByOwner(ownerId)
    cancelServerHealthByOwner(`win:${ownerId}`)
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
const guard = process.argv.includes(GUARD_FLAG)
const node = process.argv.includes(NODE_FLAG)
if (guard || node) {
  // 两种后台角色没有渲染窗口，避免和桌面端争用 GPU 缓存。保留用户凭据目录。
  app.disableHardwareAcceleration()
  app.commandLine.appendSwitch('disable-gpu-shader-disk-cache')
}
if (guard && supportsNode()) {
  // 监督进程不参与巡检或桌面单例竞争，也不能与节点共用 Chromium 缓存。
  const folder = join(app.getPath('userData'), 'inspection-supervisor')
  mkdirSync(folder, { recursive: true })
  app.setPath('sessionData', folder)
}
const primary = probe || guard || app.requestSingleInstanceLock()
if (!primary) app.exit(0)
else void app.whenReady().then(async () => {
  // 诊断入口：探测当前模型是否支持图像输入，打一行 JSON 后退出（不建窗口）
  if (probe) {
    const result = await probeImageInput()
    process.stdout.write(`PROBE_RESULT ${JSON.stringify(result)}\n`)
    app.exit(result.ok ? 0 : 1)
    return
  }

  if (guard || node) {
    if (!supportsNode()) { app.exit(0); return }
    if (guard) {
      try { await supervise() } catch { console.error('独立巡检监督已停止') }
      app.exit(0)
    } else {
      await runInspectionNode()
    }
    return
  }

  installContentSecurityPolicy()
  // 所有 IPC 统一校验来源：只接受应用主框架的调用
  const ipc = guardIpc(ipcMain, (event) => isTrustedSenderFrame(event, APP_ORIGINS))
  const enableRecovery = await registerWorkerController(ipc, openWorkspace)
  if (headless && !workerActive()) {
    app.quit()
    return
  }
  app.on('second-instance', (_, argv) => {
    if (isWorkspaceRequest(argv)) openWorkspace()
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
  registerIncidentController(ipc)
  registerRedisController(ipc)
  registerMongodbController(ipc)
  registerSshController(ipc)
  registerServerHealthController(ipc)
  registerStorageController(ipc)
  registerScriptController(ipc)
  registerServiceController(ipc)
  registerWorkflowController(ipc)
  registerTaskHistoryController(ipc)
  await recoverRunbooks().catch(() => console.error('手册历史恢复失败，请检查本地记录'))
  await recoverInterruptedLlmDeployments().catch(() => console.error('大模型部署历史恢复失败，请检查本地记录'))
  registerRunbookController(ipc)
  registerReleaseController(ipc)
  registerDockerController(ipc)
  registerFaultController(ipc)
  registerPostmortemController(ipc)
  registerKnowledgeController(ipc)
  registerAiController(ipc)
  try {
    agentTaskService.recoverInterruptedTasks()
  } catch {
    console.error('任务记录暂不可用，未恢复中断任务')
  }
  registerAgentTaskController(ipc)
  registerActivityController(ipc) // 欢迎页活跃热力图统计
  if (!headless) createWindow()

  void prepareAttachments()
  aiEngine.saveInspectionPlan = saveScheduledTask
  configureScheduledAnalysis((prompt, ms) => aiEngine.analyze(prompt, ms))
  void startScheduler().then(enableRecovery).catch((error) => {
    console.error('定时任务调度启动失败', error instanceof Error ? error.message : error)
  })

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (!guard && !node && process.platform !== 'darwin' && !workerActive()) app.quit()
})

let quitting = false
app.on('before-quit', (event) => {
  if (quitting || !primary || probe || guard || node) return
  event.preventDefault()
  quitting = true
  stopWorker()
  stopIncidents()
  shutdownFaultController()
  cancelAllServerHealth()
  void Promise.allSettled([drainScheduler(), aiEngine.stop(), closeAllTunnels()]).then(async ([drain]) => {
    if (!headless && await handoffEnabled()) {
      if (drain.status !== 'fulfilled' || !drain.value) await recordNode('drainTimeout').catch(() => {})
      app.relaunch({ args: [GUARD_FLAG] })
    }
  }).catch(() => console.error('无法交接独立巡检，请检查本地配置')).finally(() => app.quit())
})
