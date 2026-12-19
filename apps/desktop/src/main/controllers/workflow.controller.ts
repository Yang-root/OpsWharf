import type { IpcMain } from 'electron'
import type { WorkflowInput } from '../../shared/api'
import { workflows } from '../services/workflow.service'

export function registerWorkflowController(ipc: IpcMain) {
  void workflows.list().catch(() => console.error('任务历史读取失败，请核对本地检查点'))
  ipc.handle('workflow:list', () => workflows.list())
  ipc.handle('workflow:start', (_, input: WorkflowInput) => workflows.start(input, 'user'))
  ipc.handle('workflow:cancel', (_, id: string) => workflows.cancel(id))
  ipc.handle('workflow:resume', (_, id: string) => workflows.resume(id))
  ipc.handle('workflow:reconcile', (_, id: string, deployId: string) => workflows.reconcile(id, deployId))
}
