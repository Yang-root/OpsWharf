# 043 任务拆分

| 编号 | 任务 | 完成标准 | 状态 |
|---|---|---|---|
| T1 | 新增安全模块 | `main/security.ts` 导出 `isTrustedUrl` / `isTrustedSenderFrame` / `applyNavigationGuards` / `guardIpc`；typecheck 通过 | 完成 |
| T2 | 可信源判定与单测 | 前缀伪装（`localhost:5173.evil.com`、`51730`）、查询串、hash、file URL 用例全过 | 完成 |
| T3 | 开启沙箱 | `sandbox: true`、`webviewTag: false`、`allowRunningInsecureContent: false` | 完成 |
| T4 | 导航与新窗口拦截 | `will-navigate` 拦截非应用源；`window.open` 仅 https 交给系统浏览器；`will-attach-webview` 拒绝 | 完成 |
| T5 | IPC 统一来源校验 | `guardIpc` 包装后所有控制器注册的通道都经过校验；非应用源调用抛错 | 完成 |
| T6 | CSP | 打包形态注入响应头；`index.html` 加等价 meta；dev 不注入 | 完成 |
| T7 | 回归与报告 | typecheck / build / test 全绿；写 `test-report.md`，标注需人工启动验证的项 | 进行中 |

## 依赖顺序

T1 → T2 → T3/T4（并行）→ T5 → T6 → T7。

## 注意

- `guardIpc` 只包 `handle`，其他属性必须绑定原对象，否则 `removeHandler` 之类会丢 `this` 抛错。
- CSP 的 `connect-src` 若不含 `ws:`，dev 的 HMR 会断开；meta 用 `'self' ws:`。
- 沙箱开启后 preload 不允许 Node 内置模块；当前 preload 只引 `electron`，若未来引入需重新评估。
