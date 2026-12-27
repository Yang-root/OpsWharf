import { app, dialog, type IpcMain } from 'electron'
import { join } from 'node:path'
import { readJsonFile, writeJsonFile } from '../models/json-file'
import { registerInfraService } from '../services/infra.service'
import { infraTargets, infraRunner } from '../services/k8s-graph-targets'
import { registerGraph } from './k8s-graph.controller'
import type { InfraJob, KubeRequest, KubeResult } from '../../shared/infra'
import { kubeRequest } from '../services/kube.service'
import { appendAiAudit } from '../ai/audit'

export function registerInfraController(ipc: IpcMain) {
  registerGraph(ipc)
  const history = join(app.getPath('userData'), 'infra-history.json')
  const service = registerInfraService({
    targets: infraTargets,
    runner: infraRunner,
    load: () => readJsonFile<InfraJob[]>(history, []),
    save: (jobs) => writeJsonFile(history, jobs),
    async approve(message, detail) {
      const result = await dialog.showMessageBox({
        type: 'warning', title: 'OpsWharf · 核对基础设施操作', message, detail,
        buttons: ['取消', '确认执行'], defaultId: 0, cancelId: 0, noLink: true
      })
      if (result.response !== 1) return false
      if (message.endsWith(' · prod') && detail.startsWith('file/')) {
        return (await dialog.showMessageBox({ type:'warning',message:'生产集群二次确认',detail,
          buttons:['取消','确认执行'],defaultId:0,cancelId:0 })).response === 1
      }
      return true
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
  ipc.handle('infra:kube', async (event, input: KubeRequest) => {
    const started = Date.now()
    const controller = new AbortController()
    const cancel = () => controller.abort()
    event.sender.once('destroyed', cancel)
    let result: KubeResult | undefined
    let approval: 'allowed' | 'denied' | 'not_required' = 'not_required'
    let approvalId: string | undefined
    try {
      result = await kubeRequest(input, {
        signal: controller.signal,
        check: () => controller.signal.throwIfAborted(),
        async approve(detail, env, id) {
          approvalId = id
          approval = 'denied'
          const confirm = async (message: string) => (await dialog.showMessageBox({
            title: 'OpsWharf · Kubernetes', type: 'warning', message, detail,
            buttons: ['取消','确认执行'], defaultId: 0, cancelId: 0, noLink: true
          })).response === 1
          if (!await confirm('核对目标及变更内容')) return false
          if (env === 'prod' && !await confirm('生产环境二次确认')) return false
          approval = 'allowed'
          return true
        }
      })
      return result
    } finally {
      event.sender.removeListener('destroyed', cancel)
      await appendAiAudit({ at: new Date().toISOString(), source:'user', tool:'infra:kube',
        connectionId: input?.connectionId, approval, durationMs: Date.now() - started,
        status: result && result.status !== 'manual_takeover' ? 'ok' : 'error',
        args: JSON.stringify({ action: input?.action, approvalId, planHash: result?.planHash, runId: result?.runId }) })
    }
  })
  ipc.handle('infra:jobs', () => service.jobs())
  ipc.handle('infra:read', (_event, input) => service.read(input))
  ipc.handle('infra:act', (_event, input) => service.act(input))
}
