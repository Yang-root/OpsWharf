import { session, shell, type BrowserWindow, type IpcMain, type IpcMainInvokeEvent } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

/** Windows 启动路径可能传入小写盘符，而 Chromium 的 frame.url 使用大写，需先归一化。 */
function normalizeFileUrl(url: string): string {
  return url.replace(
    /^file:\/\/\/([a-zA-Z]):/,
    (_match, drive: string) => `file:///${drive.toUpperCase()}:`
  )
}

/**
 * 判断 URL 是否属于应用自身。
 * 要求整体前缀匹配，且紧随其后的字符是分隔符——否则 `http://localhost:5173.evil.com`
 * 也能通过前缀检查。
 */
export function isTrustedUrl(url: string, appOrigins: readonly string[]): boolean {
  if (!url) return false
  const target = normalizeFileUrl(url)
  return appOrigins.some((origin) => {
    if (!origin) return false
    const normalized = normalizeFileUrl(origin)
    if (!target.startsWith(normalized)) return false
    const rest = target.slice(normalized.length)
    return rest === '' || /^[/?#]/.test(rest)
  })
}

/** 运行时允许的应用源：开发为 dev server，打包为 renderer 文件 URL。 */
export function appOrigins(rendererFile: string, devUrl?: string): string[] {
  const dev = (devUrl ?? '').trim().replace(/\/+$/, '')
  if (dev) return [dev]
  return [pathToFileURL(rendererFile).href]
}

/** 只接受应用主框架发起的调用。 */
export function isTrustedSenderFrame(
  event: IpcMainInvokeEvent,
  origins: readonly string[]
): boolean {
  const frame = event.senderFrame
  // 子框架（iframe）与已销毁的 frame 一律拒绝
  if (!frame || frame.parent !== null) return false
  return isTrustedUrl(frame.url, origins)
}

/** 导航、新窗口与 webview 拦截。 */
export function applyNavigationGuards(win: BrowserWindow, origins: readonly string[]): void {
  const contents = win.webContents

  // 外部链接交给系统浏览器；其余一律拒绝，避免把应用窗口交给外部站点
  contents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })

  contents.on('will-navigate', (event, url) => {
    if (!isTrustedUrl(url, origins)) event.preventDefault()
  })

  contents.on('will-attach-webview', (event) => event.preventDefault())
}

/** 打包形态注入 CSP；开发形态不加，避免拦掉 Vite 的 HMR。 */
export function installContentSecurityPolicy(): void {
  if (process.env.ELECTRON_RENDERER_URL) return

  const policy = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "object-src 'none'",
    "frame-src 'none'",
    "base-uri 'none'",
    "form-action 'none'"
  ].join('; ')

  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [policy]
      }
    })
  })
}

type IpcHandler = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown

/**
 * 给 ipcMain 包一层来源校验，所有控制器注册的通道都会经过检查。
 * 只劫持 `handle`，其余属性绑定原对象，避免 `removeHandler` 之类丢 `this`。
 */
export function guardIpc(
  ipc: IpcMain,
  isTrustedSender: (event: IpcMainInvokeEvent) => boolean
): IpcMain {
  const originalHandle = ipc.handle.bind(ipc)

  return new Proxy(ipc, {
    get(target, property, receiver) {
      if (property === 'handle') {
        return (channel: string, listener: IpcHandler) =>
          originalHandle(channel, (event: IpcMainInvokeEvent, ...args: unknown[]) => {
            if (!isTrustedSender(event)) {
              throw new Error('调用来源不是应用页面，已拒绝')
            }
            return listener(event, ...args)
          })
      }

      const value = Reflect.get(target, property, receiver) as unknown
      return typeof value === 'function' ? value.bind(target) : value
    }
  })
}

/** renderer 入口文件的绝对路径（与 main/index.ts 的 loadFile 保持一致）。 */
export function rendererEntryPath(dirname: string): string {
  return join(dirname, '../renderer/index.html')
}
