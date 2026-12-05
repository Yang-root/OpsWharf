import type { IpcMain } from 'electron'
import type { ScheduledRunQueryInput, ScheduledTaskInput, ScheduledTaskToggleInput } from '../../shared/api'
import {
  listScheduledRuns,
  listScheduledTasks,
  previewScheduledCron,
  removeScheduledTask,
  runScheduledTaskNow,
  saveScheduledTask,
  setScheduledTaskEnabled
} from '../services/scheduler.service'

export function registerScheduledController(ipc: IpcMain): void {
  ipc.handle('scheduled:list', () => listScheduledTasks())
  ipc.handle('scheduled:save', (_event, input: ScheduledTaskInput) => saveScheduledTask(input))
  ipc.handle('scheduled:remove', (_event, id: string) => removeScheduledTask(id))
  ipc.handle('scheduled:setEnabled', (_event, input: ScheduledTaskToggleInput) =>
    setScheduledTaskEnabled(input)
  )
  ipc.handle('scheduled:run', (_event, id: string) => runScheduledTaskNow(id))
  ipc.handle('scheduled:runs', (_event, input?: ScheduledRunQueryInput) => listScheduledRuns(input))
  ipc.handle('scheduled:previewCron', (_event, cron: string) => previewScheduledCron(cron))
}
