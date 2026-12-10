import { BrowserWindow, type IpcMain } from 'electron'
import type {
  ComposeDeployInput,
  DeployComposeVersionInput,
  DeployExecuteInput,
  DeployQueryInput,
  DockerActionExecuteInput,
  DockerActionPrepareInput,
  DockerLogsInput,
  DockerOverviewInput
} from '../../shared/api'
import {
  executeDockerAction,
  getDockerLogs,
  getDockerOverview,
  prepareDockerAction
} from '../services/docker.service'
import {
  cancelDeploy,
  executeDeploy,
  getDeployComposeVersion,
  getDeployDetail,
  initializeDeployService,
  listDeploySummaries,
  prepareDeploy,
  setDeployEventSink
} from '../services/deploy.service'

/** 部署 ID 只接受非空字符串；其余参数由 service 层统一校验。 */
function assertDeployId(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error('部署 ID 不能为空')
  return value.trim()
}

export function registerDockerController(ipc: IpcMain): void {
  // 部署输出与步骤状态是流式的，广播到所有应用窗口
  setDeployEventSink((event) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send('deploy:event', event)
    }
  })

  ipc.handle('docker:overview', (_event, input: DockerOverviewInput) =>
    getDockerOverview(input)
  )
  ipc.handle('docker:logs', (_event, input: DockerLogsInput) => getDockerLogs(input))
  ipc.handle('docker:prepareAction', (_event, input: DockerActionPrepareInput) =>
    prepareDockerAction(input)
  )
  ipc.handle('docker:executeAction', (_event, input: DockerActionExecuteInput) =>
    executeDockerAction(input)
  )

  ipc.handle('deploy:prepare', (_event, input: ComposeDeployInput) => prepareDeploy(input))
  ipc.handle('deploy:execute', (_event, input: DeployExecuteInput) => executeDeploy(input))
  ipc.handle('deploy:cancel', (_event, deployId: unknown) => cancelDeploy(assertDeployId(deployId)))
  ipc.handle('deploy:list', (_event, input?: DeployQueryInput) =>
    listDeploySummaries(input)
  )
  ipc.handle('deploy:detail', (_event, deployId: unknown) =>
    getDeployDetail(assertDeployId(deployId))
  )
  ipc.handle('deploy:composeVersion', (_event, input: DeployComposeVersionInput) =>
    getDeployComposeVersion(input)
  )

  // 启动恢复：running → interrupted，不自动续跑
  void initializeDeployService().catch((error) => {
    console.error('部署历史恢复失败', error instanceof Error ? error.message : error)
  })
}
