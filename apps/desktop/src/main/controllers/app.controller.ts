import { BrowserWindow, type IpcMain } from 'electron'
import { getAppInfo } from '../services/app.service'

/** 窗口按钮浮层配色与画布/文字 token 保持一致（浅色 / 深色）。 */
const TITLEBAR_COLORS = {
  light: { color: '#f2f0ec', symbolColor: '#2f2b26' },
  dark: { color: '#111110', symbolColor: '#f3f1ec' }
} as const

/** IPC 入口只做注册与转发，业务逻辑一律放在 service。 */
export function registerAppController(ipc: IpcMain): void {
  ipc.handle('app:getInfo', () => getAppInfo())

  ipc.handle('app:setTitleBarTheme', (event, payload: unknown) => {
    if (process.platform !== 'win32') return
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win || win.isDestroyed()) return
    const theme = (payload as { theme?: unknown } | null | undefined)?.theme
    const palette = theme === 'dark' ? TITLEBAR_COLORS.dark : TITLEBAR_COLORS.light
    try {
      win.setTitleBarOverlay({ ...palette, height: 32 })
    } catch {
      // 窗口未启用标题栏浮层时忽略（例如测试环境）
    }
  })
}