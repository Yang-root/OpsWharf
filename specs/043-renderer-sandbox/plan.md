# 043 技术方案

> 关联：[spec.md](./spec.md)

## 1. 应用源的定义

两种运行形态：

| 形态 | 源 | 取值 |
|---|---|---|
| 开发 | `process.env.ELECTRON_RENDERER_URL` | 例如 `http://localhost:5173` |
| 打包 | `pathToFileURL(join(__dirname, '../renderer/index.html'))` | `file:///…/out/renderer/index.html` |

`isTrustedUrl(url, origins)` 要求 `url` 以某个源**整体前缀**开头，并且紧随其后的字符是 `/`、`?`、`#` 或结尾——否则 `http://localhost:5173.evil.com` 也能通过前缀匹配。

## 2. 窗口配置

```ts
webPreferences: {
  preload: join(__dirname, '../preload/index.js'),
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
  webviewTag: false,
  allowRunningInsecureContent: false,
  spellcheck: false
}
```

preload 当前只 `import { contextBridge, ipcRenderer } from 'electron'` 与类型，沙箱下可用。若日后引入 Node 内置模块，preload 会立刻失败——这是有意的。

## 3. 导航与新窗口

```ts
webContents.setWindowOpenHandler(({ url }) => {
  if (/^https:\/\//i.test(url)) void shell.openExternal(url)
  return { action: 'deny' }
})

webContents.on('will-navigate', (event, url) => {
  if (!isTrustedUrl(url, origins)) event.preventDefault()
})

webContents.on('will-attach-webview', (event) => event.preventDefault())
```

选择"https 交给系统浏览器、其余拒绝"而不是全部拒绝：AI 回答里经常出现参考链接，点了没反应会被当成 bug；交给系统浏览器不扩大应用自身的攻击面。

## 4. IPC 来源校验

不改 14 个控制器的签名，在 `main/index.ts` 用一层包装把 `ipcMain` 交给它们：

```ts
const ipc = guardIpc(ipcMain, (event) => isTrustedSenderFrame(event, origins))
registerConnectionController(ipc)
// …其余控制器同样传 ipc
```

`guardIpc` 内部：

```ts
const original = ipc.handle.bind(ipc)
return new Proxy(ipc, {
  get(target, prop, receiver) {
    if (prop === 'handle') {
      return (channel: string, listener) =>
        original(channel, (event, ...args) => {
          if (!isTrusted) throw new Error('调用来源不是应用页面，已拒绝')
          return listener(event, ...args)
        })
    }
    const value = Reflect.get(target, prop, receiver)
    return typeof value === 'function' ? value.bind(target) : value
  }
})
```

`isTrustedSenderFrame` 判定：`event.senderFrame` 非空、`parent === null`、`url` 通过 `isTrustedUrl`。

## 5. CSP

打包形态通过响应头注入（`onHeadersReceived`），开发形态不加，避免与 HMR 冲突：

```ts
if (!process.env.ELECTRON_RENDERER_URL) {
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [
          "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
          "img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; " +
          "object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'"
        ]
      }
    })
  })
}
```

注意 `file://` 场景下 Chromium 不一定触发 `onHeadersReceived`，因此同时在 `index.html` 放一份等价 meta 作为兜底（dev 下 meta 的 `connect-src` 需含 `ws:`，否则 HMR 断开；用 `'self' ws:` 兼顾）。

## 6. 目录影响

| 层 | 文件 | 改动 |
|---|---|---|
| Main | `main/security.ts`（新） | `isTrustedUrl` / `applyNavigationGuards` / `guardIpc` / `isTrustedSenderFrame` |
| Main | `main/index.ts` | webPreferences、CSP、guarded ipc、窗口守卫 |
| Main | `main/security.test.ts`（新） | `isTrustedUrl` 与来源判定单测 |
| View | `renderer/index.html` | CSP meta |

preload、控制器、业务服务不动。

## 7. 测试策略

`isTrustedUrl` 是纯函数，重点覆盖前缀伪装：

- `http://localhost:5173`、`http://localhost:5173/`、`?x=1`、`#/a` → 信任
- `http://localhost:5173.evil.com`、`http://localhost:51730`、`https://localhost:5173` → 不信任
- `file:///app/out/renderer/index.html` → 信任；`file:///app/out/renderer/other.html` → 信任（同目录）但 `file:///etc/passwd` 不信任

窗口与 IPC 行为需要启动应用才能验证，挂在 Test-log 里等人工。

## 8. 风险

| 风险 | 处理 |
|---|---|
| Proxy 包装让某控制器行为异常 | 只拦 `handle`，其余属性绑定原对象；typecheck + 全量测试兜底 |
| CSP 与 Vite dev 冲突 | dev 不注入响应头；meta 允许 `ws:` |
| 沙箱下 preload 初始化失败 | 先跑 dev；失败查 Node 引用 |
