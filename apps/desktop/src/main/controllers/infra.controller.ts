import { app, dialog, type IpcMain } from 'electron'
import { join } from 'node:path'
import { readJsonFile, writeJsonFile } from '../models/json-file'
import { createInfraService } from '../services/infra.service'
import { readTargets } from '../services/infra.model'
import type { InfraJob } from '../../shared/infra'

export function registerInfraController(ipc: IpcMain) {
  const history = join(app.getPath('userData'), 'infra-history.json')
  const service = createInfraService({
    targets: () => readTargets(process.env),
    load: () => readJsonFile<InfraJob[]>(history, []),
    save: (jobs) => writeJsonFile(history, jobs),
    async approve(message, detail) {
      const result = await dialog.showMessageBox({
        type: 'warning', title: 'OpsWharf · 核对基础设施操作', message, detail,
        buttons: ['取消', '确认执行'], defaultId: 0, cancelId: 0, noLink: true
      })
      return result.response === 1
    },
    async chooseUpload() {
      const result = await dialog.showOpenDialog({
        title: '选择制品 · 最多 10 个文件，单个不超过 4 GiB', properties: ['openFile', 'multiSelections']
      })
      return result.canceled ? [] : result.filePaths
    },
    async chooseDownload() {
      const result = await dialog.showSaveDialog({ title: '下载到新文件 · 不覆盖原有文件', defaultPath: 'artifact.bin' })
      return result.canceled ? undefined : result.filePath
    }
  })
  ipc.handle('infra:profiles', () => service.profiles())
  ipc.handle('infra:jobs', () => service.jobs())
  ipc.handle('infra:read', (_event, input) => service.read(input))
  ipc.handle('infra:act', (_event, input) => service.act(input))
}
