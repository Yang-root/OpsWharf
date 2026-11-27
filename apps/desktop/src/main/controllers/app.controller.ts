import type { IpcMain } from 'electron'
import { getAppInfo } from '../services/app.service'

/** IPC 入口只做注册与转发，业务逻辑一律放在 service。 */
export function registerAppController(ipc: IpcMain): void {
  ipc.handle('app:getInfo', () => getAppInfo())
}
