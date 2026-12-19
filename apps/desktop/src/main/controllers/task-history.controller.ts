import type { IpcMain } from 'electron'
import type { TaskRef } from '../../shared/task-history'
import { listTasks, taskDetail } from '../services/task-history.service'

export function registerTaskHistoryController(ipc: IpcMain) {
  ipc.handle('tasks:list', () => listTasks())
  ipc.handle('tasks:detail', (_, ref: TaskRef) => taskDetail(ref))
}
