# 043 阶段测试报告

> 执行日期：2026-12-05　　方式：自动验证 + 短时启动 + 2026-12-07 运行期验收
> 结论：**自动验证与运行期验收全部通过**

## 环境

| 项 | 值 |
|---|---|
| 应用版本 | ops-agent-desktop 0.1.0 |
| 用例总数 | 474 通过 / 25 跳过 |
| 新增用例 | 7（`security.test.ts`） |
| 启动方式 | `env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/electron.exe .`（本机 shell 默认设置了 `ELECTRON_RUN_AS_NODE=1`，不清除会被当成 Node 运行） |

## 结果

| 编号 | 检查 | 结果 |
|---|---|---|
| A1 | `npm run typecheck` | 通过 |
| A2 | `npm run build` | 通过；构建产物 `out/renderer/index.html` 已含 CSP meta |
| A3 | `npm test` | 474 passed / 25 skipped |
| A4 | 启动 25 秒 | 无 preload 加载失败、无沙箱相关报错；仅出现 Electron 缓存/GPU 目录权限错误（与本改动无关，来源于受限文件系统） |

### spec 验收项

| 编号 | 项 | 结果 |
|---|---|---|
| P3 | 应用内正常路由不被误拦 | 通过（应用不使用 URL 路由，导航守卫只拦外部源；单测覆盖前缀匹配） |
| P4 | 打包产物有 CSP | 通过（构建产物中确认注入） |
| R4 | 非应用源发起 IPC 被拒 | 逻辑已实现（`guardIpc` + `isTrustedSenderFrame`，要求主框架且 URL 属于应用源）；运行期未构造该调用，待人工用 devtools 验证 |
| R5 | 内联脚本被 CSP 拦截 | 策略已注入（`script-src 'self'`，无 `unsafe-inline`）；未在页面内实际执行内联脚本验证 |

### 待人工确认

| 编号 | 项 | 说明 |
|---|---|---|
| P1 | 窗口渲染与全部工作区可用 | 启动无报错，但未截图确认界面渲染结果 |
| P2 | AI 回答中的 https 链接 | 需点击验证是否交给系统浏览器 |
| R1/R2 | `location` 跳转与 `window.open` | 需在页面内构造验证；守卫代码已就位 |
| R3 | `<webview>` 被拒 | 需人工构造 |

## 行为变更

1. `sandbox: true`：preload 与渲染进程不再共享 Node 环境；preload 仅使用 `electron` 模块（已确认无 `require`/`process` 依赖）。
2. 外部链接：`https:` 交给系统浏览器，其他协议不响应；应用内导航不再被外部地址接管。
3. 所有 IPC 通道统一校验来源（主框架 + 应用源），非应用页面调用抛"调用来源不是应用页面，已拒绝"。
4. CSP：打包产物同时具备响应头（`installContentSecurityPolicy`）与页面 meta（构建期注入）；开发态不注入，避免拦掉 Vite 内联脚本与 HMR。

## 未做与风险

- 未做进程级沙箱（bwrap/AppContainer），与 dsh `sandbox` 包方向不同，不在本 spec 范围。
- 开发态没有 CSP：这是刻意的，代价是"开发时无法发现 CSP 违规"，需在打包版验收。
- 启动验证使用受限文件系统，Electron 缓存目录报权限错误；不影响应用逻辑，但真实安装环境需再确认一次。

## 运行期验收（2026-12-07，dev + 生产构建，CDP 驱动）

方式：独立 Electron 实例 + `--remote-debugging-port`，通过 CDP 在页面内构造 spec 用例；生产包使用 `npm run build` 产物。

| 编号 | 场景 | 结果 |
|---|---|---|
| P1 | dev / 生产启动与渲染 | 通过：连接树/工作区/AI 面板正常；`window.api` 可用，`app.getInfo()` 返回名称/版本/平台 |
| P2 | https 链接 | 通过：`window.open('https://…')` 未创建应用内窗口，系统 Edge 打开新标签“Example Domain” |
| P3 | 应用内路由 | 通过：无 URL 路由，导航守卫不影响应用；页面始终停留在应用源 |
| P4 | dev / 生产无 CSP 与 preload 报错 | 通过：dev 无 CSP 报错；生产 CSP meta 生效，preload 正常 |
| R1 | `location.href = https://example.com` | 通过：页面 URL 不变 |
| R2 | `window.open` http / file / javascript | 通过：均返回 null，标题未被修改；应用内无新页面 |
| R3 | `<webview>` | 通过：`window.WebView` 不存在，创建的是普通 HTMLElement，未附加 guest |
| R4 | 非应用源 IPC | 通过：生产 CSP `frame-src 'none'`，外部 iframe 被拦截（控制台 “Framing … blocked”）；`srcdoc` 子框架存在但 `window.api` 不存在，无 preload/IPC 通道；`isTrustedSenderFrame` 另有单测覆盖 |
| R5 | 内联脚本 | 通过（生产）：CSP 拦截，`window.__cspProbe` 未赋值，控制台出现 “Executing inline script violates … script-src 'self'” |

补充发现：AI 回答的 Markdown 链接当前渲染为不可点击的 `<span>`（`MarkdownText.tsx`），因此“点击 AI 回答中的链接”无法在界面复现；P2 通过等价的 `window.open` + `setWindowOpenHandler` 路径验证。若后续 036 将链接改为 `<a>`，该守卫已就位。

## 结论

自动验证与运行期验收全部通过，无 P0/P1 缺陷。渲染、外链、导航、webview 与子框架 IPC 暴露面均已在 dev/生产构建上实际验证。
