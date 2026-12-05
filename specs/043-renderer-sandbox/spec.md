# 043 渲染进程沙箱与边界加固

> 状态：待评审　　spec 编号：043　　对应待办：ENG-03
> 关联：[分阶段开发计划](../../docs/待开发功能分阶段开发计划.md)（阶段 0）

## 背景与目标

`main/index.ts` 的 `webPreferences` 现在是：

```ts
contextIsolation: true,
nodeIntegration: false,
sandbox: false
```

`contextIsolation` 与 `nodeIntegration` 已经是对的，`sandbox: false` 是缺口：渲染进程与 preload 共享同一个 Node 环境，一旦渲染层被 XSS 或恶意内容（AI 返回的 Markdown、数据库里的 HTML、日志原文）突破，攻击面直接落到 Node。同时没有任何导航与新窗口拦截：如果界面里出现一个可点击的 `<a href>` 或 `window.open`，Electron 默认会在应用内导航到外部页面——那是把整个应用窗口交给外部站点。

目标：把渲染进程放进沙箱，并补上导航、新窗口、IPC 来源三道边界。

## 范围

**做**

- `sandbox: true`，并确认 preload 在沙箱下仍可用（preload 只依赖 `electron`，无 Node 内置模块）。
- 导航拦截：主框架只允许停留在应用自身源；其他一律阻止。
- 新窗口拦截：`window.open` 只在 `https:` 时交给系统浏览器打开，其余直接拒绝。
- `will-attach-webview` 拒绝（本项目不使用 webview）。
- IPC 来源校验：所有 `ipcMain.handle` 统一挂一层校验，只接受来自应用主框架的调用。
- 生产环境 `Content-Security-Policy`：只允许自身脚本与样式，禁止 `object-src`、`frame-src`、`base-uri`。

**不做**

- 不改 `contextIsolation` 与 preload 的暴露面（已是最小集合）。
- 不做进程级沙箱（bwrap / AppContainer）；那是 dsh `sandbox` 包的方向，与应用进程隔离不是一回事。
- 不做证书固定、不引入 `--disable-features` 等启动参数。
- 不改任何现有业务通道的名称与参数。

## 用户故事

1. 作为使用者，我点开 AI 回答里的链接，应该在系统浏览器打开，而不是把应用窗口变成浏览器。
2. 作为使用者，即使某张表的某个字段里存了 `<script>`，界面也不该因此获得 Node 能力。
3. 作为维护者，我能在一处看到所有 IPC 都做了来源校验，而不是逐个控制器去数。

## 界面与交互

无新增界面。行为变化只有一处：外部链接改为系统浏览器打开；非 https 链接不响应（不弹错误框，避免噪音）。

## 接口契约

无 IPC 通道变更。新增内部模块 `main/security.ts`：

```ts
/** 判断 URL 是否属于应用自身（dev server 或打包后的 renderer 文件） */
export function isTrustedUrl(url: string, appOrigins: readonly string[]): boolean

/** 给 BrowserWindow 挂导航、新窗口、webview 拦截 */
export function applyNavigationGuards(win: BrowserWindow, appOrigins: readonly string[]): void

/** 包装 ipcMain：所有 handle 都校验来源 */
export function guardIpc(ipc: IpcMain, isTrustedSender: (event: IpcMainInvokeEvent) => boolean): IpcMain
```

## 数据模型

无。

## 权限与安全

- 来源校验失败时抛出可读错误，且**不**记录调用参数（可能含密码）。
- 判定规则：`event.senderFrame.url` 必须以应用源开头，且该 frame 是主框架（无 parent）。
- 沙箱开启后，preload 若使用了 Node 能力会立即失败——这是有意的 fail closed，不允许为了兼容把沙箱关回去。
- CSP 只加在页面自身，不放宽 `script-src`；样式保留 `'unsafe-inline'`（Vite 与 Tailwind 运行时注入需要）。

## 验收标准

**正向**

| 编号 | 项 | 预期 |
|---|---|---|
| P1 | 启动应用 | 窗口正常、连接树/SQL/Redis/SSH/AI 面板可用（preload 在沙箱下工作） |
| P2 | AI 回答中的 https 链接 | 点击后在系统浏览器打开，应用窗口不变 |
| P3 | 应用内正常路由 | 无导航被误拦 |
| P4 | `npm run dev` 与打包后各启动一次 | 均无 CSP 报错、无 preload 报错 |

**拒绝**

| 编号 | 项 | 预期 |
|---|---|---|
| R1 | 页面内 `window.location = 'https://example.com'` | 被阻止，窗口内容不变 |
| R2 | `window.open('http://x')` / `file://x` / `javascript:` | 全部拒绝 |
| R3 | 页面尝试插入 `<webview>` | 被拒绝 |
| R4 | 从非应用源（如 devtools 注入的 iframe）发起 IPC | 抛错拒绝 |
| R5 | 页面内联 `<script>alert(1)</script>` | CSP 拦截（生产构建） |

**回归**

- `npm run typecheck` / `build` / `test` 全绿（467 例）。
- `isTrustedUrl` 单测：dev URL、file URL、带查询串、大小写、前缀伪装（`http://localhost:5173.evil.com`）全部覆盖。

## 风险与待定

| 风险 | 影响 | 对策 |
|---|---|---|
| 沙箱开启后 preload 某个调用失效 | 界面全白或某些通道报错 | 先本地跑一次 dev 与打包版；失败则查 preload 是否引用了 Node 模块（当前只引 `electron`，风险低） |
| CSP 拦掉 Vite dev 的 HMR | 开发体验受损 | `connect-src` 允许 `ws:` 与 localhost；若仍冲突，CSP 仅在打包版注入（按 `ELECTRON_RENDERER_URL` 判断） |
| 外部链接改为系统浏览器 | 少数用户期望应用内打开 | 有意选择：应用内导航等于把窗口交给外部站点，不可接受 |

**待定**

1. 是否需要"复制链接"作为拒绝非 https 链接时的替代？暂不做，避免弹提示。
2. 是否给 AI 面板的链接加 `rel="noreferrer"` 与视觉标记？属于 036 范围，不在本 spec。
