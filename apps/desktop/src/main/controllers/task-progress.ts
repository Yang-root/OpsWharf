import type { IpcMainInvokeEvent } from 'electron'
import type { ProgressListener } from '../../shared/task-progress'

export function progressTo(event: IpcMainInvokeEvent, request: unknown): ProgressListener | undefined {
  if (typeof request !== 'string' || !/^[a-f0-9-]{36}$/.test(request)) return
  const sender = event.sender
  return counts => {
    if (!sender.isDestroyed()) sender.send('tasks:progress', request, counts)
  }
}
